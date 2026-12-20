import math
import random
import time
from typing import ClassVar, Literal, override

import numpy as np
from pydantic import Field

from ledfx.color import parse_color
from ledfx.configuration.fields import CoercedFloat, CoercedInt, Color
from ledfx.configuration.plugin import TypedConfig
from ledfx.effects import Effect
from ledfx.effects.tube_base import TubeEffectBase


class TubeTwinkleEffect(Effect):
    """Calm non-reactive tube ambient: steady/breathing base, static or drifting ornament rings, and smooth fairy-light twinkles."""

    NAME = "Tube Twinkle"
    CATEGORY = "Tube"
    HIDDEN_KEYS = ("mirror",)
    RESTART_ON_COLOR_CHANGE: ClassVar[bool] = False

    class Config(Effect.Config):
        # Base Layer
        base_color: Color = Field(
            "#063b18",
            description="Steady resting base color across all tubes",
        )
        base_brightness: CoercedFloat = Field(
            0.48,
            description="Resting base brightness",
            ge=0.0,
            le=1.0,
        )
        breathe_depth: CoercedFloat = Field(
            0.12,
            description="Gentle ambient breathing depth (0 = completely static)",
            ge=0.0,
            le=0.5,
        )
        breathe_speed: CoercedFloat = Field(
            0.18,
            description="Ambient breathing speed",
            ge=0.05,
            le=2.0,
        )

        # Ornament Rings Layer
        ring_enabled: bool = Field(
            True,
            description="Enable static or gently drifting ornament rings",
        )
        ring_color: Color = Field(
            "#d41c1c",
            description="Primary ornament ring color",
        )
        ring_alt_enabled: bool = Field(
            False,
            description="Alternate ornament rings with secondary ring color",
        )
        ring_alt_color: Color = Field(
            "#f59e0b",
            description="Secondary alternating ornament ring color",
        )
        ring_brightness: CoercedFloat = Field(
            0.9,
            description="Ornament ring brightness",
            ge=0.0,
            le=1.0,
        )
        ring_count: CoercedInt = Field(
            2,
            description="Number of ornament rings per tube",
            ge=1,
            le=4,
        )
        ring_width: CoercedFloat = Field(
            1.1,
            description="Softness / width of each ornament ring",
            ge=0.4,
            le=3.0,
        )
        ring_placement: Literal[
            "random", "even", "staggered", "ends", "center"
        ] = Field(
            "random",
            description="How ornament rings are arranged along the tubes",
        )
        ring_drift: CoercedFloat = Field(
            0.0,
            description="Ring drift speed along tubes (0 = completely static)",
            ge=0.0,
            le=1.5,
        )

        # Fairy-Light Twinkles Layer
        twinkle_enabled: bool = Field(
            True,
            description="Enable autonomous smooth fairy-light twinkles",
        )
        twinkle_color: Color = Field(
            "#ffd666",
            description="Primary fairy-light twinkle color",
        )
        twinkle_alt_color: Color = Field(
            "#fff4cc",
            description="Secondary soft twinkle highlight color",
        )
        twinkle_brightness: CoercedFloat = Field(
            0.95,
            description="Peak brightness of fairy-light twinkles",
            ge=0.0,
            le=1.0,
        )
        twinkle_density: CoercedFloat = Field(
            0.45,
            description="How many fairy lights twinkle simultaneously",
            ge=0.05,
            le=1.0,
        )
        twinkle_speed: CoercedFloat = Field(
            0.45,
            description="Fade-in / fade-out pace of fairy-light twinkles",
            ge=0.1,
            le=3.0,
        )
        twinkle_style: Literal["pixel", "ring", "bar", "mixed"] = Field(
            "pixel",
            description="Shape of each fairy-light twinkle",
        )

    config = TypedConfig(Config)

    def on_activate(self, pixel_count: int) -> None:
        self._n_tubes, self._sides, self._segs = TubeEffectBase._compute_grid(
            pixel_count
        )
        self._last_time = time.monotonic()
        self._breathe_phase = 0.0
        self._ring_phase = 0.0
        # Active twinkles: (tube, side, seg, style, start_t, duration, use_alt, peak)
        self._twinkles: list[
            tuple[int, int, int, str, float, float, bool, float]
        ] = []
        self._spawn_accum = 0.0
        self._random_ring_order: list[list[int]] = [
            random.sample(range(self._segs), self._segs)
            for _ in range(self._n_tubes)
        ]

    @override
    def config_updated(self, config: object) -> None:
        self.mirror = False
        self._base_rgb = np.array(
            parse_color(self.config.base_color), dtype=np.float64
        )
        self._ring_rgb = np.array(
            parse_color(self.config.ring_color), dtype=np.float64
        )
        self._ring_alt_rgb = np.array(
            parse_color(self.config.ring_alt_color), dtype=np.float64
        )
        self._twinkle_rgb = np.array(
            parse_color(self.config.twinkle_color), dtype=np.float64
        )
        self._twinkle_alt_rgb = np.array(
            parse_color(self.config.twinkle_alt_color), dtype=np.float64
        )

    def _ring_positions(self, tube_idx: int) -> list[float]:
        segs = self._segs
        count = int(self.config.ring_count)
        placement = self.config.ring_placement

        if segs <= 1:
            return [0.0] * count

        if placement == "random":
            order = self._random_ring_order[tube_idx % len(self._random_ring_order)]
            return [float(s) for s in order[: min(count, len(order))]]

        if placement == "center":
            mid = (segs - 1) * 0.5
            if count == 1:
                return [mid]
            span = max(0.0, min(float(segs - 2), (count - 1) * 1.8))
            return [
                mid - span * 0.5 + span * (i / (count - 1))
                for i in range(count)
            ]

        if placement == "ends":
            if count == 1:
                return [0.5]
            if count == 2:
                return [0.5, max(0.5, float(segs - 1) - 0.5)]
            step = max(0.0, (segs - 2.0) / max(1, count - 1))
            return [0.5 + i * step for i in range(count)]

        # "even" or "staggered"
        step = float(segs) / float(count)
        offset = 0.0
        if placement == "staggered":
            offset = (0.28 * step) if (tube_idx % 2 == 1) else (-0.18 * step)
        return [((i + 0.5) * step + offset) % float(segs) for i in range(count)]

    def _spawn_twinkle(self, now: float) -> None:
        t = random.randrange(self._n_tubes)
        s = random.randrange(self._sides)
        seg = random.randrange(self._segs)
        style = self.config.twinkle_style
        if style == "mixed":
            style = "ring" if random.random() < 0.25 else "pixel"
        base_dur = random.uniform(1.4, 3.4) / max(0.1, self.config.twinkle_speed)
        use_alt = random.random() < 0.35
        peak = random.uniform(0.65, 1.0)
        self._twinkles.append((t, s, seg, style, now, base_dur, use_alt, peak))

    @override
    def render(self) -> None:
        now = time.monotonic()
        dt = min(0.1, max(0.001, now - self._last_time))
        self._last_time = now

        n_tubes = self._n_tubes
        sides = self._sides
        segs = self._segs

        self._breathe_phase = (
            self._breathe_phase + dt * self.config.breathe_speed * 2.0 * math.pi
        ) % (2.0 * math.pi)
        if self.config.ring_drift > 0.0:
            self._ring_phase = (
                self._ring_phase + dt * self.config.ring_drift * 0.65
            ) % float(segs)

        frame = np.zeros((n_tubes, sides, segs, 3), dtype=np.float64)

        # 1. Steady / gently breathing base layer
        base_bri = self.config.base_brightness
        if base_bri > 0.0:
            depth = self.config.breathe_depth
            for t in range(n_tubes):
                wave = 0.5 + 0.5 * math.sin(self._breathe_phase + t * 0.55)
                scale = base_bri * (1.0 - depth * (1.0 - wave))
                frame[t] = self._base_rgb * scale

        # 2. Static or drifting ornament rings (alpha-blended so red stays crisp on green)
        if self.config.ring_enabled and self.config.ring_brightness > 0.0:
            seg_idx = np.arange(segs, dtype=np.float64)
            ring_w = float(self.config.ring_width)
            crisp_single = ring_w <= 0.55
            sigma = max(0.28, ring_w * 0.45)
            ring_bri = self.config.ring_brightness
            alt_on = self.config.ring_alt_enabled
            drift = self._ring_phase if self.config.ring_drift > 0.0 else 0.0

            for t in range(n_tubes):
                positions = self._ring_positions(t)
                for r_i, pos in enumerate(positions):
                    center = (pos + drift) % float(segs)
                    raw_d = np.abs(seg_idx - center)
                    if self.config.ring_drift > 0.0:
                        dist = np.minimum(raw_d, float(segs) - raw_d)
                    else:
                        dist = raw_d
                    if crisp_single:
                        profile = np.clip(1.0 - dist, 0.0, 1.0)
                    else:
                        profile = np.exp(-0.5 * (dist / sigma) ** 2)
                    alpha = np.clip(profile * ring_bri, 0.0, 1.0)
                    color = (
                        self._ring_alt_rgb
                        if (alt_on and (r_i + t) % 2 == 1)
                        else self._ring_rgb
                    )
                    # Alpha-blend over base so red on green never muddies to yellow
                    a3 = alpha[None, :, None]
                    frame[t] = frame[t] * (1.0 - a3) + color[None, None, :] * a3

        # 3. Autonomous smooth sine-bell fairy-light twinkles
        if self.config.twinkle_enabled and self.config.twinkle_brightness > 0.0:
            target_count = max(
                1.0, self.config.twinkle_density * n_tubes * 3.6
            )
            avg_dur = 2.4 / max(0.1, self.config.twinkle_speed)
            spawn_rate = target_count / max(0.3, avg_dur)
            self._spawn_accum += dt * spawn_rate
            max_active = int(target_count * 1.6) + 2
            while self._spawn_accum >= 1.0:
                self._spawn_accum -= 1.0
                if len(self._twinkles) < max_active:
                    self._spawn_twinkle(now)

            tw_bri = self.config.twinkle_brightness
            alive: list[tuple[int, int, int, str, float, float, bool, float]] = []
            for item in self._twinkles:
                t, s, seg, style, start_t, dur, use_alt, peak = item
                age = now - start_t
                if age < 0.0 or age >= dur:
                    continue
                alive.append(item)
                progress = age / dur
                env = math.sin(math.pi * progress) ** 1.4
                alpha = min(1.0, env * tw_bri * peak)
                if alpha <= 0.004:
                    continue
                color = self._twinkle_alt_rgb if use_alt else self._twinkle_rgb
                if style == "ring":
                    frame[t, :, seg] = (
                        frame[t, :, seg] * (1.0 - alpha) + color * alpha
                    )
                elif style == "bar":
                    frame[t, s, :] = (
                        frame[t, s, :] * (1.0 - alpha) + color * alpha
                    )
                else:
                    frame[t, s, seg] = (
                        frame[t, s, seg] * (1.0 - alpha) + color * alpha
                    )
            self._twinkles = alive

        flat = frame.reshape(-1, 3)
        if len(flat) == self.pixel_count:
            self.pixels = np.clip(flat, 0.0, 255.0)
        else:
            out = np.zeros((self.pixel_count, 3), dtype=np.float64)
            n = min(len(flat), self.pixel_count)
            out[:n] = np.clip(flat[:n], 0.0, 255.0)
            self.pixels = out
