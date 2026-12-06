import logging
import math
import random
from typing import ClassVar, Literal

import numpy as np
from PIL import Image, ImageDraw
from pydantic import Field

from ledfx.configuration.fields import CoercedFloat, CoercedInt, Gradient
from ledfx.configuration.plugin import TypedConfig
from ledfx.effects.gradient import GradientEffect
from ledfx.effects.twod import Twod

_LOGGER = logging.getLogger(__name__)


class Line:
    """Single falling/rising digital rain drop with sub-pixel NumPy rendering."""

    def __init__(
        self,
        nx: float,
        color: np.ndarray,
        head_color: np.ndarray,
        offset: float,
        speed: float,
        direction: int,
    ) -> None:
        self.nx = nx
        self.ny = 0.0 if direction >= 0 else 1.0
        self.color = color
        self.head_color = head_color
        self.speed = speed
        self.tail = 0.5
        self.offset = offset
        self.impulse_index = int(offset * 3) % 3
        self.direction = direction

    def update(
        self,
        run_seconds: float,
        passed: float,
        tail: float,
        impulse: list[float],
        burst_boost: float,
    ) -> bool:
        band_lvl = float(np.clip(impulse[self.impulse_index], 0.0, 2.5))
        movement = (
            passed
            / max(0.2, run_seconds)
            * (0.45 + 0.95 * band_lvl + 0.75 * burst_boost)
        )
        self.tail = tail
        self.ny += self.direction * movement * self.speed
        if self.direction >= 0:
            return self.ny <= (1.0 + self.tail + 0.25)
        return self.ny >= -(self.tail + 0.25)


class DigitalRain2d(Twod, GradientEffect):
    NAME = "Digital Rain"
    CATEGORY = "Matrix"
    RESTART_ON_COLOR_CHANGE: ClassVar[bool] = False
    HIDDEN_KEYS = Twod.HIDDEN_KEYS + ["gradient_roll"]
    ADVANCED_KEYS = Twod.ADVANCED_KEYS + ["tail_segments", "impulse_decay"]

    class Config(Twod.Config, GradientEffect.Config):
        gradient: Gradient = Field(
            "linear-gradient(90deg, rgb(0, 199, 140) 0%, rgb(0, 255, 50) 100%)",
            description="Color gradient to display",
        )
        count: CoercedFloat = Field(
            1.9,
            description="Number of code lines in the matrix as a multiplier of matrix pixel width",
            ge=0.01,
            le=4.0,
        )
        add_speed: CoercedFloat = Field(
            30.0, description="Number of code lines to add per second", ge=0.1, le=30.0
        )
        element_size: CoercedInt = Field(
            1,
            description="Pixel size of each raindrop head & column width (ideal for small matrices)",
            ge=1,
            le=6,
        )
        width: CoercedInt = Field(
            1, description="Extra width of code lines as % of matrix", ge=1, le=30
        )
        run_seconds: CoercedFloat = Field(
            2.0,
            description="Minimum number of seconds for a code line to run across the matrix",
            ge=1,
            le=10.0,
        )
        tail: CoercedInt = Field(
            67, description="Code line tail length as a % of the matrix", ge=1, le=100
        )
        tail_segments: CoercedInt = Field(
            10,
            description="Tail step quantization (lower = stepped segments, higher = smooth fade)",
            ge=2,
            le=30,
        )
        direction: Literal["down", "up", "alternate"] = Field(
            "down",
            description="Travel direction of raindrops",
        )
        white_head: bool = Field(
            False,
            description="Use pure white heads instead of gradient-tinted heads",
        )
        impulse_decay: CoercedFloat = Field(
            0.01,
            description="Decay filter applied to the impulse for development",
            ge=0.01,
            le=0.3,
        )
        multiplier: CoercedFloat = Field(
            10, description="audio injection multiplier, 0 is none", ge=0.0, le=10
        )

    config = TypedConfig(Config)

    def __init__(self, ledfx, config):
        super().__init__(ledfx, config)
        self.bar = 0
        self.lines: list[Line] = []
        self.beat_osc = 0.0
        self.impulse = [0.0, 0.0, 0.0]
        self._onset_flash = 0.0
        self._onset_burst = False
        self._alt_toggle = False

    def config_updated(self, config):
        super().config_updated(config)
        self.add_speed = self.config.add_speed
        self.last_added = 0.0
        self.width = self.config.width
        self.run_seconds = self.config.run_seconds
        self.tail = self.config.tail / 100.0
        self.multiplier = self.config.multiplier

        self.lows_impulse_filter = self.create_filter(
            alpha_decay=self.config.impulse_decay, alpha_rise=0.99
        )
        self.mids_impulse_filter = self.create_filter(
            alpha_decay=self.config.impulse_decay, alpha_rise=0.99
        )
        self.high_impulse_filter = self.create_filter(
            alpha_decay=self.config.impulse_decay, alpha_rise=0.99
        )

        self.lows_impulse = 0.0
        self.mids_impulse = 0.0
        self.high_impulse = 0.0
        self._onset_flash = 0.0
        self._onset_burst = False

    def do_once(self):
        super().do_once()
        self.count = max(1, int(self.config.count * self.r_width))
        elem = max(1, int(self.config.element_size))
        pct_w = max(1, round(self.r_width * (self.config.width / 100.0)))
        self.line_width = min(max(1, self.r_width), max(elem, pct_w))
        self.head_len = min(max(1, self.r_height), elem)

    def audio_data_updated(self, data):
        self.beat_osc = data.beat_oscillator()

        low_val = float(np.max(data.lows_power(filtered=False)))
        mid_val = float(np.max(data.mids_power(filtered=False)))
        high_val = float(np.max(data.high_power(filtered=False)))
        mult = float(self.multiplier)

        self.lows_impulse = float(self.lows_impulse_filter.update(low_val * mult))
        self.mids_impulse = float(self.mids_impulse_filter.update(mid_val * mult))
        self.high_impulse = float(self.high_impulse_filter.update(high_val * mult))
        self.impulse = [
            self.lows_impulse,
            self.mids_impulse,
            self.high_impulse,
        ]
        if mult > 0.0:
            onset = bool(data.onset())
            beat_fn = getattr(data, "volume_beat_now", None)
            vol_beat = bool(beat_fn()) if callable(beat_fn) else False
            if onset or vol_beat:
                self._onset_flash = 1.0
                self._onset_burst = True

    def add_line(self) -> None:
        if len(self.lines) >= self.count:
            return
        line_random = random.random()
        color = np.asarray(self.get_gradient_color(line_random), dtype=np.float64)
        if self.config.white_head:
            head_color = np.array([255.0, 255.0, 255.0], dtype=np.float64)
        else:
            # Tint head toward the bright end of the gradient instead of pure white
            tip = np.asarray(
                self.get_gradient_color(min(1.0, 0.72 + 0.28 * line_random)),
                dtype=np.float64,
            )
            head_color = np.clip(tip * 1.28, 0.0, 255.0)

        dir_mode = str(self.config.direction)
        if dir_mode == "up":
            direction = -1
        elif dir_mode == "alternate":
            self._alt_toggle = not self._alt_toggle
            direction = 1 if self._alt_toggle else -1
        else:
            direction = 1

        self.lines.append(
            Line(
                random.random(),
                color,
                head_color,
                line_random,
                0.25 + line_random * 0.75,
                direction,
            )
        )

    def draw(self):
        if self.test:
            self.draw_test(self.m_draw)

        self._onset_flash *= 0.84 ** (max(0.001, self.passed) * 24.0)
        if self._onset_flash < 1e-3:
            self._onset_flash = 0.0

        reactive = float(self.multiplier) > 0.0
        energy = min(1.5, max(self.impulse) * 0.45) if reactive else 1.0
        eff_add_speed = (
            max(0.5, self.add_speed * (0.25 + 0.95 * energy))
            if reactive
            else self.add_speed
        )

        self.last_added += self.passed
        while self.last_added >= 1.0 / eff_add_speed:
            self.last_added -= 1.0 / eff_add_speed
            self.add_line()

        if self._onset_burst:
            self._onset_burst = False
            for _ in range(max(1, int(self.r_width * 0.25))):
                self.add_line()

        self.lines = [
            line
            for line in self.lines
            if line.update(
                self.run_seconds,
                self.passed,
                self.tail,
                self.impulse,
                self._onset_flash if reactive else 0.0,
            )
        ]

        w = max(1, int(self.r_width))
        h = max(1, int(self.r_height))
        buf = np.zeros((h, w, 3), dtype=np.float64)
        y_coords = np.arange(h, dtype=np.float64)
        tail_px = max(0.5, self.tail * h)
        n_segs = max(2, int(self.config.tail_segments))
        lw = max(1, int(self.line_width))
        hl = max(1, int(self.head_len))

        for line in self.lines:
            if reactive:
                band_val = min(
                    1.2, max(0.0, float(self.impulse[line.impulse_index]) * 0.35)
                )
                gain = min(1.3, 0.22 + 0.72 * band_val + 0.4 * self._onset_flash)
            else:
                gain = 1.0

            x0 = int(line.nx * max(0, w - lw))
            x1 = min(w, x0 + lw)
            head_y = line.ny * max(1, h - 1)

            # Signed distance behind the head along travel direction
            behind = (
                (head_y - y_coords)
                if line.direction >= 0
                else (y_coords - head_y)
            )

            # Head block (hl pixels long)
            head_w = np.clip(1.0 - np.maximum(0.0, behind - (hl - 1)) * 0.8, 0.0, 1.0)
            head_w = np.where(behind >= -0.45, head_w, 0.0)
            # Soften leading edge
            lead = np.where(behind < 0.0, np.clip(1.0 + behind * 2.0, 0.0, 1.0), 1.0)
            head_w *= lead

            # Tail behind the head block, quantized to tail_segments for crisp digital steps
            tail_dist = behind - (hl - 0.5)
            in_tail = (tail_dist > 0.0) & (tail_dist <= tail_px)
            frac = np.clip(tail_dist / tail_px, 0.0, 1.0)
            if n_segs < 24:
                frac = np.floor(frac * n_segs) / float(n_segs)
            tail_w = np.where(in_tail, np.maximum(0.0, 1.0 - frac), 0.0)

            beat_roll = self.beat_osc + line.offset
            beat_roll = beat_roll - math.floor(beat_roll)
            head_mul = (0.55 + 0.45 * beat_roll) * gain

            if np.any(tail_w > 0.0):
                t_rgb = (
                    tail_w[:, None, None]
                    * (line.color[None, None, :] * gain)
                )
                buf[:, x0:x1, :] = np.maximum(buf[:, x0:x1, :], t_rgb)

            if np.any(head_w > 0.0):
                h_rgb = (
                    head_w[:, None, None]
                    * (line.head_color[None, None, :] * head_mul)
                )
                buf[:, x0:x1, :] = np.maximum(buf[:, x0:x1, :], h_rgb)

        self.matrix = Image.fromarray(np.clip(buf, 0.0, 255.0).astype(np.uint8), "RGB")
        self.m_draw = ImageDraw.Draw(self.matrix)
