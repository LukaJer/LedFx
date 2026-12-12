import math
import time
from typing import ClassVar, Literal, override

import numpy as np
from pydantic import Field

from ledfx.color import parse_color
from ledfx.configuration.fields import CoercedFloat, Color
from ledfx.configuration.plugin import TypedConfig
from ledfx.effects.audio import AudioReactiveEffect
from ledfx.effects.tube_base import TubeEffectBase


class TubeAmpGlowEffect(AudioReactiveEffect):
    """Vacuum-tube warmth & sustain effect: glowing center filament that blooms on guitar/vocal sustain."""

    NAME = "Tube Amp Glow"
    CATEGORY = "Tube"
    USES_MELBANK_RANGE = False
    RESTART_ON_COLOR_CHANGE: ClassVar[bool] = False

    class Config(AudioReactiveEffect.Config):
        # Resting ember layer
        ember_color: Color = Field(
            "#2b0900", description="Resting dark tungsten/ember base color"
        )
        ember_brightness: CoercedFloat = Field(
            0.22, description="Resting ember floor brightness", ge=0.0, le=1.0
        )
        # Central heater filament & bloom
        filament_color: Color = Field(
            "#ff5e14", description="Warm amber filament core color"
        )
        bloom_color: Color = Field(
            "#ffd27d",
            description="Hot tungsten-gold color reached at peak sustain",
        )
        filament_brightness: CoercedFloat = Field(
            0.95, description="Peak filament & bloom brightness", ge=0.0, le=1.0
        )
        core_width: CoercedFloat = Field(
            1.35,
            description="Resting Gaussian width (in rings) of the center filament",
            ge=0.5,
            le=4.0,
        )
        bloom_spread: CoercedFloat = Field(
            2.4,
            description="Extra vertical bloom expansion (in rings) during sustained notes",
            ge=0.0,
            le=5.0,
        )
        # Audio thermal envelope
        drive_band: Literal["low_mids", "high_mids", "mids", "bass", "full"] = Field(
            "mids",
            description="Audio band driving filament heat (mids/low_mids/high_mids are ideal for guitar & vocals)",
        )
        sensitivity: CoercedFloat = Field(
            1.25, description="Input gain for filament heat", ge=0.2, le=4.0
        )
        warmup_speed: CoercedFloat = Field(
            4.5,
            description="How quickly the filament heats up on sustained audio",
            ge=0.5,
            le=15.0,
        )
        cooldown_speed: CoercedFloat = Field(
            1.4,
            description="How slowly the filament cools down when audio drops",
            ge=0.2,
            le=8.0,
        )
        hum_depth: CoercedFloat = Field(
            0.14,
            description="Subtle organic cathode breathing depth",
            ge=0.0,
            le=0.5,
        )
        beat_punch: CoercedFloat = Field(
            0.45,
            description="Extra filament flare on kick/snare transients",
            ge=0.0,
            le=1.0,
        )
        # High-frequency pick / cymbal sparkle
        spark_enabled: bool = Field(
            True,
            description="Add subtle high-frequency shimmer on outer rings for cymbals & pick attack",
        )
        spark_color: Color = Field(
            "#fff1d0", description="Color of high-frequency outer shimmer"
        )
        spark_brightness: CoercedFloat = Field(
            0.45,
            description="Max brightness of high-frequency shimmer",
            ge=0.0,
            le=1.0,
        )
        mirror: bool = Field(
            True,
            description="Mirror slight per-tube thermal offsets symmetrically across tubes",
        )

    config = TypedConfig(Config)

    def on_activate(self, pixel_count: int) -> None:
        self._n_tubes, self._sides, self._segs = TubeEffectBase._compute_grid(
            pixel_count
        )
        self._last_time = time.monotonic()
        self._phase = 0.0
        self._heat = 0.0
        self._flare = 0.0
        self._energy_state = "normal"
        self._raw_drive = 0.0
        self._raw_high = 0.0
        self._high_env = 0.0
        self._ember_rgb = np.zeros(3, dtype=np.float64)
        self._filament_rgb = np.zeros(3, dtype=np.float64)
        self._bloom_rgb = np.zeros(3, dtype=np.float64)
        self._spark_rgb = np.zeros(3, dtype=np.float64)
        self._sync_colors()

    def _sync_colors(self) -> None:
        self._ember_rgb = np.asarray(
            parse_color(self.config.ember_color), dtype=np.float64
        )
        self._filament_rgb = np.asarray(
            parse_color(self.config.filament_color), dtype=np.float64
        )
        self._bloom_rgb = np.asarray(
            parse_color(self.config.bloom_color), dtype=np.float64
        )
        self._spark_rgb = np.asarray(
            parse_color(self.config.spark_color), dtype=np.float64
        )

    @override
    def config_updated(self, config: object) -> None:
        self.mirror = False
        self._sync_colors()

    @override
    def audio_data_updated(self, data: object) -> None:
        band = str(self.config.drive_band)
        if band == "bass":
            drive = TubeEffectBase._read_band_power(data, "bass", filtered=False)
        elif band == "low_mids":
            drive = TubeEffectBase._read_band_power(data, "low_mids", filtered=False)
        elif band == "high_mids":
            drive = TubeEffectBase._read_band_power(data, "high_mids", filtered=False)
        elif band == "full":
            low = TubeEffectBase._read_band_power(data, "bass", filtered=False)
            mid = TubeEffectBase._read_band_power(data, "mids", filtered=False)
            drive = 0.45 * low + 0.75 * mid
        else:
            drive = TubeEffectBase._read_band_power(data, "mids", filtered=False)
        high = TubeEffectBase._read_band_power(data, "highs", filtered=False)
        self._raw_drive = max(0.0, drive)
        self._raw_high = max(0.0, high)
        es_fn = getattr(data, "energy_state", None)
        prev_state = self._energy_state
        cur_state = str(es_fn()) if callable(es_fn) else "normal"
        self._energy_state = cur_state
        if cur_state == "drop" and prev_state != "drop":
            self._flare = 1.0
        elif data.onset():  # type: ignore[attr-defined]
            self._flare = 0.3 if cur_state == "breakdown" else 1.0
        elif cur_state == "breakdown":
            self._flare = min(self._flare, 0.3)

    def _tube_offsets(self, n_tubes: int) -> np.ndarray:
        idx = np.arange(n_tubes, dtype=np.float64)
        if not self.config.mirror or n_tubes <= 1:
            return idx * 0.65
        if n_tubes == 6:
            return (idx % 3.0) * 0.65
        mid = (n_tubes - 1) / 2.0
        return np.abs(idx - mid) * 0.65

    @override
    def render(self) -> None:
        now = time.monotonic()
        dt = min(0.1, max(0.001, now - self._last_time))
        self._last_time = now
        self._phase += dt

        n = max(1, self._n_tubes)
        sides = max(1, self._sides)
        segs = max(1, self._segs)

        # Asymmetric thermal envelope: smooth warm-up, slower incandescent cool-down
        sens = float(self.config.sensitivity)
        target = min(1.0, max(0.0, self._raw_drive * sens) ** 0.85)
        rate = (
            float(self.config.warmup_speed)
            if target > self._heat
            else float(self.config.cooldown_speed)
        )
        alpha = 1.0 - math.exp(-rate * dt)
        self._heat += (target - self._heat) * alpha
        self._flare *= math.exp(-5.5 * dt)
        flare_boost = self._flare * float(self.config.beat_punch)
        heat = float(np.clip(self._heat + flare_boost * (1.0 - self._heat * 0.5), 0.0, 1.0))

        # High-frequency shimmer envelope
        hi_target = min(1.0, self._raw_high * float(self.config.sensitivity) * 1.1)
        hi_rate = 10.0 if hi_target > self._high_env else 3.2
        self._high_env += (hi_target - self._high_env) * (
            1.0 - math.exp(-hi_rate * dt)
        )

        # Layer 0: Warm resting ember floor
        ember_bri = float(self.config.ember_brightness)
        rest = self._ember_rgb * ember_bri
        grid_rgb = np.broadcast_to(
            rest[None, None, None, :], (n, sides, segs, 3)
        ).copy()

        # Layer 1: Central Gaussian heater filament + bloom
        fil_bri = float(self.config.filament_brightness)
        if fil_bri > 0.0:
            center_seg = (segs - 1) / 2.0
            seg_idx = np.arange(segs, dtype=np.float64)
            dist = seg_idx - center_seg

            # Subtle organic per-tube cathode breathing
            offsets = self._tube_offsets(n)
            hum_depth = float(self.config.hum_depth)
            hum = 1.0 + hum_depth * np.sin(self._phase * 2.3 + offsets)
            tube_heat = np.clip(heat * hum, 0.0, 1.0)  # (n,)

            # Sigma expands outward from center rings as filament heats up
            sigma = float(self.config.core_width) + float(
                self.config.bloom_spread
            ) * (tube_heat[:, None] ** 1.15)
            gauss = np.exp(-0.5 * (dist[None, :] / np.maximum(0.25, sigma)) ** 2)

            # Brightness scales from dim resting core (0.08) up to 1.0 at full heat
            core_lvl = (0.08 + 0.92 * tube_heat[:, None]) * gauss * fil_bri
            core_lvl = np.clip(core_lvl, 0.0, 1.0)

            # Color shifts from deep amber filament -> incandescent gold bloom
            hot_mix = np.clip((tube_heat[:, None] - 0.15) / 0.85, 0.0, 1.0) * gauss
            fil_col = (
                self._filament_rgb[None, None, :] * (1.0 - hot_mix[..., None])
                + self._bloom_rgb[None, None, :] * hot_mix[..., None]
            )

            # Broadcast (n, 1, segs) across all 4 sides with very subtle side warmth variation
            side_idx = np.arange(sides, dtype=np.float64)
            side_hum = 1.0 + 0.06 * np.sin(
                self._phase * 1.7 + side_idx[None, :, None] * 1.57 + offsets[:, None, None]
            )
            w_fil = np.clip(
                core_lvl[:, None, :, None] * side_hum[..., None], 0.0, 1.0
            )
            grid_rgb = grid_rgb * (1.0 - w_fil) + fil_col[:, None, :, :] * w_fil

        # Layer 2: Subtle outer-ring cymbal / pick-attack spark
        spark_bri = float(self.config.spark_brightness)
        if self.config.spark_enabled and spark_bri > 0.0 and self._high_env > 0.02:
            center_seg = (segs - 1) / 2.0
            seg_idx = np.arange(segs, dtype=np.float64)
            edge_weight = np.clip(
                np.abs(seg_idx - center_seg) / max(1.0, center_seg), 0.0, 1.0
            ) ** 1.4
            side_idx = np.arange(sides, dtype=np.float64)
            # Gentle opposing-face shimmer (0+2 vs 1+3)
            side_wave = 0.55 + 0.45 * np.sin(
                self._phase * 7.5 + side_idx * math.pi
            )
            w_spark = (
                self._high_env
                * spark_bri
                * side_wave[None, :, None]
                * edge_weight[None, None, :]
            )
            w_spark = np.clip(w_spark, 0.0, 1.0)[..., None]
            grid_rgb = grid_rgb * (1.0 - w_spark) + self._spark_rgb[
                None, None, None, :
            ] * w_spark

        flat_rgb = grid_rgb.reshape(-1, 3)
        if len(flat_rgb) == self.pixel_count:
            self.pixels = np.clip(flat_rgb, 0.0, 255.0)
        else:
            out = np.tile(rest, (self.pixel_count, 1))
            count = min(len(flat_rgb), self.pixel_count)
            out[:count] = flat_rgb[:count]
            self.pixels = np.clip(out, 0.0, 255.0)
