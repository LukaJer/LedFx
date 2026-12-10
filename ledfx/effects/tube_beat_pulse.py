from typing import Literal, override

import numpy as np
from pydantic import Field

from ledfx.configuration.fields import CoercedFloat
from ledfx.configuration.plugin import TypedConfig
from ledfx.effects.tube_base import TubeEffectBase


class TubeBeatPulseEffect(TubeEffectBase):
    """Symmetric ring wave across tubes with beat pulse, origin, and symmetry controls."""

    NAME = "Tube Beat Pulse"

    class Config(TubeEffectBase.Config):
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

    config = TypedConfig(Config)

    @override
    def on_activate(self, pixel_count: int) -> None:
        super().on_activate(pixel_count)
        self._dir: float = 1.0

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
    def render(self) -> None:
        dt = self._dt()
        if self._onset:
            self._onset = False
            if self.config.flip_on_beat:
                self._dir *= -1.0

        dir_sign = self._dir * (
            1.0 if self.config.direction == "outward" else -1.0
        )
        boost = 1.0 + float(self.config.reactivity) * self._low * float(
            self.config.beat_speed_boost
        )
        self._phase += dir_sign * dt * float(self.config.speed) * boost

        segs = np.arange(self._segs, dtype=np.float64)[None, None, :] / max(
            1, self._segs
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

        wave = 0.5 + 0.5 * np.cos(
            (coord * float(self.config.wave_count) - self._phase + tubes)
            * 2.0
            * np.pi
        )
        shaped = wave ** float(self.config.pulse_width)
        floor = float(self.config.base_floor)
        amp = floor + (1.0 - floor) * min(
            1.0, max(self._low, self._mid) + 0.15
        )
        grid = np.broadcast_to(shaped * amp, self._grid.shape).copy()
        self._render_grid(grid)
