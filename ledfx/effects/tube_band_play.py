import random
from typing import ClassVar, Literal, override

import numpy as np
from pydantic import Field

from ledfx.color import parse_color
from ledfx.configuration.fields import CoercedFloat, Color
from ledfx.configuration.plugin import TypedConfig
from ledfx.effects.tube_base import TubeEffectBase


class TubeBandPlayEffect(TubeEffectBase):
    """Band-targeted (beat/bass/mids/highs) ring & band effect with two definable colors."""

    NAME = "Tube Band Play"
    RESTART_ON_COLOR_CHANGE: ClassVar[bool] = False

    class Config(TubeEffectBase.Config):
        mirror: bool = Field(
            False, description="Mirror output across virtual"
        )
        band: Literal["beat", "bass", "mids", "highs"] = Field(
            "mids", description="Frequency band driving this tube pair"
        )
        mode: Literal[
            "pulse",
            "head_expand",
            "ring_sparkle",
            "band_sparkle",
            "ring_wave",
            "side_spin",
        ] = Field("pulse", description="Ring/band pattern for this tube pair")
        base_color: Color = Field(
            "#1b1054", description="Resting background color across the tube pair"
        )
        base_brightness: CoercedFloat = Field(
            0.35,
            description="Resting brightness of the base color",
            ge=0.0,
            le=1.0,
        )
        color: Color = Field(
            "#00e5ff", description="Active band-reactive color"
        )
        sensitivity: CoercedFloat = Field(
            1.3, description="Band sensitivity multiplier", ge=0.2, le=3.0
        )
        decay: CoercedFloat = Field(
            0.78, description="Envelope / sparkle decay persistence", ge=0.1, le=0.98
        )
        speed: CoercedFloat = Field(
            1.5, description="Animation speed for wave / spin modes", ge=0.1, le=6.0
        )

    config = TypedConfig(Config)

    @override
    def on_activate(self, pixel_count: int) -> None:
        super().on_activate(pixel_count)
        self._band_env = 0.0
        self._beat_env = 0.0
        self._ring_flash = np.zeros(
            (self._n_tubes, self._segs), dtype=np.float64
        )
        self._band_flash = np.zeros(
            (self._n_tubes, self._sides), dtype=np.float64
        )
        self._side_pos = 0.0
        self._rng = random.Random()
        self._update_rgb()

    def _update_rgb(self) -> None:
        self._base_rgb = np.array(
            parse_color(self.config.base_color), dtype=np.float64
        )
        self._primary_rgb = np.array(
            parse_color(self.config.color), dtype=np.float64
        )

    @override
    def config_updated(self, config: object) -> None:
        super().config_updated(config)
        self._update_rgb()

    @override
    def audio_data_updated(self, data: object) -> None:
        super().audio_data_updated(data)
        beat_fn = getattr(data, "volume_beat_now", None)
        if self._onset or (callable(beat_fn) and bool(beat_fn())):
            self._beat_env = 1.0
            self._onset = False

    def _current_band_level(self, dt: float) -> float:
        sens = float(self.config.sensitivity)
        band = str(self.config.band)
        decay_pow = float(self.config.decay) ** (dt * 24.0)
        self._beat_env *= decay_pow
        if band == "beat":
            raw = max(self._beat_env, self._low * sens)
        elif band == "bass":
            raw = self._low * sens
        elif band == "highs":
            raw = self._high * sens
        else:
            raw = self._mid * sens
        clamped = float(np.clip(raw, 0.0, 1.0))
        self._band_env = max(clamped, self._band_env * decay_pow)
        return self._band_env

    @override
    def render(self) -> None:
        dt = self._dt()
        lvl = self._current_band_level(dt)
        spd = float(self.config.speed)
        mode = str(self.config.mode)
        decay_pow = float(self.config.decay) ** (dt * 24.0)

        self._phase += dt * spd * (0.5 + 1.4 * lvl)
        blend = np.zeros(self._grid.shape, dtype=np.float64)

        if mode == "pulse":
            blend[:] = lvl
        elif mode == "head_expand":
            segs = np.arange(self._segs, dtype=np.float64)
            reach = lvl * float(self._segs)
            ring_blend = np.clip(reach - segs, 0.0, 1.0)
            blend[:, :, :] = ring_blend[None, None, :]
        elif mode == "ring_sparkle":
            self._ring_flash *= decay_pow
            self._ring_flash[self._ring_flash < 1e-3] = 0.0
            if lvl > 0.08:
                count = max(1, int(lvl * self._n_tubes * 1.5))
                for _ in range(count):
                    t = self._rng.randrange(self._n_tubes)
                    g = self._rng.randrange(self._segs)
                    self._ring_flash[t, g] = min(
                        1.0, max(self._ring_flash[t, g], 0.55 + 0.45 * lvl)
                    )
            blend[:, :, :] = self._ring_flash[:, None, :]
        elif mode == "band_sparkle":
            self._band_flash *= decay_pow
            self._band_flash[self._band_flash < 1e-3] = 0.0
            if lvl > 0.08:
                count = max(1, int(lvl * self._n_tubes))
                for _ in range(count):
                    t = self._rng.randrange(self._n_tubes)
                    s = self._rng.randrange(self._sides)
                    self._band_flash[t, s] = min(
                        1.0, max(self._band_flash[t, s], 0.55 + 0.45 * lvl)
                    )
            blend[:, :, :] = self._band_flash[:, :, None]
        elif mode == "ring_wave":
            segs = np.arange(self._segs, dtype=np.float64) / max(1, self._segs)
            wave = (0.5 + 0.5 * np.cos((segs - self._phase) * 2.0 * np.pi)) ** 1.5
            blend[:, :, :] = (wave * lvl)[None, None, :]
        elif mode == "side_spin":
            self._side_pos = (self._side_pos + dt * spd * (1.2 + 2.5 * lvl)) % max(
                1, self._sides
            )
            sides = np.arange(self._sides, dtype=np.float64)
            dist = np.abs(sides - self._side_pos)
            dist = np.minimum(dist, max(1, self._sides) - dist)
            ring_w = np.clip(1.0 - dist / 1.15, 0.0, 1.0) * lvl
            blend[:, :, :] = ring_w[None, :, None]

        flat = np.clip(blend.reshape(-1), 0.0, 1.0)
        if len(flat) != self.pixel_count:
            buf = np.zeros(self.pixel_count, dtype=np.float64)
            n = min(len(flat), self.pixel_count)
            buf[:n] = flat[:n]
            flat = buf

        rest = self._base_rgb * float(self.config.base_brightness)
        cols = (
            rest[None, :] * (1.0 - flat[:, None])
            + self._primary_rgb[None, :] * flat[:, None]
        )
        self.pixels = np.clip(cols, 0.0, 255.0)
