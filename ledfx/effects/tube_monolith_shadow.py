import math
import random
import time
from typing import ClassVar, Literal, override

import numpy as np
from pydantic import Field

from ledfx.color import parse_color
from ledfx.configuration.fields import CoercedFloat, Color
from ledfx.configuration.plugin import TypedConfig
from ledfx.effects.audio import AudioReactiveEffect
from ledfx.effects.tube_base import TubeEffectBase

TriggerSource = Literal[
    "beat", "bass", "low_mids", "high_mids", "mids", "highs", "any_onset"
]
BandSource = Literal["bass", "low_mids", "high_mids", "mids", "highs", "beat"]


class TubeMonolithShadowEffect(AudioReactiveEffect):
    """Negative-space industrial monolith: steady eerie glow carved by dark shadows and static rim sparks."""

    NAME = "Tube Monolith Shadow"
    CATEGORY = "Tube"
    USES_MELBANK_RANGE = False
    RESTART_ON_COLOR_CHANGE: ClassVar[bool] = False

    class Config(AudioReactiveEffect.Config):
        # Monolith base layer
        base_color: Color = Field(
            "#b8c8d0",
            description="Steady monolith glow color",
        )
        base_brightness: CoercedFloat = Field(
            0.55,
            description="Resting monolith glow brightness",
            ge=0.05,
            le=1.0,
        )
        hum_depth: CoercedFloat = Field(
            0.14,
            description="Subtle slow industrial breathing depth",
            ge=0.0,
            le=0.5,
        )
        hum_speed: CoercedFloat = Field(
            1.4,
            description="Breathing hum speed",
            ge=0.1,
            le=6.0,
        )
        base_pulse: CoercedFloat = Field(
            0.0,
            description="Optional audio-reactive monolith brightness swell",
            ge=0.0,
            le=1.0,
        )
        base_pulse_source: BandSource = Field(
            "bass",
            description="Audio band driving monolith base swell",
        )
        # Shadow carve layer
        carve_mode: Literal[
            "slice_up",
            "slice_down",
            "center_split",
            "center_in",
            "bar_sweep",
            "random_tube",
            "alternate_tubes",
            "blackout_dip",
        ] = Field(
            "slice_up",
            description="How audio hits carve negative shadow space into the monolith",
        )
        carve_trigger: TriggerSource = Field(
            "bass",
            description="Audio band or beat trigger for shadow carving",
        )
        shadow_color: Color = Field(
            "#000000",
            description="Color inside carved shadows (#000000 = pure black void)",
        )
        speed: CoercedFloat = Field(
            1.4,
            description="Shadow slice or sweep travel speed",
            ge=0.1,
            le=8.0,
        )
        shadow_depth: CoercedFloat = Field(
            0.95,
            description="How deep the carved shadow cuts (1.0 = full shadow color)",
            ge=0.1,
            le=1.0,
        )
        shadow_width: CoercedFloat = Field(
            1.8,
            description="Width of carved shadow band in tube segments",
            ge=0.5,
            le=5.0,
        )
        shadow_decay: CoercedFloat = Field(
            0.84,
            description="How long carved shadows linger before refilling",
            ge=0.2,
            le=0.97,
        )
        tube_spread: CoercedFloat = Field(
            0.0,
            description="Stagger shadow wave arrival across tubes (0 = unison)",
            ge=0.0,
            le=1.0,
        )
        bass_sensitivity: CoercedFloat = Field(
            0.75,
            description="Sensitivity of shadow carving to trigger hits",
            ge=0.1,
            le=2.0,
        )
        # Static spark / accent layer
        spark_enabled: bool = Field(
            True,
            description="Enable static metallic sparks on top of the monolith",
        )
        accent_color: Color = Field(
            "#ff3b1f",
            description="Static spark / accent color",
        )
        spark_brightness: CoercedFloat = Field(
            1.0,
            description="Brightness of static sparks",
            ge=0.0,
            le=1.0,
        )
        accent_amount: CoercedFloat = Field(
            0.85,
            description="Intensity of static sparks (0 = off, >1 = overdrive)",
            ge=0.0,
            le=2.0,
        )
        spark_trigger: TriggerSource = Field(
            "highs",
            description="Audio band or beat trigger for static sparks",
        )
        spark_style: Literal["pixel", "ring", "bar"] = Field(
            "pixel",
            description="Shape of each spark hit (single pixel, full ring, or vertical bar)",
        )
        spark_placement: Literal["anywhere", "in_shadow", "rim"] = Field(
            "anywhere",
            description="Where sparks appear relative to carved shadows",
        )
        spark_decay: CoercedFloat = Field(
            0.78,
            description="How quickly static sparks fade out",
            ge=0.3,
            le=0.96,
        )
        high_sensitivity: CoercedFloat = Field(
            0.85,
            description="Sensitivity of static sparks to trigger transients",
            ge=0.1,
            le=2.0,
        )
        # Second independent static spark / accent layer
        spark_2_enabled: bool = Field(
            False,
            description="Enable a second independent static spark layer",
        )
        spark_2_color: Color = Field(
            "#ffffff",
            description="Second static spark / accent color",
        )
        spark_2_brightness: CoercedFloat = Field(
            1.0,
            description="Brightness of second static sparks",
            ge=0.0,
            le=1.0,
        )
        spark_2_amount: CoercedFloat = Field(
            0.85,
            description="Intensity of second static sparks (0 = off, >1 = overdrive)",
            ge=0.0,
            le=2.0,
        )
        spark_2_trigger: TriggerSource = Field(
            "high_mids",
            description="Audio band or beat trigger for second static sparks",
        )
        spark_2_style: Literal["pixel", "ring", "bar"] = Field(
            "ring",
            description="Shape of each second spark hit (single pixel, full ring, or vertical bar)",
        )
        spark_2_placement: Literal["anywhere", "in_shadow", "rim"] = Field(
            "rim",
            description="Where second sparks appear relative to carved shadows",
        )
        spark_2_decay: CoercedFloat = Field(
            0.75,
            description="How quickly second static sparks fade out",
            ge=0.3,
            le=0.96,
        )
        spark_2_sensitivity: CoercedFloat = Field(
            0.85,
            description="Sensitivity of second static sparks to trigger transients",
            ge=0.1,
            le=2.0,
        )
        mirror: bool = Field(
            True,
            description="Mirror shadow motion and sparks symmetrically across paired tubes",
        )

    config = TypedConfig(Config)

    def on_activate(self, pixel_count: int) -> None:
        self._n_tubes, self._sides, self._segs = TubeEffectBase._compute_grid(
            pixel_count
        )
        n = max(1, self._n_tubes)
        self._last_time = time.monotonic()
        self._hum_phase = 0.0
        self._prev_carve = 0.0
        self._prev_spark = 0.0
        self._prev_spark2 = 0.0
        self._base_env = 0.0
        self._rng = random.Random()
        # (progress 0..1+, strength 0..1, target_id int)
        self._slices: list[tuple[float, float, int]] = []
        self._dip_env = 0.0
        self._alt_parity = 0
        self._spark_grid = np.zeros(
            (n, max(1, self._sides), max(1, self._segs)), dtype=np.float64
        )
        self._spark2_grid = np.zeros(
            (n, max(1, self._sides), max(1, self._segs)), dtype=np.float64
        )
        self._last_slice_time = 0.0
        self._gate_spark_scale = 1.0
        self._update_rgb()

    def _update_rgb(self) -> None:
        self._base_rgb = np.array(
            parse_color(self.config.base_color), dtype=np.float64
        )
        self._shadow_rgb = np.array(
            parse_color(self.config.shadow_color), dtype=np.float64
        )
        self._accent_rgb = np.array(
            parse_color(self.config.accent_color), dtype=np.float64
        )
        self._spark2_rgb = np.array(
            parse_color(self.config.spark_2_color), dtype=np.float64
        )

    @override
    def config_updated(self, config: object) -> None:
        self.mirror = False
        self._update_rgb()

    @staticmethod
    def _read_trigger_level(data: object, source: str) -> tuple[float, bool]:
        """Return (band_level 0..1, discrete_trigger_hit) for a trigger source."""
        vol_beat = bool(data.volume_beat_now())  # type: ignore[attr-defined]
        if source == "beat":
            lvl = TubeEffectBase._read_band_power(data, "beat", filtered=False)
            return max(lvl, 0.75 if vol_beat else 0.0), vol_beat
        if source == "any_onset":
            onset_fn = getattr(data, "onset", None)
            onset_hit = bool(onset_fn()) if callable(onset_fn) else vol_beat
            lvl = max(
                TubeEffectBase._read_band_power(data, "bass", filtered=False),
                TubeEffectBase._read_band_power(
                    data, "low_mids", filtered=False
                ),
                TubeEffectBase._read_band_power(
                    data, "high_mids", filtered=False
                ),
                TubeEffectBase._read_band_power(data, "highs", filtered=False),
            )
            return lvl, onset_hit or vol_beat
        lvl = TubeEffectBase._read_band_power(data, source, filtered=False)
        # Preserve original kick-on-beat behavior when carve_trigger is "bass"
        return lvl, vol_beat if source == "bass" else False

    def _tube_pair(self, tube_idx: int, n: int) -> list[int]:
        if not self.config.mirror or n <= 1:
            return [tube_idx]
        if n == 6:
            col = tube_idx % 3
            return [col, col + 3]
        partner = n - 1 - tube_idx
        return [tube_idx] if partner == tube_idx else [tube_idx, partner]

    def _tube_spread_offsets(self, n: int) -> np.ndarray:
        if n <= 1:
            return np.zeros(1, dtype=np.float64)
        idx = np.arange(n, dtype=np.float64)
        if self.config.mirror:
            raw = idx % 3.0 if n == 6 else np.abs(idx - (n - 1) * 0.5)
        else:
            raw = idx
        span = float(np.max(raw))
        return raw / span if span > 1e-6 else np.zeros(n, dtype=np.float64)

    @override
    def audio_data_updated(self, data: object) -> None:
        now = time.monotonic()
        spark_fn = getattr(data, "gate_spark_scale", None)
        self._gate_spark_scale = (
            max(0.0, min(1.0, float(spark_fn()))) if callable(spark_fn) else 1.0
        )

        # Optional audio-reactive monolith base pulse
        if float(self.config.base_pulse) > 0.005:
            bp_lvl = TubeEffectBase._read_band_power(
                data, str(self.config.base_pulse_source), filtered=False
            )
            self._base_env = max(bp_lvl, self._base_env * 0.82)
        else:
            self._base_env *= 0.8

        # Shadow carve trigger
        carve_src = str(self.config.carve_trigger)
        carve_lvl, carve_discrete = self._read_trigger_level(data, carve_src)
        carve_delta = carve_lvl - self._prev_carve
        self._prev_carve = self._prev_carve * 0.72 + carve_lvl * 0.28

        b_sens = float(self.config.bass_sensitivity)
        if carve_src in ("beat", "any_onset"):
            hit = carve_discrete
        else:
            hit = carve_discrete or (
                carve_delta > (0.20 / max(0.25, b_sens)) and carve_lvl > 0.22
            )

        if hit and (now - self._last_slice_time) >= 0.11:
            self._last_slice_time = now
            strength = min(1.0, max(0.55, carve_lvl * b_sens))
            n = max(1, self._n_tubes)
            mode = str(self.config.carve_mode)
            if mode == "random_tube":
                target = self._rng.randrange(n)
            elif mode == "alternate_tubes":
                target = self._alt_parity
                self._alt_parity ^= 1
            else:
                target = 0
            self._slices.append((0.0, strength, target))
            if len(self._slices) > 6:
                self._slices = self._slices[-6:]
            self._dip_env = max(self._dip_env, strength)

        # Static spark layer 1
        self._prev_spark = self._trigger_spark_layer(
            data,
            enabled=bool(self.config.spark_enabled),
            amount=float(self.config.accent_amount),
            source=str(self.config.spark_trigger),
            sensitivity=float(self.config.high_sensitivity),
            style=str(self.config.spark_style),
            prev_val=self._prev_spark,
            grid=self._spark_grid,
        )
        # Static spark layer 2
        self._prev_spark2 = self._trigger_spark_layer(
            data,
            enabled=bool(self.config.spark_2_enabled),
            amount=float(self.config.spark_2_amount),
            source=str(self.config.spark_2_trigger),
            sensitivity=float(self.config.spark_2_sensitivity),
            style=str(self.config.spark_2_style),
            prev_val=self._prev_spark2,
            grid=self._spark2_grid,
        )

    def _trigger_spark_layer(
        self,
        data: object,
        *,
        enabled: bool,
        amount: float,
        source: str,
        sensitivity: float,
        style: str,
        prev_val: float,
        grid: np.ndarray,
    ) -> float:
        if not enabled or amount <= 0.01:
            return prev_val * 0.68
        spark_lvl, spark_discrete = self._read_trigger_level(data, source)
        spark_delta = spark_lvl - prev_val
        next_prev = prev_val * 0.68 + spark_lvl * 0.32
        if source in ("beat", "any_onset"):
            spark_hit = spark_discrete
        else:
            spark_hit = (
                spark_delta > (0.15 / max(0.25, sensitivity))
                and spark_lvl > 0.16
            )
        if spark_hit:
            n = max(1, self._n_tubes)
            sides = max(1, self._sides)
            segs = max(1, self._segs)
            lvl = min(1.0, max(0.55, spark_lvl * sensitivity * 1.35))
            hits = 2 if (style == "pixel" and lvl > 0.78) else 1
            for _ in range(hits):
                t = self._rng.randrange(n)
                s = self._rng.randrange(sides)
                k = self._rng.randrange(segs)
                for pt in self._tube_pair(t, n):
                    if style == "ring":
                        grid[pt, :, k] = np.maximum(grid[pt, :, k], lvl)
                    elif style == "bar":
                        grid[pt, s, :] = np.maximum(grid[pt, s, :], lvl)
                    else:
                        grid[pt, s, k] = max(grid[pt, s, k], lvl)
        return next_prev

    @staticmethod
    def _composite_spark_layer(
        grid: np.ndarray,
        spark_grid: np.ndarray,
        rgb: np.ndarray,
        carve: np.ndarray,
        *,
        enabled: bool,
        amount: float,
        brightness: float,
        placement: str,
    ) -> np.ndarray:
        if (
            not enabled
            or amount <= 0.005
            or brightness <= 0.005
            or not np.any(spark_grid > 0.01)
        ):
            return grid
        if placement == "in_shadow":
            pmask: np.ndarray | float = np.clip(carve * 2.5, 0.0, 1.0)
        elif placement == "rim":
            pmask = np.clip(4.0 * carve * (1.0 - carve), 0.0, 1.0)
        else:
            pmask = 1.0
        raw = spark_grid * amount * pmask
        cut = np.clip(raw * 1.6, 0.0, 1.0)[..., None] * min(1.0, brightness)
        punch = np.clip(raw, 0.0, 2.0)[..., None] * brightness
        return grid * (1.0 - cut) + rgb[None, None, None, :] * punch

    @override
    def render(self) -> None:
        now = time.monotonic()
        dt = min(0.1, max(0.001, now - self._last_time))
        self._last_time = now

        n = max(1, self._n_tubes)
        sides = max(1, self._sides)
        segs = max(1, self._segs)

        self._hum_phase += dt * float(self.config.hum_speed)
        hum = 1.0 - float(self.config.hum_depth) * 0.5 * (
            1.0 + math.sin(self._hum_phase)
        )
        pulse_boost = 1.0 + float(self.config.base_pulse) * self._base_env * 0.85
        base_lvl = min(1.0, float(self.config.base_brightness) * hum * pulse_boost)

        # Advance shadow slices
        spd = float(self.config.speed)
        decay = float(self.config.shadow_decay)
        spread = float(self.config.tube_spread)
        max_prog = 1.25 + spread * 0.55
        next_slices: list[tuple[float, float, int]] = []
        for prog, strength, target in self._slices:
            n_prog = prog + dt * spd * 0.85
            n_str = strength * (decay ** (dt * 12.0))
            if n_prog <= max_prog and n_str > 0.04:
                next_slices.append((n_prog, n_str, target))
        self._slices = next_slices
        self._dip_env *= decay ** (dt * 24.0)
        if self._dip_env < 1e-3:
            self._dip_env = 0.0

        # Build 3D shadow mask (n, sides, segs) in 0..1
        shadow = np.zeros((n, sides, segs), dtype=np.float64)
        mode = str(self.config.carve_mode)
        width = max(0.4, float(self.config.shadow_width))

        if mode == "blackout_dip":
            shadow[:, :, :] = self._dip_env
        elif mode == "random_tube":
            for _prog, strength, target in self._slices:
                for pt in self._tube_pair(target % n, n):
                    shadow[pt, :, :] = np.maximum(shadow[pt, :, :], strength)
        elif mode == "alternate_tubes":
            for _prog, strength, parity in self._slices:
                for t in range(n):
                    group = (t % 3) if (self.config.mirror and n == 6) else t
                    if (group % 2) == (parity % 2):
                        shadow[t, :, :] = np.maximum(shadow[t, :, :], strength)
        elif mode == "bar_sweep":
            side_idx = np.arange(sides, dtype=np.float64)
            bar_w = max(0.35, width * 0.45)
            offsets = self._tube_spread_offsets(n)
            for prog, strength, _target in self._slices:
                for t in range(n):
                    t_prog = prog - offsets[t] * spread * 0.45
                    if t_prog < -0.1 or t_prog > 1.25:
                        continue
                    pos = (t_prog * sides) % max(1, sides)
                    dist = np.abs(side_idx - pos)
                    dist = np.minimum(dist, sides - dist)
                    band = np.exp(-0.5 * (dist / bar_w) ** 2) * strength
                    shadow[t, :, :] = np.maximum(
                        shadow[t, :, :], band[:, None]
                    )
        else:
            seg_idx = np.arange(segs, dtype=np.float64)
            center = (segs - 1) * 0.5
            offsets = self._tube_spread_offsets(n)
            for prog, strength, _target in self._slices:
                for t in range(n):
                    t_prog = prog - offsets[t] * spread * 0.45
                    if t_prog < -0.15 or t_prog > 1.25:
                        continue
                    if mode == "slice_up":
                        pos = t_prog * max(1, segs - 1)
                        band = np.exp(-0.5 * ((seg_idx - pos) / width) ** 2)
                    elif mode == "slice_down":
                        pos = (1.0 - t_prog) * max(1, segs - 1)
                        band = np.exp(-0.5 * ((seg_idx - pos) / width) ** 2)
                    elif mode == "center_in":
                        radius = (1.0 - t_prog) * max(1.0, center + 1.0)
                        band = np.exp(
                            -0.5
                            * (
                                (np.abs(seg_idx - center) - radius)
                                / (width * 0.75)
                            )
                            ** 2
                        )
                    else:  # center_split
                        radius = t_prog * max(1.0, center + 1.0)
                        band = np.exp(
                            -0.5
                            * (
                                (np.abs(seg_idx - center) - radius)
                                / (width * 0.75)
                            )
                            ** 2
                        )
                    shadow[t, :, :] = np.maximum(
                        shadow[t, :, :], (band * strength)[None, :]
                    )

        carve = np.clip(shadow * float(self.config.shadow_depth), 0.0, 1.0)
        lit = np.clip(base_lvl * (1.0 - carve), 0.0, 1.0)
        shad_lvl = np.clip(base_lvl * carve, 0.0, 1.0)

        grid = (
            self._base_rgb[None, None, None, :] * lit[..., None]
            + self._shadow_rgb[None, None, None, :] * shad_lvl[..., None]
        )

        spark_gate = float(getattr(self, "_gate_spark_scale", 1.0))
        # Static/rim sparks (layer 1 & layer 2) with crisp base-layer separation
        self._spark_grid *= float(self.config.spark_decay) ** (dt * 30.0)
        grid = self._composite_spark_layer(
            grid,
            self._spark_grid,
            self._accent_rgb,
            carve,
            enabled=bool(self.config.spark_enabled),
            amount=float(self.config.accent_amount),
            brightness=float(self.config.spark_brightness) * spark_gate,
            placement=str(self.config.spark_placement),
        )
        self._spark2_grid *= float(self.config.spark_2_decay) ** (dt * 30.0)
        grid = self._composite_spark_layer(
            grid,
            self._spark2_grid,
            self._spark2_rgb,
            carve,
            enabled=bool(self.config.spark_2_enabled),
            amount=float(self.config.spark_2_amount),
            brightness=float(self.config.spark_2_brightness) * spark_gate,
            placement=str(self.config.spark_2_placement),
        )

        grid = TubeEffectBase.mirror_tube_sides(
            grid,
            enabled=bool(self.config.mirror),
            n_tubes=self._n_tubes,
            sides=self._sides,
        )
        flat_rgb = grid.reshape(-1, 3)
        if len(flat_rgb) == self.pixel_count:
            self.pixels = np.clip(flat_rgb, 0.0, 255.0)
        else:
            out = np.tile(self._base_rgb * base_lvl, (self.pixel_count, 1))
            count = min(len(flat_rgb), self.pixel_count)
            out[:count] = flat_rgb[:count]
            self.pixels = np.clip(out, 0.0, 255.0)
