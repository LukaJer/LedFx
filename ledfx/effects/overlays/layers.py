from __future__ import annotations

import math
import time
from typing import Literal, cast

import numpy as np

from ledfx.color import parse_color, validate_color
from ledfx.effects.oneshots.oneshot import Oneshot

BlendMode = Literal["alpha", "additive", "multiply", "carve", "max"]
_VALID_BLEND_MODES: frozenset[str] = frozenset(
    {"alpha", "additive", "multiply", "carve", "max"}
)


def _clamp01(value: float) -> float:
    if not math.isfinite(value):
        return 0.0
    return max(0.0, min(1.0, value))


def _parse_rgb_array(color: str | tuple[float, float, float] | list[float]) -> np.ndarray:
    if isinstance(color, str):
        rgb = parse_color(validate_color(color))
        return np.array(rgb, dtype=np.float64)
    if isinstance(color, (tuple, list)) and len(color) == 3:
        vals: list[float] = []
        for c in color:
            if isinstance(c, bool):
                raise ValueError(  # noqa: TRY004
                    f"RGB color components must be numeric, got {c!r}"
                )
            try:
                v = float(c)
            except (TypeError, ValueError) as exc:
                raise ValueError(f"RGB color components must be numeric, got {c!r}") from exc
            if not math.isfinite(v):
                raise ValueError("RGB color components must be finite")
            vals.append(v)
        return np.clip(np.array(vals, dtype=np.float64), 0.0, 255.0)
    raise ValueError(f"Unsupported overlay color: {color!r}")


def _slice_frame_weights(
    frame_weights: np.ndarray,
    start: int,
    stop: int | None,
    seg_len: int,
) -> np.ndarray | None:
    """Slice per-pixel overlay weights for forward, inverted, or split-copy segments."""
    total = frame_weights.size
    if total == 0 or seg_len <= 0:
        return None
    if stop is None:
        # Inverted segment starting at data_start == 0: pixels[start:None:-1]
        if 0 <= start < total and (start + 1) == seg_len:
            return frame_weights[start::-1]
    elif start >= 0 and stop >= start and stop <= total and (stop - start) == seg_len:
        return frame_weights[start:stop]
    elif (
        start >= 0
        and stop < start < total
        and stop >= 0
        and (start - stop) == seg_len
    ):
        # Inverted segment with data_start > 0: pixels[start:stop:-1]
        return frame_weights[start:stop:-1]
    if total >= seg_len:
        return frame_weights[:seg_len]
    return None


def _read_audio_bpm(audio: object) -> float | None:
    if audio is None:
        return None
    for fn_name in ("active_bpm", "detected_bpm"):
        fn = getattr(audio, fn_name, None)
        if callable(fn):
            try:
                val = float(fn())
                if math.isfinite(val) and 20.0 < val <= 300.0:
                    return val
            except (TypeError, ValueError):
                pass
    return None


def _blend_uniform(
    seg: np.ndarray,
    rgb: np.ndarray,
    weight: float,
    blend_mode: BlendMode,
) -> None:
    """Apply a uniform RGB overlay color to ``seg`` in place.

    Idempotent for a given frame weight so split-segment flushing and
    Sim View preview produce pixel-identical results.
    """
    if weight <= 0.0 or seg.size == 0:
        return
    w = _clamp01(weight)
    is_float = np.issubdtype(seg.dtype, np.floating)
    work = seg if is_float else seg.astype(np.float64)

    if blend_mode == "carve":
        # Carve darkens towards rgb (usually black #000000) via alpha mix.
        np.multiply(work, 1.0 - w, out=work)
        if np.any(rgb):
            np.add(work, rgb * w, out=work)
    elif blend_mode == "additive":
        np.add(work, rgb * w, out=work)
        np.clip(work, 0.0, 255.0, out=work)
    elif blend_mode == "multiply":
        # Normalized rgb (0..1) tinted multiplication interpolated by w.
        factor = (1.0 - w) + w * (rgb / 255.0)
        np.multiply(work, factor, out=work)
    elif blend_mode == "max":
        np.maximum(work, rgb * w, out=work)
    else:  # "alpha"
        np.multiply(work, 1.0 - w, out=work)
        np.add(work, rgb * w, out=work)

    if not is_float:
        info = np.iinfo(seg.dtype)
        seg[:] = np.clip(work, info.min, info.max).astype(seg.dtype)


def _blend_per_pixel(
    seg: np.ndarray,
    rgb: np.ndarray,
    weights: np.ndarray,
    blend_mode: BlendMode,
) -> None:
    """Apply an RGB overlay with per-pixel weights (shape ``(N,)``) in place."""
    if seg.size == 0 or weights.size == 0:
        return
    if len(weights) != len(seg):
        return
    if not np.any(weights > 0.0):
        return
    w = np.clip(weights, 0.0, 1.0)[:, None]
    is_float = np.issubdtype(seg.dtype, np.floating)
    work = seg if is_float else seg.astype(np.float64)

    if blend_mode == "carve":
        np.multiply(work, 1.0 - w, out=work)
        if np.any(rgb):
            np.add(work, w * rgb, out=work)
    elif blend_mode == "additive":
        np.add(work, w * rgb, out=work)
        np.clip(work, 0.0, 255.0, out=work)
    elif blend_mode == "multiply":
        factor = (1.0 - w) + w * (rgb / 255.0)
        np.multiply(work, factor, out=work)
    elif blend_mode == "max":
        np.maximum(work, w * rgb, out=work)
    else:  # "alpha"
        np.multiply(work, 1.0 - w, out=work)
        np.add(work, w * rgb, out=work)

    if not is_float:
        info = np.iinfo(seg.dtype)
        seg[:] = np.clip(work, info.min, info.max).astype(seg.dtype)


class OverlayLayer(Oneshot):
    """Named persistent transparent overlay layer on a ``Virtual``.

    Render-thread invariant:
    - All time progression, audio sampling, and phase updates happen strictly
      inside ``update(dt, audio)`` (called once per frame in
      ``Virtual._update_oneshots()``).
    - ``apply(seg, start, stop)`` MUST be idempotent within a frame because
      ``Virtual.flush()`` calls it per segment AND ``Virtual._fire_update_event()``
      calls it again for Sim View parity.
    """

    overlay_type: str = "overlay"

    def __init__(
        self,
        *,
        overlay_id: str | None = None,
        z_order: int = 50,
        blend_mode: BlendMode = "alpha",
        persistent: bool = True,
        ramp_ms: float = 0.0,
        fade_ms: float = 120.0,
    ) -> None:
        super().__init__()
        self.overlay_id: str | None = overlay_id
        self.z_order: int = int(z_order)
        self.blend_mode: BlendMode = (
            cast(BlendMode, blend_mode)
            if blend_mode in _VALID_BLEND_MODES
            else "alpha"
        )
        self.persistent: bool = bool(persistent)
        ramp_f = float(ramp_ms)
        fade_f = float(fade_ms)
        self._ramp_s: float = max(0.0, ramp_f / 1000.0) if math.isfinite(ramp_f) else 0.0
        self._fade_s: float = max(0.0, fade_f / 1000.0) if math.isfinite(fade_f) else 0.12
        self._weight: float = 1.0 if self._ramp_s <= 0.0 else 0.0
        self._ramp_start_weight: float = self._weight
        self._state: Literal["ramping_in", "holding", "releasing"] = (
            "holding" if self._ramp_s <= 0.0 else "ramping_in"
        )
        self._state_elapsed: float = 0.0
        self._release_fade_s: float = self._fade_s
        self._release_start_weight: float = 0.0
        self._started_at: float = time.monotonic()

    def init(self) -> None:
        return

    @property
    def weight(self) -> float:
        return self._weight

    @property
    def releasing(self) -> bool:
        return self._state == "releasing"

    def preserve_weight_from(self, previous: OverlayLayer) -> None:
        """Carry over current envelope weight when updating an existing slot."""
        prev_w = _clamp01(previous.weight)
        self._weight = prev_w
        if self._ramp_s <= 0.0:
            self._weight = 1.0
            self._state = "holding"
            self._state_elapsed = 0.0
        elif prev_w >= 1.0:
            self._state = "holding"
            self._state_elapsed = 0.0
        else:
            self._ramp_start_weight = prev_w
            self._state = "ramping_in"
            self._state_elapsed = 0.0

    def release(self, fade_ms: float | None = None) -> None:
        """Begin smooth release from current weight down to 0."""
        if fade_ms is None:
            fade_s = self._fade_s
        else:
            raw_fade = float(fade_ms)
            fade_s = (
                max(0.0, raw_fade / 1000.0)
                if math.isfinite(raw_fade)
                else self._fade_s
            )
        if fade_s <= 0.0 or self._weight <= 0.0:
            self._weight = 0.0
            self._active = False
            self._state = "releasing"
            return
        self._release_fade_s = fade_s
        self._release_start_weight = self._weight
        self._state_elapsed = 0.0
        self._state = "releasing"

    def _step_envelope(self, dt: float) -> None:
        if not self._active:
            self._weight = 0.0
            return
        step = max(0.0, float(dt))
        if self._state == "ramping_in":
            if self._ramp_s <= 0.0:
                self._weight = 1.0
                self._state = "holding"
            else:
                self._state_elapsed += step
                frac = min(1.0, self._state_elapsed / self._ramp_s)
                self._weight = self._ramp_start_weight + (
                    1.0 - self._ramp_start_weight
                ) * frac
                if frac >= 1.0:
                    self._weight = 1.0
                    self._state = "holding"
        elif self._state == "holding":
            self._weight = 1.0
        elif self._state == "releasing":
            if self._release_fade_s <= 0.0:
                self._weight = 0.0
                self._active = False
            else:
                self._state_elapsed += step
                frac = min(1.0, self._state_elapsed / self._release_fade_s)
                self._weight = self._release_start_weight * (1.0 - frac)
                if frac >= 1.0:
                    self._weight = 0.0
                    self._active = False

    def update(self, dt: float = 0.0, audio: object = None) -> None:
        self._step_envelope(dt)

    def to_dict(self) -> dict[str, object]:
        return {
            "overlay_id": self.overlay_id,
            "type": self.overlay_type,
            "z_order": self.z_order,
            "blend_mode": self.blend_mode,
            "persistent": self.persistent,
            "active": self._active,
            "releasing": self.releasing,
            "weight": round(self._weight, 4),
        }


class SolidHoldOverlay(OverlayLayer):
    """Indefinite solid-color hold layer (Blackout, Blinder/Whiteout, Tint)."""

    overlay_type = "solid_hold"

    def __init__(
        self,
        *,
        overlay_id: str | None = None,
        color: str | tuple[float, float, float] | list[float] = "#ffffff",
        brightness: float = 1.0,
        opacity: float = 1.0,
        z_order: int = 90,
        blend_mode: BlendMode = "alpha",
        ramp_ms: float = 0.0,
        fade_ms: float = 120.0,
    ) -> None:
        super().__init__(
            overlay_id=overlay_id,
            z_order=z_order,
            blend_mode=blend_mode,
            persistent=True,
            ramp_ms=ramp_ms,
            fade_ms=fade_ms,
        )
        self._color_str: str = color if isinstance(color, str) else ""
        self._brightness: float = _clamp01(float(brightness))
        self._opacity: float = _clamp01(float(opacity))
        self._rgb: np.ndarray = _parse_rgb_array(color) * self._brightness

    def apply(self, seg: np.ndarray, start: int, stop: int) -> None:
        _blend_uniform(seg, self._rgb, self._weight * self._opacity, self.blend_mode)

    def to_dict(self) -> dict[str, object]:
        base = super().to_dict()
        base["params"] = {
            "color": self._color_str or [round(float(c), 1) for c in self._rgb],
            "brightness": round(self._brightness, 4),
            "opacity": round(self._opacity, 4),
            "ramp_ms": round(self._ramp_s * 1000.0, 1),
            "fade_ms": round(self._fade_s * 1000.0, 1),
        }
        return base


class DimOverlay(OverlayLayer):
    """Non-destructive multiplicative dimmer (replaces Hold-Dim brightness hack)."""

    overlay_type = "dim"

    def __init__(
        self,
        *,
        overlay_id: str | None = None,
        scale: float = 0.25,
        z_order: int = 85,
        ramp_ms: float = 40.0,
        fade_ms: float = 180.0,
    ) -> None:
        super().__init__(
            overlay_id=overlay_id,
            z_order=z_order,
            blend_mode="multiply",
            persistent=True,
            ramp_ms=ramp_ms,
            fade_ms=fade_ms,
        )
        self._scale: float = _clamp01(float(scale))

    def apply(self, seg: np.ndarray, start: int, stop: int) -> None:
        if self._weight <= 0.0 or seg.size == 0:
            return
        factor = 1.0 - self._weight * (1.0 - self._scale)
        if factor >= 0.9999:
            return
        if np.issubdtype(seg.dtype, np.floating):
            np.multiply(seg, factor, out=seg)
        else:
            out = seg.astype(np.float64) * factor
            info = np.iinfo(seg.dtype)
            seg[:] = np.clip(out, info.min, info.max).astype(seg.dtype)

    def to_dict(self) -> dict[str, object]:
        base = super().to_dict()
        base["params"] = {
            "scale": round(self._scale, 4),
            "ramp_ms": round(self._ramp_s * 1000.0, 1),
            "fade_ms": round(self._fade_s * 1000.0, 1),
        }
        return base


class StrobeOverlay(OverlayLayer):
    """Frame-accurate virtual-FPS strobe overlay (alpha flash or blackout carve)."""

    overlay_type = "strobe"

    def __init__(
        self,
        *,
        overlay_id: str | None = None,
        color: str | tuple[float, float, float] | list[float] = "#ffffff",
        brightness: float = 1.0,
        rate_hz: float = 12.0,
        duty_cycle: float = 0.30,
        bpm_sync: bool = False,
        bpm_div: float = 4.0,
        z_order: int = 80,
        blend_mode: BlendMode = "alpha",
        ramp_ms: float = 0.0,
        fade_ms: float = 50.0,
    ) -> None:
        super().__init__(
            overlay_id=overlay_id,
            z_order=z_order,
            blend_mode=blend_mode,
            persistent=True,
            ramp_ms=ramp_ms,
            fade_ms=fade_ms,
        )
        self._color_str: str = color if isinstance(color, str) else ""
        self._brightness: float = _clamp01(float(brightness))
        self._rgb: np.ndarray = (
            np.zeros(3, dtype=np.float64)
            if self.blend_mode == "carve"
            else _parse_rgb_array(color) * self._brightness
        )
        self._rate_hz: float = max(0.5, min(30.0, float(rate_hz)))
        self._duty_cycle: float = max(0.05, min(0.95, float(duty_cycle)))
        self._bpm_sync: bool = bool(bpm_sync)
        self._bpm_div: float = max(0.25, min(16.0, float(bpm_div)))
        self._phase: float = 0.0
        self._frame_alpha: float = 0.0

    def preserve_weight_from(self, previous: OverlayLayer) -> None:
        super().preserve_weight_from(previous)
        if isinstance(previous, StrobeOverlay):
            self._phase = previous._phase

    def update(self, dt: float = 0.0, audio: object = None) -> None:
        self._step_envelope(dt)
        if not self._active:
            self._frame_alpha = 0.0
            return
        rate = self._rate_hz
        if self._bpm_sync and audio is not None:
            bpm = _read_audio_bpm(audio)
            if bpm is not None:
                rate = max(0.5, min(30.0, (bpm / 60.0) * self._bpm_div))
        # Compute strobe state strictly in update() so apply() is 100% idempotent.
        self._frame_alpha = self._weight if self._phase < self._duty_cycle else 0.0
        self._phase = (self._phase + max(0.0, float(dt)) * rate) % 1.0

    def apply(self, seg: np.ndarray, start: int, stop: int) -> None:
        if self._frame_alpha <= 0.0:
            return
        _blend_uniform(seg, self._rgb, self._frame_alpha, self.blend_mode)

    def to_dict(self) -> dict[str, object]:
        base = super().to_dict()
        base["params"] = {
            "color": self._color_str or [round(float(c), 1) for c in self._rgb],
            "brightness": round(self._brightness, 4),
            "rate_hz": round(self._rate_hz, 2),
            "duty_cycle": round(self._duty_cycle, 3),
            "bpm_sync": self._bpm_sync,
            "bpm_div": round(self._bpm_div, 2),
        }
        return base


class SparkleOverlay(OverlayLayer):
    """Persistent audio-reactive or autonomous pixel/ring sparkle overlay.

    Supports ``#000000`` dark-carve sparkles when ``blend_mode`` is ``"alpha"``
    or ``"carve"``. All PRNG and decay progression runs strictly inside
    ``update(dt, audio)`` so ``apply(seg, start, stop)`` is 100% idempotent.
    """

    overlay_type = "sparkle"

    def __init__(
        self,
        *,
        overlay_id: str | None = None,
        color: str | tuple[float, float, float] | list[float] = "#ffffff",
        brightness: float = 1.0,
        density: float = 0.35,
        decay_ms: float = 220.0,
        source: str = "highs",
        granularity: str = "pixel",
        z_order: int = 35,
        blend_mode: BlendMode = "alpha",
        ramp_ms: float = 60.0,
        fade_ms: float = 240.0,
    ) -> None:
        super().__init__(
            overlay_id=overlay_id,
            z_order=z_order,
            blend_mode=blend_mode,
            persistent=True,
            ramp_ms=ramp_ms,
            fade_ms=fade_ms,
        )
        self._color_str: str = color if isinstance(color, str) else ""
        self._brightness: float = _clamp01(float(brightness))
        self._rgb: np.ndarray = (
            np.zeros(3, dtype=np.float64)
            if self.blend_mode == "carve"
            else _parse_rgb_array(color) * self._brightness
        )
        self._density: float = max(0.05, min(1.0, float(density)))
        self._decay_ms: float = max(40.0, min(2000.0, float(decay_ms)))
        src = str(source or "highs").strip().lower()
        self._source: str = src if src in ("highs", "high_mids", "beat", "auto") else "highs"
        gran = str(granularity or "pixel").strip().lower()
        self._granularity: str = gran if gran in ("pixel", "ring") else "pixel"
        self._rng = np.random.default_rng()
        self._levels: np.ndarray = np.zeros(0, dtype=np.float64)
        self._frame_weights: np.ndarray = np.zeros(0, dtype=np.float64)

    def _ensure_buffer(self) -> int:
        n = max(0, int(getattr(self, "pixel_count", 0) or 0))
        if len(self._levels) != n:
            self._levels = np.zeros(n, dtype=np.float64)
            self._frame_weights = np.zeros(n, dtype=np.float64)
        return n

    def init(self) -> None:
        self._ensure_buffer()

    def preserve_weight_from(self, previous: OverlayLayer) -> None:
        super().preserve_weight_from(previous)
        if isinstance(previous, SparkleOverlay) and len(previous._levels) == len(self._levels):
            self._levels = previous._levels.copy()

    def _sample_drive(self, audio: object) -> tuple[float, bool]:
        if self._source == "auto" or audio is None:
            return (1.0 if self._source == "auto" else 0.35), False
        gate_scale = 1.0
        gate_fn = getattr(audio, "gate_spark_scale", None)
        if callable(gate_fn):
            try:
                gate_scale = _clamp01(float(gate_fn()))
            except (TypeError, ValueError):
                gate_scale = 1.0
        if self._source == "beat":
            beat_fn = getattr(audio, "volume_beat_now", None)
            if callable(beat_fn):
                try:
                    if bool(beat_fn()):
                        return gate_scale, True
                except (TypeError, ValueError):
                    pass
            return 0.0, False
        fn_name = "high_mids_power" if self._source == "high_mids" else "high_power"
        power_fn = getattr(audio, fn_name, None)
        if callable(power_fn):
            try:
                raw = float(power_fn())
                if math.isfinite(raw):
                    return _clamp01(raw) * gate_scale, False
            except (TypeError, ValueError):
                pass
        return 0.25 * gate_scale, False

    def update(self, dt: float = 0.0, audio: object = None) -> None:
        self._step_envelope(dt)
        n = self._ensure_buffer()
        if n <= 0 or not self._active:
            if len(self._frame_weights) > 0:
                self._frame_weights.fill(0.0)
            return

        step = max(0.0, float(dt))
        decay_s = max(0.04, self._decay_ms / 1000.0)
        if step > 0.0:
            self._levels *= math.exp(-step / decay_s)
            self._levels[self._levels < 0.005] = 0.0

        if not self.releasing:
            drive, is_beat = self._sample_drive(audio)
            if drive > 0.06:
                use_ring = self._granularity == "ring" and n >= 8 and (n % 4 == 0)
                n_units = (n // 4) if use_ring else n
                if is_beat:
                    count = max(1, round(n_units * self._density * 0.45 * drive))
                else:
                    lam = n_units * self._density * drive * max(step, 1.0 / 60.0) * 6.5
                    count = int(self._rng.poisson(min(lam, float(n_units))))
                count = min(count, n_units)
                if count > 0:
                    picks = self._rng.choice(n_units, size=count, replace=False)
                    amps = self._rng.uniform(0.65, 1.0, size=count)
                    if use_ring:
                        for idx, amp in zip(picks, amps, strict=True):
                            s0 = int(idx) * 4
                            self._levels[s0 : s0 + 4] = np.maximum(
                                self._levels[s0 : s0 + 4], float(amp)
                            )
                    else:
                        self._levels[picks] = np.maximum(self._levels[picks], amps)

        np.multiply(self._levels, self._weight, out=self._frame_weights)
        np.clip(self._frame_weights, 0.0, 1.0, out=self._frame_weights)

    def apply(self, seg: np.ndarray, start: int, stop: int | None) -> None:
        if self._frame_weights.size == 0 or seg.size == 0:
            return
        weights = _slice_frame_weights(self._frame_weights, start, stop, len(seg))
        if weights is None:
            return
        _blend_per_pixel(seg, self._rgb, weights, self.blend_mode)

    def to_dict(self) -> dict[str, object]:
        base = super().to_dict()
        base["params"] = {
            "color": self._color_str or [round(float(c), 1) for c in self._rgb],
            "brightness": round(self._brightness, 4),
            "density": round(self._density, 3),
            "decay_ms": round(self._decay_ms, 1),
            "source": self._source,
            "granularity": self._granularity,
            "ramp_ms": round(self._ramp_s * 1000.0, 1),
            "fade_ms": round(self._fade_s * 1000.0, 1),
        }
        return base


class BuildRiserOverlay(OverlayLayer):
    """BPM-locked bottom-to-top riser + accelerating flicker overlay.

    Replaces browser 200 ms ``buildup`` ``PUT`` bursts with a frame-accurate
    virtual-FPS riser. On multi-tube virtuals (multiples of 36 px), each tube
    rises simultaneously from bottom to top.
    """

    overlay_type = "build_riser"

    def __init__(
        self,
        *,
        overlay_id: str | None = None,
        color: str | tuple[float, float, float] | list[float] = "#ffffff",
        brightness: float = 1.0,
        bars: float = 4.0,
        bpm: float = 128.0,
        pulses: bool = True,
        tube_stride: int = 36,
        z_order: int = 55,
        blend_mode: BlendMode = "alpha",
        ramp_ms: float = 20.0,
        fade_ms: float = 180.0,
    ) -> None:
        super().__init__(
            overlay_id=overlay_id,
            z_order=z_order,
            blend_mode=blend_mode,
            persistent=True,
            ramp_ms=ramp_ms,
            fade_ms=fade_ms,
        )
        self._color_str: str = color if isinstance(color, str) else ""
        self._brightness: float = _clamp01(float(brightness))
        self._rgb: np.ndarray = _parse_rgb_array(color) * self._brightness
        self._bars: float = max(0.5, min(16.0, float(bars)))
        self._bpm: float = max(30.0, min(240.0, float(bpm)))
        self._pulses: bool = bool(pulses)
        self._tube_stride: int = max(0, int(tube_stride))
        self._progress: float = 0.0
        self._completed: bool = False
        self._flicker_phase: float = 0.0
        self._pos_norm: np.ndarray = np.zeros(0, dtype=np.float64)
        self._frame_weights: np.ndarray = np.zeros(0, dtype=np.float64)

    @property
    def progress(self) -> float:
        return self._progress

    @property
    def completed(self) -> bool:
        return self._completed

    def _ensure_buffer(self) -> int:
        n = max(0, int(getattr(self, "pixel_count", 0) or 0))
        if len(self._frame_weights) != n:
            self._frame_weights = np.zeros(n, dtype=np.float64)
            if n <= 1:
                self._pos_norm = np.zeros(n, dtype=np.float64)
            elif (
                self._tube_stride > 1
                and n >= self._tube_stride
                and (n % self._tube_stride == 0)
            ):
                self._pos_norm = (
                    np.arange(n, dtype=np.float64) % float(self._tube_stride)
                ) / float(self._tube_stride - 1)
            else:
                self._pos_norm = np.linspace(0.0, 1.0, n, dtype=np.float64)
        return n

    def init(self) -> None:
        self._ensure_buffer()

    def preserve_weight_from(self, previous: OverlayLayer) -> None:
        super().preserve_weight_from(previous)
        if isinstance(previous, BuildRiserOverlay):
            self._progress = previous._progress
            self._completed = previous._completed
            self._flicker_phase = previous._flicker_phase

    def update(self, dt: float = 0.0, audio: object = None) -> None:
        self._step_envelope(dt)
        if not self._active:
            if len(self._frame_weights) > 0:
                self._frame_weights.fill(0.0)
            return

        step = max(0.0, float(dt))
        eff_bpm = self._bpm
        if audio is not None:
            val = _read_audio_bpm(audio)
            if val is not None and 30.0 <= val <= 240.0:
                eff_bpm = val

        total_s = max(0.25, (60.0 / eff_bpm) * (self._bars * 4.0))
        if not self.releasing:
            self._progress = min(1.0, self._progress + step / total_s)
            if self._progress >= 1.0:
                self._completed = True

        n = self._ensure_buffer()
        if n <= 0:
            return

        # Smooth bottom-to-top fill across each tube (or full strip)
        fill = np.clip((self._progress * 1.08 - self._pos_norm) / 0.10, 0.0, 1.0)
        base_w = fill * (0.18 + 0.77 * (self._progress ** 1.25))

        # Accelerating pre-drop flicker/strobe ramp in the final 35%
        if self._pulses and self._progress >= 0.65:
            t_p = min(1.0, (self._progress - 0.65) / 0.35)
            rate_hz = 3.0 + 13.0 * (t_p ** 1.5)
            if self._flicker_phase < 0.38:
                pulse_floor = 0.32 + 0.68 * t_p
                np.maximum(base_w, pulse_floor, out=base_w)
            self._flicker_phase = (self._flicker_phase + step * rate_hz) % 1.0

        np.multiply(base_w, self._weight, out=self._frame_weights)
        np.clip(self._frame_weights, 0.0, 1.0, out=self._frame_weights)

    def apply(self, seg: np.ndarray, start: int, stop: int | None) -> None:
        if self._frame_weights.size == 0 or seg.size == 0:
            return
        weights = _slice_frame_weights(self._frame_weights, start, stop, len(seg))
        if weights is None:
            return
        _blend_per_pixel(seg, self._rgb, weights, self.blend_mode)

    def to_dict(self) -> dict[str, object]:
        base = super().to_dict()
        base["progress"] = round(self._progress, 4)
        base["completed"] = self._completed
        base["params"] = {
            "color": self._color_str or [round(float(c), 1) for c in self._rgb],
            "brightness": round(self._brightness, 4),
            "bars": round(self._bars, 2),
            "bpm": round(self._bpm, 1),
            "pulses": self._pulses,
            "tube_stride": self._tube_stride,
            "ramp_ms": round(self._ramp_s * 1000.0, 1),
            "fade_ms": round(self._fade_s * 1000.0, 1),
        }
        return base


OVERLAY_TYPES: dict[str, type[OverlayLayer]] = {
    "solid_hold": SolidHoldOverlay,
    "dim": DimOverlay,
    "strobe": StrobeOverlay,
    "sparkle": SparkleOverlay,
    "build_riser": BuildRiserOverlay,
}


def _opt_float(params: dict[str, object], key: str, default: float) -> float:
    raw = params.get(key, default)
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        return default
    val = float(raw)
    return val if math.isfinite(val) else default


def _opt_bool(params: dict[str, object], key: str, default: bool) -> bool:
    raw = params.get(key, default)
    if isinstance(raw, bool):
        return raw
    if isinstance(raw, (int, float)):
        return bool(raw)
    if isinstance(raw, str):
        s = raw.strip().lower()
        if s in ("true", "1", "yes", "on"):
            return True
        if s in ("false", "0", "no", "off", ""):
            return False
    return default


def create_overlay(
    overlay_type: str,
    overlay_id: str | None,
    params: dict[str, object] | None = None,
    *,
    z_order: int | None = None,
    blend_mode: str | None = None,
) -> OverlayLayer:
    """Instantiate a validated ``OverlayLayer`` from API/manager parameters."""
    p = params if isinstance(params, dict) else {}
    kind = str(overlay_type or "").strip().lower()
    bm: BlendMode = (
        cast(BlendMode, blend_mode)
        if isinstance(blend_mode, str) and blend_mode in _VALID_BLEND_MODES
        else "alpha"
    )

    if kind == "solid_hold":
        color_raw = p.get("color", "#ffffff")
        color = (
            color_raw
            if isinstance(color_raw, (str, list, tuple))
            else "#ffffff"
        )
        return SolidHoldOverlay(
            overlay_id=overlay_id,
            color=color,  # type: ignore[arg-type]
            brightness=_opt_float(p, "brightness", 1.0),
            opacity=_opt_float(p, "opacity", 1.0),
            z_order=90 if z_order is None else int(z_order),
            blend_mode=bm,
            ramp_ms=_opt_float(p, "ramp_ms", 0.0),
            fade_ms=_opt_float(p, "fade_ms", 120.0),
        )
    if kind == "dim":
        return DimOverlay(
            overlay_id=overlay_id,
            scale=_opt_float(p, "scale", 0.25),
            z_order=85 if z_order is None else int(z_order),
            ramp_ms=_opt_float(p, "ramp_ms", 40.0),
            fade_ms=_opt_float(p, "fade_ms", 180.0),
        )
    if kind == "strobe":
        color_raw = p.get("color", "#ffffff")
        color = (
            color_raw
            if isinstance(color_raw, (str, list, tuple))
            else "#ffffff"
        )
        return StrobeOverlay(
            overlay_id=overlay_id,
            color=color,  # type: ignore[arg-type]
            brightness=_opt_float(p, "brightness", 1.0),
            rate_hz=_opt_float(p, "rate_hz", 12.0),
            duty_cycle=_opt_float(p, "duty_cycle", 0.30),
            bpm_sync=_opt_bool(p, "bpm_sync", False),
            bpm_div=_opt_float(p, "bpm_div", 4.0),
            z_order=80 if z_order is None else int(z_order),
            blend_mode=bm,
            ramp_ms=_opt_float(p, "ramp_ms", 0.0),
            fade_ms=_opt_float(p, "fade_ms", 50.0),
        )
    if kind == "sparkle":
        color_raw = p.get("color", "#ffffff")
        color = (
            color_raw
            if isinstance(color_raw, (str, list, tuple))
            else "#ffffff"
        )
        return SparkleOverlay(
            overlay_id=overlay_id,
            color=color,  # type: ignore[arg-type]
            brightness=_opt_float(p, "brightness", 1.0),
            density=_opt_float(p, "density", 0.35),
            decay_ms=_opt_float(p, "decay_ms", 220.0),
            source=str(p.get("source", "highs")),
            granularity=str(p.get("granularity", "pixel")),
            z_order=35 if z_order is None else int(z_order),
            blend_mode=bm,
            ramp_ms=_opt_float(p, "ramp_ms", 60.0),
            fade_ms=_opt_float(p, "fade_ms", 240.0),
        )
    if kind == "build_riser":
        color_raw = p.get("color", "#ffffff")
        color = (
            color_raw
            if isinstance(color_raw, (str, list, tuple))
            else "#ffffff"
        )
        stride_raw = p.get("tube_stride", 36)
        tube_stride = (
            int(stride_raw)
            if isinstance(stride_raw, (int, float))
            and not isinstance(stride_raw, bool)
            else 36
        )
        return BuildRiserOverlay(
            overlay_id=overlay_id,
            color=color,  # type: ignore[arg-type]
            brightness=_opt_float(p, "brightness", 1.0),
            bars=_opt_float(p, "bars", 4.0),
            bpm=_opt_float(p, "bpm", 128.0),
            pulses=_opt_bool(p, "pulses", True),
            tube_stride=tube_stride,
            z_order=55 if z_order is None else int(z_order),
            blend_mode=bm,
            ramp_ms=_opt_float(p, "ramp_ms", 20.0),
            fade_ms=_opt_float(p, "fade_ms", 180.0),
        )
    raise ValueError(
        f"Unknown overlay type {overlay_type!r}. Supported: {sorted(OVERLAY_TYPES)}"
    )
