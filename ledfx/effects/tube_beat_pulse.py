from typing import Literal, override

import numpy as np
from pydantic import Field

from ledfx.configuration.fields import CoercedFloat
from ledfx.configuration.plugin import TypedConfig
from ledfx.effects.tube_base import TubeEffectBase, decay_factor


class TubeBeatPulseEffect(TubeEffectBase):
    """Symmetric ring wave across tubes with beat pulse, origin, and symmetry controls."""

    NAME = "Tube Beat Pulse"

    class Config(TubeEffectBase.Config):
        speed: CoercedFloat = Field(
            0.85, description="Animation speed", ge=0.05, le=10.0
        )
        beat_flash: CoercedFloat = Field(
            0.85,
            description="Brightness flash / pump on beat transients",
            ge=0.0,
            le=1.0,
        )
        pulse_width: CoercedFloat = Field(
            1.2, description="Ring pulse sharpness", ge=0.3, le=4.0
        )
        wave_count: CoercedFloat = Field(
            1.0,
            description="Number of simultaneous ring waves per tube",
            ge=0.5,
            le=4.0,
        )
        origin: Literal["center", "edges", "start", "end"] = Field(
            "center",
            description="Where ring waves originate along each tube",
        )
        direction: Literal["outward", "inward"] = Field(
            "outward",
            description="Wave travel direction",
        )
        symmetry_mode: Literal["auto", "mirror", "point", "chase", "unison"] = (
            Field(
                "auto",
                description=(
                    "Tube phase symmetry: auto (default base mirror), mirror "
                    "(fold loop ends 0,1,2,2,1,0), point (0,1,2,0,1,2), "
                    "chase (0..N-1), or unison (all in phase)"
                ),
            )
        )
        tube_phase_spread: CoercedFloat = Field(
            0.3,
            description="Phase offset between adjacent tubes",
            ge=0.0,
            le=1.5,
        )
        base_floor: CoercedFloat = Field(
            0.3,
            description="Resting brightness floor between beats",
            ge=0.0,
            le=0.7,
        )
        beat_speed_boost: CoercedFloat = Field(
            2.0,
            description="How much bass accelerates wave travel speed",
            ge=0.0,
            le=4.0,
        )
        flip_on_beat: bool = Field(
            False,
            description="Reverse travel direction on beat/onset transients",
        )
        mirror_sides: bool = Field(
            True,
            description="Reverse tube sides on the second half when mirrored (on for vertical pillars, off for horizontal wings)",
        )
        audio_punch: CoercedFloat = Field(
            0.65,
            description="How strongly bass/beats widen and launch ring bursts",
            ge=0.0,
            le=1.0,
        )
        bg_layer: Literal["off", "counter_wave", "glow"] = Field(
            "counter_wave",
            description="Simple background layer blended with the main ring wave",
        )
        bg_intensity: CoercedFloat = Field(
            0.35,
            description="Brightness of the background layer",
            ge=0.0,
            le=1.0,
        )

    config = TypedConfig(Config)

    @override
    def on_activate(self, pixel_count: int) -> None:
        super().on_activate(pixel_count)
        self._dir: float = 1.0
        self._burst_pos: float = 2.0
        self._burst_amp: float = 0.0
        self._burst_cooldown: float = 0.0
        self._bg_phase: float = 0.0
        self._smooth_energy: float = 0.0
        self._smooth_bg: float = 0.0

    @override
    def _tube_phase_offsets(self) -> np.ndarray:
        n = self._n_tubes
        mode = self.config.symmetry_mode
        if n <= 1 or mode == "unison":
            return np.zeros(n, dtype=np.float64)
        if mode == "chase":
            return np.arange(n, dtype=np.float64)
        if mode == "point":
            half = max(1, n // 2)
            return np.arange(n, dtype=np.float64) % float(half)
        if mode == "mirror":
            idx = np.arange(n, dtype=np.float64)
            return np.minimum(idx, (n - 1) - idx)
        return super()._tube_phase_offsets()

    @override
    def _should_mirror_sides(self) -> bool:
        return bool(self.config.mirror) and bool(self.config.mirror_sides)

    @override
    def render(self) -> None:
        dt = self._dt()
        punch = float(self.config.audio_punch)
        self._burst_cooldown = max(0.0, self._burst_cooldown - dt)

        # Smooth audio envelopes (fast attack, gentle release) to prevent jitter
        raw_energy = max(float(self._low), float(self._mid) * 0.7)
        e_rate = 10.0 if raw_energy > self._smooth_energy else 3.8
        self._smooth_energy += (raw_energy - self._smooth_energy) * min(
            1.0, dt * e_rate
        )
        raw_bg = max(float(self._mid), float(self._high) * 0.75)
        bg_rate = 6.0 if raw_bg > self._smooth_bg else 2.5
        self._smooth_bg += (raw_bg - self._smooth_bg) * min(1.0, dt * bg_rate)

        if self._onset:
            self._onset = False
            if self.config.flip_on_beat:
                self._dir *= -1.0
            if punch > 0.01 and self._burst_cooldown <= 0.0:
                self._burst_pos = 0.0
                self._burst_amp = min(1.0, 0.5 + 0.5 * self._smooth_energy)
                self._burst_cooldown = 0.22

        dir_sign = self._dir * (
            1.0 if self.config.direction == "outward" else -1.0
        )
        boost = 1.0 + float(self.config.reactivity) * self._smooth_energy * float(
            self.config.beat_speed_boost
        )
        self._phase = (
            self._phase + dir_sign * dt * float(self.config.speed) * boost
        ) % 1.0

        segs = (
            np.linspace(0.0, 1.0, self._segs, dtype=np.float64)[None, None, :]
            if self._segs > 1
            else np.zeros((1, 1, 1), dtype=np.float64)
        )
        origin = self.config.origin
        if origin == "edges":
            coord = 1.0 - np.abs(segs - 0.5) * 2.0
        elif origin == "start":
            coord = segs
        elif origin == "end":
            coord = 1.0 - segs
        else:
            coord = np.abs(segs - 0.5) * 2.0

        tubes = self._tube_phase_offsets()[:, None, None] * float(
            self.config.tube_phase_spread
        )

        # Smooth sound-reactive ring width
        base_pw = float(self.config.pulse_width)
        dyn_pw = max(
            0.35, base_pw * (1.0 + 0.35 * punch * (0.4 - self._smooth_energy))
        )

        wave = 0.5 + 0.5 * np.cos(
            (coord * float(self.config.wave_count) - self._phase + tubes)
            * 2.0
            * np.pi
        )
        shaped = wave**dyn_pw

        floor = float(self.config.base_floor)
        reactive_lvl = min(
            1.0,
            self._smooth_energy * (0.85 + 0.85 * float(self.config.reactivity))
            + 0.12 * (1.0 - punch),
        )
        amp = floor + (1.0 - floor) * reactive_lvl
        grid = np.broadcast_to(shaped * amp, self._grid.shape).copy()

        # Beat-launched shockwave ring (gentler persistence so ring traverses full tube)
        if self._burst_amp > 0.01 and punch > 0.01:
            self._burst_pos += dt * max(1.2, float(self.config.speed) * 1.5)
            self._burst_amp *= decay_factor(float(self.config.decay) ** 0.45, dt)
            ring = np.exp(-((coord - self._burst_pos) / 0.2) ** 2)
            grid = np.clip(
                grid + ring * (self._burst_amp * punch * 0.75), 0.0, 1.0
            )

        # Simple smooth background layer
        bg_mode = self.config.bg_layer
        bg_int = float(self.config.bg_intensity)
        if bg_mode != "off" and bg_int > 0.005:
            bg_amp = bg_int * (0.25 + 0.75 * min(1.0, self._smooth_bg * 1.25))
            self._bg_phase += (
                -dir_sign * dt * max(0.2, float(self.config.speed) * 0.45)
            )
            if bg_mode == "counter_wave":
                cwave = 0.5 + 0.5 * np.cos(
                    (
                        coord * max(0.5, float(self.config.wave_count))
                        - self._bg_phase
                        - tubes * 0.5
                    )
                    * 2.0
                    * np.pi
                )
                bg_grid = (cwave ** max(0.8, base_pw * 1.15)) * bg_amp
                grid = np.clip(
                    np.maximum(grid, bg_grid) + bg_grid * 0.2, 0.0, 1.0
                )
            elif bg_mode == "glow":
                breath = 0.6 + 0.4 * np.sin(
                    self._bg_phase * 2.0 * np.pi + tubes
                )
                bed = (1.0 - 0.5 * coord) * breath * bg_amp
                grid = np.clip(grid + bed * (1.0 - grid * 0.5), 0.0, 1.0)

        self._render_grid(grid)
