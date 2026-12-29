from dataclasses import dataclass
import math
import time
from typing import override

import numpy as np
from pydantic import Field

from ledfx.color import parse_color
from ledfx.configuration.fields import CoercedFloat
from ledfx.configuration.plugin import TypedConfig
from ledfx.effects.audio import AudioReactiveEffect
from ledfx.effects.gradient import GradientEffect
from ledfx.utils import BaseRegistry

# Canonical exponential decay timebase across all tube effects:
# half-life t_1/2 = ln(2) / (-DECAY_TIMEBASE * ln(decay))
#   0.50 -> 0.042s, 0.75 -> 0.100s, 0.85 -> 0.178s, 0.92 -> 0.346s, 0.96 -> 0.708s
DECAY_TIMEBASE: float = 24.0


def decay_factor(decay: float, dt: float) -> float:
    """Return the per-frame exponential decay multiplier at the unified K=24.0 timebase."""
    return float(decay) ** (dt * DECAY_TIMEBASE)


def _read_unit_float(data: object, attr: str, default: float) -> float:
    fn = getattr(data, attr, None)
    if not callable(fn):
        return default
    raw = float(fn())
    if not math.isfinite(raw):
        return default
    return max(0.0, min(1.0, raw))


def read_gate_scales(data: object) -> tuple[float, float, float, float, bool]:
    """Read (flash_scale, sputter_scale, spark_scale, breakdown_glow, gate_active) from audio data."""
    flash_scale = _read_unit_float(data, "gate_flash_scale", 1.0)
    sputter_scale = _read_unit_float(data, "gate_sputter_scale", flash_scale)
    spark_scale = _read_unit_float(data, "gate_spark_scale", 1.0)
    glow = _read_unit_float(data, "breakdown_glow", 0.0)
    gate_fn = getattr(data, "bass_gate_active", None)
    gate_active = bool(gate_fn()) if callable(gate_fn) else False
    return flash_scale, sputter_scale, spark_scale, glow, gate_active


def is_breakdown_inhibited(
    gate_active: bool, breakdown_glow: float, gate_flash_scale: float
) -> bool:
    """True when the Breakdown Gate is firmly closed and bass/beat hits should be inhibited."""
    return gate_active and breakdown_glow >= 0.65 and gate_flash_scale <= 0.50


def eval_tube_trigger(
    src: str,
    sens: float = 1.0,
    *,
    low: float,
    low_mid: float,
    high_mid: float,
    mid: float,
    high: float,
    prev_low_avg: float,
    prev_low_mid_avg: float,
    prev_high_mid_avg: float,
    prev_mid_avg: float,
    prev_high_avg: float,
    onset: bool,
    vol_beat: bool,
    is_drop: bool,
    snare: bool = False,
    hi_hat: bool = False,
    require_low_on_beat: bool = False,
) -> bool:
    """Shared beat/band/onset/drum/drop trigger evaluator for tube effects."""
    hit = False
    if src == "any_onset":
        hit = onset or vol_beat
    elif src == "snare":
        hit = snare
    elif src == "hi_hat":
        hit = hi_hat
    elif src == "bass":
        thresh = max(0.16 / sens, prev_low_avg * (1.45 / (sens**0.35)))
        hit = (low > thresh) and (onset or low - prev_low_avg > 0.12 / sens)
    elif src == "low_mids":
        thresh = max(0.16 / sens, prev_low_mid_avg * (1.45 / (sens**0.35)))
        hit = low_mid > thresh
    elif src == "high_mids":
        thresh = max(0.16 / sens, prev_high_mid_avg * (1.45 / (sens**0.35)))
        hit = high_mid > thresh
    elif src == "mids":
        thresh = max(0.16 / sens, prev_mid_avg * (1.45 / (sens**0.35)))
        hit = mid > thresh
    elif src == "highs":
        thresh = max(0.16 / sens, prev_high_avg * (1.45 / (sens**0.35)))
        hit = high > thresh
    else:
        if vol_beat:
            hit = (
                ((low * sens >= 0.12) or (sens >= 1.0))
                if require_low_on_beat
                else True
            )
    return hit or is_drop


def parse_rgb(color: str | list[int] | tuple[int, ...]) -> np.ndarray:
    """Parse a LedFx color value into a float64 RGB 3-vector."""
    return np.asarray(parse_color(color), dtype=np.float64)


def tube_phase_offsets(
    n_tubes: int, *, mirror: bool, scale: float = 1.0
) -> np.ndarray:
    """Per-tube symmetry phase offsets (pairs top/bottom columns on 2x3 rigs)."""
    idx = np.arange(n_tubes, dtype=np.float64)
    if not mirror or n_tubes <= 1:
        return idx * scale
    if n_tubes == 6:
        # 2x3 physical rig: pair top/bottom columns (00<->03, 01<->04, 02<->05)
        return (idx % 3.0) * scale
    mid = (n_tubes - 1) / 2.0
    return np.abs(idx - mid) * scale


def blend_overlay_rgb(
    base_rgb: np.ndarray,
    overlay_rgb: np.ndarray,
    weight: np.ndarray,
    *,
    mode: str = "additive",
    dark_threshold: float = 12.0,
) -> np.ndarray:
    """Blend an RGB overlay onto base_rgb; dark/black overlays alpha-blend even in additive mode."""
    over = base_rgb * (1.0 - weight) + overlay_rgb * weight
    if mode != "additive":
        return np.clip(over, 0.0, 255.0)
    is_dark = np.max(overlay_rgb, axis=-1, keepdims=True) < dark_threshold
    additive = np.clip(base_rgb + overlay_rgb * weight, 0.0, 255.0)
    return np.where(is_dark, np.clip(over, 0.0, 255.0), additive)


@dataclass(frozen=True, slots=True)
class TubeAudioFrame:
    """Per-hop 5-band audio snapshot + beat/onset/drop events for tube effects."""

    low: float
    low_mid: float
    high_mid: float
    mid: float
    high: float
    prev_low_avg: float
    prev_low_mid_avg: float
    prev_high_mid_avg: float
    prev_mid_avg: float
    prev_high_avg: float
    onset: bool
    vol_beat: bool
    energy_state: str
    is_drop: bool
    snare: bool = False
    hi_hat: bool = False

    def eval_trigger(
        self,
        src: str,
        sens: float = 1.0,
        *,
        require_low_on_beat: bool = False,
    ) -> bool:
        return eval_tube_trigger(
            src,
            sens,
            low=self.low,
            low_mid=self.low_mid,
            high_mid=self.high_mid,
            mid=self.mid,
            high=self.high,
            prev_low_avg=self.prev_low_avg,
            prev_low_mid_avg=self.prev_low_mid_avg,
            prev_high_mid_avg=self.prev_high_mid_avg,
            prev_mid_avg=self.prev_mid_avg,
            prev_high_avg=self.prev_high_avg,
            onset=self.onset,
            vol_beat=self.vol_beat,
            is_drop=self.is_drop,
            snare=self.snare,
            hi_hat=self.hi_hat,
            require_low_on_beat=require_low_on_beat,
        )


class TubeBandTracker:
    """Tracks 5-band envelopes, rolling averages, and drop transitions for tube effects."""

    __slots__ = (
        "low",
        "low_mid",
        "high_mid",
        "mid",
        "high",
        "low_avg",
        "low_mid_avg",
        "high_mid_avg",
        "mid_avg",
        "high_avg",
        "energy_state",
        "_peak_decays",
        "_ema_alpha",
        "_avg_alpha",
    )

    def __init__(
        self,
        *,
        peak_decay: float | tuple[float, float, float, float, float] = 0.78,
        ema_alpha: float | None = None,
        avg_alpha: float = 0.12,
    ) -> None:
        self.low = 0.0
        self.low_mid = 0.0
        self.high_mid = 0.0
        self.mid = 0.0
        self.high = 0.0
        self.low_avg = 0.0
        self.low_mid_avg = 0.0
        self.high_mid_avg = 0.0
        self.mid_avg = 0.0
        self.high_avg = 0.0
        self.energy_state = "normal"
        if isinstance(peak_decay, tuple):
            self._peak_decays = peak_decay
        else:
            d = float(peak_decay)
            self._peak_decays = (d, d, d, d, d)
        self._ema_alpha = ema_alpha
        self._avg_alpha = float(avg_alpha)

    def band_level(self, band: str, *, default: float | None = None) -> float:
        if band == "bass":
            return self.low
        if band == "low_mids":
            return self.low_mid
        if band == "high_mids":
            return self.high_mid
        if band == "mids":
            return self.mid
        if band == "highs":
            return self.high
        return self.low if default is None else default

    def update(
        self,
        data: object,
        *,
        read_events: bool = True,
        read_drums: bool = False,
    ) -> TubeAudioFrame:
        low = TubeEffectBase._read_band_power(data, "bass", filtered=False)
        low_mid = TubeEffectBase._read_band_power(data, "low_mids", filtered=False)
        high_mid = TubeEffectBase._read_band_power(data, "high_mids", filtered=False)
        mid = TubeEffectBase._read_band_power(data, "mids", filtered=False)
        high = TubeEffectBase._read_band_power(data, "highs", filtered=False)

        if self._ema_alpha is not None:
            a = self._ema_alpha
            keep = 1.0 - a
            self.low = self.low * keep + low * a
            self.low_mid = self.low_mid * keep + low_mid * a
            self.high_mid = self.high_mid * keep + high_mid * a
            self.mid = self.mid * keep + mid * a
            self.high = self.high * keep + high * a
        else:
            d0, d1, d2, d3, d4 = self._peak_decays
            self.low = max(low, self.low * d0)
            self.low_mid = max(low_mid, self.low_mid * d1)
            self.high_mid = max(high_mid, self.high_mid * d2)
            self.mid = max(mid, self.mid * d3)
            self.high = max(high, self.high * d4)

        prev_low_avg = self.low_avg
        prev_low_mid_avg = self.low_mid_avg
        prev_high_mid_avg = self.high_mid_avg
        prev_mid_avg = self.mid_avg
        prev_high_avg = self.high_avg
        aa = self._avg_alpha
        akeep = 1.0 - aa
        self.low_avg = prev_low_avg * akeep + low * aa
        self.low_mid_avg = prev_low_mid_avg * akeep + low_mid * aa
        self.high_mid_avg = prev_high_mid_avg * akeep + high_mid * aa
        self.mid_avg = prev_mid_avg * akeep + mid * aa
        self.high_avg = prev_high_avg * akeep + high * aa

        if read_events:
            onset_fn = getattr(data, "onset", None)
            onset = bool(onset_fn()) if callable(onset_fn) else False
            beat_fn = getattr(data, "volume_beat_now", None)
            vol_beat = bool(beat_fn()) if callable(beat_fn) else False
            es_fn = getattr(data, "energy_state", None)
            prev_state = self.energy_state
            cur_state = str(es_fn()) if callable(es_fn) else "normal"
            self.energy_state = cur_state
            is_drop = cur_state == "drop" and prev_state != "drop"
            if read_drums:
                snare_fn = getattr(data, "snare_now", None)
                snare = bool(snare_fn()) if callable(snare_fn) else False
                hat_fn = getattr(data, "hat_now", None)
                hi_hat = bool(hat_fn()) if callable(hat_fn) else False
            else:
                snare = False
                hi_hat = False
        else:
            onset = False
            vol_beat = False
            snare = False
            hi_hat = False
            cur_state = self.energy_state
            is_drop = False

        return TubeAudioFrame(
            low=low,
            low_mid=low_mid,
            high_mid=high_mid,
            mid=mid,
            high=high,
            prev_low_avg=prev_low_avg,
            prev_low_mid_avg=prev_low_mid_avg,
            prev_high_mid_avg=prev_high_mid_avg,
            prev_mid_avg=prev_mid_avg,
            prev_high_avg=prev_high_avg,
            onset=onset,
            vol_beat=vol_beat,
            energy_state=cur_state,
            is_drop=is_drop,
            snare=snare,
            hi_hat=hi_hat,
        )


@BaseRegistry.no_registration
class TubeEffectBase(AudioReactiveEffect, GradientEffect):
    """Shared 4x9 RGBW tube geometry & audio-envelope base for tube-native effects."""

    CATEGORY = "Tube"
    USES_MELBANK_RANGE = False

    class Config(GradientEffect.Config):
        speed: CoercedFloat = Field(
            0.8, description="Animation speed", ge=0.05, le=10.0
        )
        reactivity: CoercedFloat = Field(
            0.6, description="Audio reactivity amount", ge=0.0, le=1.0
        )
        decay: CoercedFloat = Field(
            0.78, description="Trail / envelope persistence", ge=0.1, le=0.98
        )
        mirror: bool = Field(
            True, description="Mirror colors and phases symmetrically across tubes"
        )
        color_by_intensity: bool = Field(
            False, description="Map pixel brightness to gradient instead of spatial gradient"
        )
        beat_flash: CoercedFloat = Field(
            0.0, description="Brightness flash / pump on beat transients", ge=0.0, le=1.0
        )

    config = TypedConfig(Config)

    def on_activate(self, pixel_count: int) -> None:
        self._n_tubes, self._sides, self._segs = self._compute_grid(pixel_count)
        self._low = 0.0
        self._low_mid = 0.0
        self._high_mid = 0.0
        self._mid = 0.0
        self._high = 0.0
        self._onset = False
        self._flash = 0.0
        self._gate_flash_scale = 1.0
        self._gate_spark_scale = 1.0
        self._breakdown_glow = 0.0
        self._energy_state: str = "normal"
        self._last_time = time.monotonic()
        self._last_audio_time = self._last_time
        self._last_flash_ts = self._last_time
        self._phase = 0.0
        self._grid = np.zeros(
            (self._n_tubes, self._sides, self._segs), dtype=np.float64
        )

    @override
    def config_updated(self, config: object) -> None:
        self.mirror = False
        GradientEffect.config_updated(self, config)

    @staticmethod
    def _compute_grid(pixel_count: int) -> tuple[int, int, int]:
        if pixel_count >= 36 and pixel_count % 36 == 0:
            return pixel_count // 36, 4, 9
        if pixel_count >= 4 and pixel_count % 4 == 0:
            return 1, 4, pixel_count // 4
        return 1, 1, max(1, pixel_count)

    def _dt(self) -> float:
        now = time.monotonic()
        dt = min(0.1, max(0.001, now - self._last_time))
        self._last_time = now
        return dt

    @staticmethod
    def _read_band_power(
        data: object, band: str, *, filtered: bool = False
    ) -> float:
        """Read normalized power (0..1) for a named audio band."""
        if band == "beat":
            fn = getattr(data, "beat_power", None)
        elif band == "bass":
            fn = getattr(data, "lows_power", None)
        elif band == "low_mids":
            fn = getattr(data, "low_mids_power", None) or getattr(
                data, "mids_power", None
            )
        elif band == "high_mids":
            fn = getattr(data, "high_mids_power", None) or getattr(
                data, "mids_power", None
            )
        elif band == "mids":
            fn = getattr(data, "mids_power", None)
        elif band == "highs":
            fn = getattr(data, "high_power", None)
        else:
            return 0.0
        if not callable(fn):
            return 0.0
        raw = np.nan_to_num(
            fn(filtered=filtered), nan=0.0, posinf=1.0, neginf=0.0
        )
        val = float(np.max(raw))
        return val if math.isfinite(val) else 0.0

    @override
    def audio_data_updated(self, data: object) -> None:
        low = self._read_band_power(data, "bass", filtered=False)
        low_mid = self._read_band_power(data, "low_mids", filtered=False)
        high_mid = self._read_band_power(data, "high_mids", filtered=False)
        mid = self._read_band_power(data, "mids", filtered=False)
        high = self._read_band_power(data, "highs", filtered=False)
        now = time.monotonic()
        last_audio = getattr(self, "_last_audio_time", now - (1.0 / 60.0))
        dt_audio = min(0.1, max(0.001, now - last_audio))
        self._last_audio_time = now
        hop_scale = dt_audio * 60.0
        decay = float(self.config.decay)
        decay_step = decay**hop_scale
        gate_scale, _sputter, spark_scale, glow, _gate_active = read_gate_scales(data)
        self._breakdown_glow = glow
        # During breakdowns, give mids/highs a slower, glowier decay
        mh_base = decay ** (1.0 - 0.55 * glow) if glow > 0.01 else decay
        mh_decay_step = mh_base**hop_scale
        self._low = max(low, self._low * decay_step)
        self._low_mid = max(low_mid, getattr(self, "_low_mid", 0.0) * mh_decay_step)
        self._high_mid = max(high_mid, getattr(self, "_high_mid", 0.0) * mh_decay_step)
        self._mid = max(mid, self._mid * mh_decay_step)
        self._high = max(high, self._high * mh_decay_step)
        self._gate_flash_scale = gate_scale
        self._gate_spark_scale = spark_scale
        if data.onset():  # type: ignore[attr-defined]
            self._onset = True
            self._flash = self._gate_flash_scale
        es_fn = getattr(data, "energy_state", None)
        prev = getattr(self, "_energy_state", "normal")
        cur = str(es_fn()) if callable(es_fn) else "normal"
        self._energy_state = cur
        if cur == "breakdown":
            self._flash = min(self._flash, 0.35)
        elif cur == "drop" and prev != "drop":
            self._onset = True
            self._flash = 1.0

    def _tube_phase_offsets(self) -> np.ndarray:
        return tube_phase_offsets(self._n_tubes, mirror=bool(self.config.mirror))

    @staticmethod
    def mirror_tube_sides(
        grid: np.ndarray, *, enabled: bool, n_tubes: int, sides: int
    ) -> np.ndarray:
        """Mirror the 4-side (X) axis on the second half of tubes when enabled."""
        if (
            not enabled
            or n_tubes <= 1
            or sides <= 1
            or grid.ndim < 3
            or grid.shape[0] != n_tubes
            or grid.shape[1] != sides
        ):
            return grid
        out = grid.copy()
        half = n_tubes // 2
        out[half:] = out[half:, ::-1, ...]
        return out

    def _should_mirror_sides(self) -> bool:
        """Whether ``_render_grid`` should reverse the 4 sides on the second half of tubes."""
        return bool(self.config.mirror)

    def _render_grid(self, intensity: np.ndarray) -> None:
        if self.pixel_count <= 0:
            return
        mirror_sides = (
            self._should_mirror_sides()
            and self._n_tubes > 1
            and self._sides > 1
            and intensity.ndim == 3
            and intensity.shape[0] == self._n_tubes
            and intensity.shape[1] == self._sides
        )
        if mirror_sides:
            intensity = self.mirror_tube_sides(
                intensity,
                enabled=True,
                n_tubes=self._n_tubes,
                sides=self._sides,
            )
        flat = np.clip(intensity.reshape(-1), 0.0, 1.0)
        if len(flat) != self.pixel_count:
            out = np.zeros(self.pixel_count, dtype=np.float64)
            n = min(len(flat), self.pixel_count)
            out[:n] = flat[:n]
            flat = out
        flash_amt = float(self.config.beat_flash) * self._flash
        now_f = time.monotonic()
        dt_f = min(0.1, max(0.001, now_f - getattr(self, "_last_flash_ts", now_f)))
        self._last_flash_ts = now_f
        self._flash *= 0.84 ** (dt_f * 60.0)
        if flash_amt > 0.005:
            flat = np.clip(flat + (1.0 - flat) * (flash_amt * 0.65), 0.0, 1.0)
        if self.config.color_by_intensity:
            self._assert_gradient()
            cols = self.get_gradient_color_vectorized1d(flat)
            self.pixels = cols * flat[:, None]
            self.roll_gradient()
        elif self.config.mirror and self._n_tubes > 1:
            self._assert_gradient()
            per_tube = max(1, self.pixel_count // self._n_tubes)
            pos = np.zeros(self.pixel_count, dtype=np.float64)
            offsets = self._tube_phase_offsets()
            span = 1.0 / max(1.0, float(np.max(offsets)) + 1.0)
            half = self._n_tubes // 2
            for t in range(self._n_tubes):
                s = t * per_tube
                e = min(self.pixel_count, s + per_tube)
                start_pos = float(offsets[t]) * span
                tube_pos = np.clip(
                    np.linspace(start_pos, start_pos + span, e - s, endpoint=False),
                    0.0,
                    1.0,
                )
                if (
                    mirror_sides
                    and t >= half
                    and (e - s) == self._sides * self._segs
                ):
                    tube_pos = (
                        tube_pos.reshape(self._sides, self._segs)[::-1, :]
                        .reshape(-1)
                    )
                pos[s:e] = tube_pos
            cols = self.get_gradient_color_vectorized1d(pos)
            self.pixels = cols * flat[:, None]
            self.roll_gradient()
        else:
            self.pixels = self.apply_gradient(flat)
        if flash_amt > 0.005:
            self.pixels = np.clip(
                self.pixels * (1.0 + flash_amt * 0.5) + flash_amt * 65.0, 0.0, 255.0
            )
