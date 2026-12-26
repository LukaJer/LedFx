from typing import ClassVar, override

import numpy as np
from pydantic import Field

from ledfx.color import parse_color
from ledfx.configuration.fields import CoercedFloat, Color
from ledfx.configuration.plugin import TypedConfig
from ledfx.effects.tube_base import TubeEffectBase, blend_overlay_rgb, decay_factor


class TubePistonEffect(TubeEffectBase):
    """4-on-the-floor bass piston down the 9 rings with hi-hat sparkle."""

    NAME = "Tube Piston"
    HIDDEN_KEYS: ClassVar[list[str]] = ["speed"]

    class Config(TubeEffectBase.Config):
        sparkle_color: Color = Field(
            "#ffffff", description="Hi-hat sparkle color on upper frequencies"
        )
        sparkle_amount: CoercedFloat = Field(
            0.75,
            description="Brightness / intensity of hi-hat sparkles (0 = off)",
            ge=0.0,
            le=1.5,
        )
        sparkle_sensitivity: CoercedFloat = Field(
            1.0,
            description="High-frequency sensitivity for triggering sparkles",
            ge=0.1,
            le=2.5,
        )
        sparkle_decay: CoercedFloat = Field(
            0.78,
            description="How long hi-hat sparkles linger before fading",
            ge=0.1,
            le=0.96,
        )
        mirror: bool = Field(
            False, description="Fire piston from center outward"
        )

    config = TypedConfig(Config)

    @override
    def on_activate(self, pixel_count: int) -> None:
        super().on_activate(pixel_count)
        self._piston = 0.0
        self._spark = np.zeros(
            (self._n_tubes, self._sides, self._segs), dtype=np.float64
        )
        self._spark_color = parse_color(self.config.sparkle_color)

    @override
    def config_updated(self, config: object) -> None:
        super().config_updated(config)
        self._spark_color = parse_color(self.config.sparkle_color)

    @override
    def render(self) -> None:
        dt = self._dt()
        if self._onset:
            self._onset = False
            self._piston = 1.0

        self._piston = max(
            self._low, self._piston * decay_factor(float(self.config.decay), dt)
        )
        spark_amt = float(self.config.sparkle_amount) * float(
            getattr(self, "_gate_spark_scale", 1.0)
        )
        self._spark *= decay_factor(float(self.config.sparkle_decay), dt)
        if spark_amt > 0.005:
            s_sens = float(self.config.sparkle_sensitivity)
            if self._high > (0.35 / max(0.25, s_sens)):
                lvl = min(1.0, self._high * 1.4 * s_sens)
                hits = 2 if lvl > 0.85 else 1
                for _ in range(hits):
                    t_idx = np.random.randint(0, self._n_tubes)
                    s_idx = np.random.randint(0, self._sides)
                    k_idx = np.random.randint(0, self._segs)
                    self._spark[t_idx, s_idx, k_idx] = max(
                        self._spark[t_idx, s_idx, k_idx], lvl
                    )

        segs = np.arange(self._segs, dtype=np.float64)
        if self.config.mirror:
            dist = np.abs(segs - (self._segs - 1) / 2.0) / max(
                1.0, (self._segs - 1) / 2.0
            )
        else:
            dist = segs / max(1.0, self._segs - 1)

        level = np.clip(self._piston * (0.6 + float(self.config.reactivity)), 0.0, 1.0)
        bar = np.clip((level - dist) * 4.0 + 0.25, 0.0, 1.0)
        grid = np.broadcast_to(bar[None, None, :], self._grid.shape).copy()
        self._render_grid(grid)

        if spark_amt > 0.005:
            spark_alpha = np.clip(self._spark.reshape(-1, 1) * spark_amt, 0.0, 1.0)
            if spark_alpha.shape[0] == self.pixel_count:
                self.pixels = blend_overlay_rgb(
                    self.pixels,
                    self._spark_color,
                    spark_alpha,
                    mode="overwrite",
                )
