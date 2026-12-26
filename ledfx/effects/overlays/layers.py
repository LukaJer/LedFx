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
        vals = [float(c) for c in color]
        if any(not math.isfinite(v) for v in vals):
            raise ValueError("RGB color components must be finite")
        return np.clip(np.array(vals, dtype=np.float64), 0.0, 255.0)
    raise ValueError(f"Unsupported overlay color: {color!r}")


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
        self._ramp_s: float = max(0.0, float(ramp_ms) / 1000.0)
        self._fade_s: float = max(0.0, float(fade_ms) / 1000.0)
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
        fade_s = (
            self._fade_s
            if fade_ms is None
            else max(0.0, float(fade_ms) / 1000.0)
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
            active_bpm_fn = getattr(audio, "active_bpm", None)
            if callable(active_bpm_fn):
                try:
                    bpm = float(active_bpm_fn())
                    if math.isfinite(bpm) and bpm > 20.0:
                        rate = max(0.5, min(30.0, (bpm / 60.0) * self._bpm_div))
                except (TypeError, ValueError):
                    pass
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


OVERLAY_TYPES: dict[str, type[OverlayLayer]] = {
    "solid_hold": SolidHoldOverlay,
    "dim": DimOverlay,
    "strobe": StrobeOverlay,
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
    raise ValueError(
        f"Unknown overlay type {overlay_type!r}. Supported: {sorted(OVERLAY_TYPES)}"
    )
