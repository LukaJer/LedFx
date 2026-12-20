import math
import time
from typing import override

import numpy as np
from pydantic import Field

from ledfx.configuration.fields import CoercedFloat
from ledfx.configuration.plugin import TypedConfig
from ledfx.effects.audio import AudioReactiveEffect
from ledfx.effects.gradient import GradientEffect
from ledfx.utils import BaseRegistry


@BaseRegistry.no_registration
class TubeEffectBase(AudioReactiveEffect, GradientEffect):
    """Shared 4x9 RGBW tube geometry & audio-envelope base for tube-native effects."""

    CATEGORY = "Tube"
    USES_MELBANK_RANGE = False

    class Config(GradientEffect.Config):
        speed: CoercedFloat = Field(
            1.5, description="Animation speed", ge=0.05, le=10.0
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
        decay = float(self.config.decay)
        glow_fn = getattr(data, "breakdown_glow", None)
        raw_glow = float(glow_fn()) if callable(glow_fn) else 0.0
        glow = (
            max(0.0, min(1.0, raw_glow)) if math.isfinite(raw_glow) else 0.0
        )
        self._breakdown_glow = glow
        # During breakdowns, give mids/highs a slower, glowier decay
        mh_decay = decay ** (1.0 - 0.55 * glow) if glow > 0.01 else decay
        self._low = max(low, self._low * decay)
        self._low_mid = max(low_mid, getattr(self, "_low_mid", 0.0) * mh_decay)
        self._high_mid = max(high_mid, getattr(self, "_high_mid", 0.0) * mh_decay)
        self._mid = max(mid, self._mid * mh_decay)
        self._high = max(high, self._high * mh_decay)
        scale_fn = getattr(data, "gate_flash_scale", None)
        raw_gate = float(scale_fn()) if callable(scale_fn) else 1.0
        gate_scale = raw_gate if math.isfinite(raw_gate) else 1.0
        self._gate_flash_scale = max(0.0, min(1.0, gate_scale))
        spark_fn = getattr(data, "gate_spark_scale", None)
        raw_spark = float(spark_fn()) if callable(spark_fn) else 1.0
        spark_scale = raw_spark if math.isfinite(raw_spark) else 1.0
        self._gate_spark_scale = max(0.0, min(1.0, spark_scale))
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
        idx = np.arange(self._n_tubes, dtype=np.float64)
        if not self.config.mirror or self._n_tubes <= 1:
            return idx
        if self._n_tubes == 6:
            # 2x3 physical rig: pair top/bottom columns (00<->03, 01<->04, 02<->05)
            return idx % 3.0
        mid = (self._n_tubes - 1) / 2.0
        return np.abs(idx - mid)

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
        self._flash *= 0.84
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
