import random
from typing import ClassVar, Literal, override

import numpy as np
from pydantic import Field

from ledfx.configuration.fields import CoercedFloat, Color
from ledfx.configuration.plugin import TypedConfig
from ledfx.effects.tube_base import TubeEffectBase, parse_rgb


class TubeBandPlayEffect(TubeEffectBase):
    """Band-targeted (beat/bass/mids/highs) ring & band effect with two definable colors."""

    NAME = "Tube Band Play"
    RESTART_ON_COLOR_CHANGE: ClassVar[bool] = False
    HIDDEN_KEYS: ClassVar[list[str]] = [
        "reactivity",
        "beat_flash",
        "color_by_intensity",
        "gradient",
        "gradient_roll",
        "background_color",
        "background_brightness",
    ]

    class Config(TubeEffectBase.Config):
        mirror: bool = Field(
            False, description="Mirror output across virtual"
        )
        band: Literal[
            "beat", "bass", "low_mids", "high_mids", "mids", "highs"
        ] = Field(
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
        threshold: CoercedFloat = Field(
            0.08,
            description="Noise-floor gate (ignores quiet band bleed below this level)",
            ge=0.0,
            le=0.5,
        )
        smoothing: CoercedFloat = Field(
            0.35,
            description="Envelope attack smoothing (higher = smoother pulse, less flicker)",
            ge=0.0,
            le=1.0,
        )
        decay: CoercedFloat = Field(
            0.78, description="Envelope / sparkle decay persistence", ge=0.1, le=0.98
        )
        speed: CoercedFloat = Field(
            1.5, description="Animation speed for wave / spin modes", ge=0.1, le=6.0
        )
        sparkle_rate: CoercedFloat = Field(
            6.0,
            description="Max sparkle triggers per second in ring/band sparkle modes",
            ge=0.5,
            le=24.0,
        )
        sparkle_attack: CoercedFloat = Field(
            0.04,
            description="Soft fade-in seconds for each sparkle hit",
            ge=0.0,
            le=0.35,
        )

    config = TypedConfig(Config)

    @override
    def on_activate(self, pixel_count: int) -> None:
        super().on_activate(pixel_count)
        self._band_env = 0.0
        self._beat_env = 0.0
        self._raw_low = 0.0
        self._raw_low_mid = 0.0
        self._raw_high_mid = 0.0
        self._raw_mid = 0.0
        self._raw_high = 0.0
        self._band_avg = 0.0
        self._band_rise = False
        self._sparkle_accum = 0.0
        self._last_ring_slot: tuple[int, int] = (-1, -1)
        self._last_band_slot: tuple[int, int] = (-1, -1)
        self._ring_flash = np.zeros(
            (self._n_tubes, self._segs), dtype=np.float64
        )
        self._ring_target = np.zeros(
            (self._n_tubes, self._segs), dtype=np.float64
        )
        self._band_flash = np.zeros(
            (self._n_tubes, self._sides), dtype=np.float64
        )
        self._band_target = np.zeros(
            (self._n_tubes, self._sides), dtype=np.float64
        )
        self._side_pos = 0.0
        self._rng = random.Random()
        self._update_rgb()

    def _update_rgb(self) -> None:
        self._base_rgb = parse_rgb(self.config.base_color)
        self._primary_rgb = parse_rgb(self.config.color)

    @override
    def config_updated(self, config: object) -> None:
        super().config_updated(config)
        self._update_rgb()

    def _selected_band_raw(self) -> float:
        band = str(self.config.band)
        if band in ("beat", "bass"):
            return self._raw_low
        if band == "low_mids":
            return self._raw_low_mid
        if band == "high_mids":
            return self._raw_high_mid
        if band == "highs":
            return self._raw_high
        return self._raw_mid

    @override
    def audio_data_updated(self, data: object) -> None:
        super().audio_data_updated(data)
        self._raw_low = max(
            0.0,
            float(
                np.nan_to_num(
                    self._read_band_power(data, "bass", filtered=True),
                    nan=0.0,
                    posinf=1.0,
                    neginf=0.0,
                )
            ),
        )
        self._raw_low_mid = max(
            0.0,
            float(
                np.nan_to_num(
                    self._read_band_power(data, "low_mids", filtered=True),
                    nan=0.0,
                    posinf=1.0,
                    neginf=0.0,
                )
            ),
        )
        self._raw_high_mid = max(
            0.0,
            float(
                np.nan_to_num(
                    self._read_band_power(data, "high_mids", filtered=True),
                    nan=0.0,
                    posinf=1.0,
                    neginf=0.0,
                )
            ),
        )
        self._raw_mid = max(
            0.0,
            float(
                np.nan_to_num(
                    self._read_band_power(data, "mids", filtered=True),
                    nan=0.0,
                    posinf=1.0,
                    neginf=0.0,
                )
            ),
        )
        self._raw_high = max(
            0.0,
            float(
                np.nan_to_num(
                    self._read_band_power(data, "highs", filtered=True),
                    nan=0.0,
                    posinf=1.0,
                    neginf=0.0,
                )
            ),
        )
        beat_fn = getattr(data, "volume_beat_now", None)
        beat_hit = callable(beat_fn) and bool(beat_fn())
        if beat_hit:
            self._beat_env = 1.0
        self._onset = False

        prev_avg = self._band_avg
        cur_raw = self._selected_band_raw()
        self._band_avg = prev_avg * 0.88 + cur_raw * 0.12
        if (str(self.config.band) == "beat" and beat_hit) or (
            cur_raw > max(0.12, prev_avg * 1.28)
        ):
            self._band_rise = True

    def _current_band_level(self, dt: float) -> float:
        sens = float(self.config.sensitivity)
        band = str(self.config.band)
        decay_pow = float(self.config.decay) ** (dt * 24.0)
        self._beat_env *= decay_pow
        if band == "beat":
            raw = max(self._beat_env, self._raw_low * sens)
        else:
            raw = self._selected_band_raw() * sens

        thresh = float(self.config.threshold)
        if raw <= thresh:
            target = 0.0
        else:
            target = float(
                np.clip((raw - thresh) / max(1e-6, 1.0 - thresh), 0.0, 1.0)
            )

        smoothing = float(self.config.smoothing)
        if target >= self._band_env:
            if smoothing <= 0.01:
                self._band_env = target
            else:
                attack_hz = 45.0 * (0.12**smoothing)
                alpha = 1.0 - float(np.exp(-dt * attack_hz))
                self._band_env += (target - self._band_env) * alpha
        else:
            self._band_env = max(target, self._band_env * decay_pow)
        return self._band_env

    def _step_sparkle_layer(
        self,
        dt: float,
        lvl: float,
        decay_pow: float,
        sub_count: int,
        cur: np.ndarray,
        target: np.ndarray,
        last_slot: tuple[int, int],
    ) -> tuple[int, int]:
        target *= decay_pow
        target[target < 1e-3] = 0.0

        if lvl > 0.05:
            rate = float(self.config.sparkle_rate)
            boost = 0.45 if self._band_rise else 0.0
            self._band_rise = False
            self._sparkle_accum = min(
                2.0,
                self._sparkle_accum + dt * rate * (0.45 + 0.85 * lvl) + boost,
            )
            spawns = int(self._sparkle_accum)
            if spawns > 0:
                self._sparkle_accum -= spawns
                slots = [
                    (t, s)
                    for t in range(self._n_tubes)
                    for s in range(sub_count)
                ]
                amp = 0.55 + 0.45 * lvl
                for _ in range(spawns):
                    if len(slots) > 1 and last_slot in slots:
                        pool = [sl for sl in slots if sl != last_slot]
                        chosen = self._rng.choice(pool)
                    else:
                        chosen = self._rng.choice(slots)
                    last_slot = chosen
                    t_idx, sub_idx = chosen
                    target[t_idx, sub_idx] = min(
                        1.0, max(float(target[t_idx, sub_idx]), amp)
                    )
        else:
            self._band_rise = False
            self._sparkle_accum = 0.0

        attack = float(self.config.sparkle_attack)
        if attack <= 0.005:
            cur[...] = target
        else:
            rising = target > cur
            if np.any(rising):
                step = min(1.0, dt / attack)
                cur[rising] += (target[rising] - cur[rising]) * step
            falling = ~rising
            if np.any(falling):
                cur[falling] = target[falling]
            cur[cur < 1e-3] = 0.0
        return last_slot

    @override
    def render(self) -> None:
        dt = self._dt()
        lvl = self._current_band_level(dt)
        spd = float(self.config.speed)
        mode = str(self.config.mode)
        decay_pow = float(self.config.decay) ** (dt * 24.0)

        self._phase = (self._phase + dt * spd * (0.5 + 1.4 * lvl)) % 1.0
        blend = np.zeros(self._grid.shape, dtype=np.float64)

        if mode == "pulse":
            blend[:] = lvl
        elif mode == "head_expand":
            segs = np.arange(self._segs, dtype=np.float64)
            reach = lvl * float(self._segs)
            ring_blend = np.clip(reach - segs, 0.0, 1.0)
            blend[:, :, :] = ring_blend[None, None, :]
        elif mode == "ring_sparkle":
            self._last_ring_slot = self._step_sparkle_layer(
                dt,
                lvl,
                decay_pow,
                self._segs,
                self._ring_flash,
                self._ring_target,
                self._last_ring_slot,
            )
            blend[:, :, :] = self._ring_flash[:, None, :]
        elif mode == "band_sparkle":
            self._last_band_slot = self._step_sparkle_layer(
                dt,
                lvl,
                decay_pow,
                self._sides,
                self._band_flash,
                self._band_target,
                self._last_band_slot,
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

        blend = self.mirror_tube_sides(
            blend,
            enabled=bool(self.config.mirror),
            n_tubes=self._n_tubes,
            sides=self._sides,
        )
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
