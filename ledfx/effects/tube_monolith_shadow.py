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


class TubeMonolithShadowEffect(AudioReactiveEffect):
    """Negative-space industrial monolith: steady eerie glow carved by dark bass shadows and static rim sparks."""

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
        # Shadow carve layer
        carve_mode: Literal[
            "slice_up", "slice_down", "center_split", "blackout_dip"
        ] = Field(
            "slice_up",
            description="How bass/kick carves dark shadow space into the monolith",
        )
        speed: CoercedFloat = Field(
            1.4,
            description="Shadow slice travel speed",
            ge=0.1,
            le=8.0,
        )
        shadow_depth: CoercedFloat = Field(
            0.95,
            description="How dark the carved shadow cuts (1.0 = pure black)",
            ge=0.1,
            le=1.0,
        )
        shadow_width: CoercedFloat = Field(
            1.8,
            description="Width of carved shadow slice in tube segments",
            ge=0.5,
            le=5.0,
        )
        shadow_decay: CoercedFloat = Field(
            0.84,
            description="How long carved shadows linger before refilling",
            ge=0.2,
            le=0.97,
        )
        bass_sensitivity: CoercedFloat = Field(
            0.75,
            description="Sensitivity of shadow carving to bass/kick hits",
            ge=0.1,
            le=2.0,
        )
        # Accent / spark layer
        accent_color: Color = Field(
            "#ff3b1f",
            description="High-frequency metallic spark / accent color",
        )
        accent_amount: CoercedFloat = Field(
            0.85,
            description="Intensity of high-frequency static sparks (0 = off, >1 = overdrive)",
            ge=0.0,
            le=2.0,
        )
        high_sensitivity: CoercedFloat = Field(
            0.85,
            description="Sensitivity of static sparks to high-frequency transients",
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
        self._low = 0.0
        self._high = 0.0
        self._prev_low = 0.0
        self._prev_high = 0.0
        self._rng = random.Random()
        self._slices: list[tuple[float, float]] = []  # (progress 0..1, strength)
        self._dip_env = 0.0
        self._spark_grid = np.zeros(
            (n, max(1, self._sides), max(1, self._segs)), dtype=np.float64
        )
        self._last_slice_time = 0.0
        self._update_rgb()

    def _update_rgb(self) -> None:
        self._base_rgb = np.array(
            parse_color(self.config.base_color), dtype=np.float64
        )
        self._accent_rgb = np.array(
            parse_color(self.config.accent_color), dtype=np.float64
        )

    @override
    def config_updated(self, config: object) -> None:
        self.mirror = False
        self._update_rgb()

    @override
    def audio_data_updated(self, data: object) -> None:
        low = float(np.max(data.lows_power(filtered=False)))  # type: ignore[attr-defined]
        high = float(np.max(data.high_power(filtered=False)))  # type: ignore[attr-defined]
        vol_beat = bool(data.volume_beat_now())  # type: ignore[attr-defined]

        low_delta = low - self._prev_low
        high_delta = high - self._prev_high
        self._prev_low = self._prev_low * 0.72 + low * 0.28
        self._prev_high = self._prev_high * 0.68 + high * 0.32

        self._low = max(low, self._low * 0.80)
        self._high = max(high, self._high * 0.72)

        now = time.monotonic()
        b_sens = float(self.config.bass_sensitivity)
        kick = vol_beat or (low_delta > (0.20 / max(0.25, b_sens)) and low > 0.25)
        if kick and (now - self._last_slice_time) >= 0.11:
            self._last_slice_time = now
            strength = min(1.0, max(0.55, low * b_sens))
            self._slices.append((0.0, strength))
            if len(self._slices) > 6:
                self._slices = self._slices[-6:]
            self._dip_env = max(self._dip_env, strength)

        h_sens = float(self.config.high_sensitivity)
        if (
            float(self.config.accent_amount) > 0.01
            and high_delta > (0.15 / max(0.25, h_sens))
            and high > 0.16
        ):
            n = max(1, self._n_tubes)
            sides = max(1, self._sides)
            segs = max(1, self._segs)
            lvl = min(1.0, max(0.55, high * h_sens * 1.35))
            hits = 2 if lvl > 0.78 else 1
            for _ in range(hits):
                t = self._rng.randrange(n)
                s = self._rng.randrange(sides)
                k = self._rng.randrange(segs)
                if self.config.mirror and n > 1:
                    pair = [t % 3, (t % 3) + 3] if n == 6 else [t, n - 1 - t]
                    for pt in pair:
                        self._spark_grid[pt, s, k] = max(
                            self._spark_grid[pt, s, k], lvl
                        )
                else:
                    self._spark_grid[t, s, k] = max(
                        self._spark_grid[t, s, k], lvl
                    )

    @override
    def render(self) -> None:
        now = time.monotonic()
        dt = min(0.1, max(0.001, now - self._last_time))
        self._last_time = now

        n = max(1, self._n_tubes)
        sides = max(1, self._sides)
        segs = max(1, self._segs)

        self._hum_phase += dt * 1.4
        hum = 1.0 - float(self.config.hum_depth) * 0.5 * (
            1.0 + math.sin(self._hum_phase)
        )
        base_lvl = float(self.config.base_brightness) * hum

        # Advance shadow slices
        spd = float(self.config.speed)
        decay = float(self.config.shadow_decay)
        next_slices: list[tuple[float, float]] = []
        for prog, strength in self._slices:
            n_prog = prog + dt * spd * 0.85
            n_str = strength * (decay ** (dt * 12.0))
            if n_prog <= 1.25 and n_str > 0.04:
                next_slices.append((n_prog, n_str))
        self._slices = next_slices
        self._dip_env *= decay ** (dt * 24.0)
        if self._dip_env < 1e-3:
            self._dip_env = 0.0

        # Build shadow mask (0 = no shadow, 1 = full carve)
        seg_idx = np.arange(segs, dtype=np.float64)
        shadow = np.zeros(segs, dtype=np.float64)
        mode = str(self.config.carve_mode)
        width = max(0.4, float(self.config.shadow_width))
        if mode == "blackout_dip":
            shadow[:] = self._dip_env
        else:
            for prog, strength in self._slices:
                if mode == "slice_up":
                    pos = prog * max(1, segs - 1)
                    band = np.exp(-0.5 * ((seg_idx - pos) / width) ** 2)
                elif mode == "slice_down":
                    pos = (1.0 - prog) * max(1, segs - 1)
                    band = np.exp(-0.5 * ((seg_idx - pos) / width) ** 2)
                else:  # center_split
                    center = (segs - 1) * 0.5
                    radius = prog * max(1.0, center + 1.0)
                    band = np.exp(-0.5 * ((np.abs(seg_idx - center) - radius) / (width * 0.75)) ** 2)
                shadow = np.maximum(shadow, band * strength)

        carve = np.clip(shadow * float(self.config.shadow_depth), 0.0, 1.0)
        lit = np.clip(base_lvl * (1.0 - carve), 0.0, 1.0)

        grid = (
            self._base_rgb[None, None, None, :]
            * np.broadcast_to(lit[None, None, :], (n, sides, segs))[..., None]
        )

        # High-frequency static/rim sparks with crisp base-layer separation
        self._spark_grid *= 0.78 ** (dt * 30.0)
        acc_amt = float(self.config.accent_amount)
        if acc_amt > 0.005 and np.any(self._spark_grid > 0.01):
            raw = self._spark_grid * acc_amt
            cut = np.clip(raw * 1.6, 0.0, 1.0)[..., None]
            punch = np.clip(raw, 0.0, 2.0)[..., None]
            grid = grid * (1.0 - cut) + self._accent_rgb[None, None, None, :] * punch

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
