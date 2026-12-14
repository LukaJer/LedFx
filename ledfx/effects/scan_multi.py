from enum import IntEnum
from typing import Annotated, ClassVar

import numpy as np
from pydantic import Field

from ledfx.color import parse_color
from ledfx.configuration.fields import CoercedFloat, CoercedInt, Color, OneOf
from ledfx.configuration.plugin import TypedConfig
from ledfx.effects.audio import AudioReactiveEffect
from ledfx.effects.gradient import GradientEffect
from ledfx.effects.math import ExpFilter
from ledfx.utils import Graph

# this is kept as an example of how to use the graph util
# set to True to test, hit flip to trigger graph spawning in browser
# any config change will add a text annotation to the graph
graph_dump = False


class Power(IntEnum):
    LOWS = 0
    MIDS = 1
    HIGH_MIDS = 2
    HIGH = 3


class Scan:
    def __init__(self, power_func: str):
        self.scan_pos: float = 0.0
        self.returning: bool = False
        self.bar: float = 0.0
        self.power_func: str = power_func
        self.power: float = 0.0
        self.enabled: bool = True
        self.intensity: float = 1.0
        self.color_scan_cache: np.ndarray = np.zeros(3, dtype=float)
        self.base_color: np.ndarray = np.zeros(3, dtype=float)
        self.color_scan: np.ndarray = np.zeros(3, dtype=float)
        self._p_filter: ExpFilter | None = None
        if graph_dump:
            self.graph = Graph(
                f"Scan Filter {power_func}", ["p_in", "p_out"], y_title="Power"
            )

    def set_color_scan_cache(self, color: str) -> None:
        self.color_scan_cache = np.array(parse_color(color), dtype=float)
        self.base_color = self.color_scan_cache
        self.color_scan = self.color_scan_cache


SCAN_MULTI_SOURCES: dict[str, str] = {
    "Power": "power",
    "Melbank": "melbank",
}

SCAN_DIRECTIONS: list[str] = ["forward", "reverse", "alternate"]
SCAN_EYE_SHAPES: list[str] = ["solid", "soft", "comet"]
SCAN_BLEND_MODES: list[str] = ["additive", "alpha", "max"]


class ScanMultiAudioEffect(AudioReactiveEffect, GradientEffect):
    NAME = "Scan Multi"
    CATEGORY = "Classic"
    USES_MELBANK_RANGE = True
    HIDDEN_KEYS: ClassVar[list[str]] = ["gradient_roll"]
    ADVANCED_KEYS = AudioReactiveEffect.ADVANCED_KEYS + [
        "input_source",
        "attack",
        "decay",
        "filter",
    ]

    _sources: ClassVar[dict[str, str]] = SCAN_MULTI_SOURCES

    class Config(GradientEffect.Config):
        blur: CoercedFloat = Field(
            3.0, description="Amount to blur the effect", ge=0.0, le=10
        )
        mirror: bool = Field(False, description="Mirror the effect")
        bounce: bool = Field(True, description="Bounce the scan at strip edges")
        direction: Annotated[str, OneOf(SCAN_DIRECTIONS)] = Field(
            "forward", description="Travel direction across bands"
        )
        beat_reverse: bool = Field(
            False, description="Reverse scan direction on detected beats"
        )
        stagger_start: bool = Field(
            True, description="Spread starting positions evenly across the strip"
        )
        scan_width: CoercedInt = Field(
            30, description="Width of scan eye in %", ge=1, le=100
        )
        width_reactive: bool = Field(
            False, description="Scale eye width dynamically with band audio power"
        )
        eye_shape: Annotated[str, OneOf(SCAN_EYE_SHAPES)] = Field(
            "solid", description="Luminance profile of each scanning eye"
        )
        trail_decay: CoercedFloat = Field(
            0.0,
            description="Motion trail persistence behind scanning eyes",
            ge=0.0,
            le=0.97,
        )
        blend_mode: Annotated[str, OneOf(SCAN_BLEND_MODES)] = Field(
            "additive", description="How overlapping scanner eyes blend"
        )
        speed: CoercedInt = Field(
            50, description="Scan base % per second", ge=0, le=100
        )
        min_speed: CoercedFloat = Field(
            0.0,
            description="Minimum cruise speed floor during quiet parts",
            ge=0.0,
            le=1.0,
        )
        multiplier: CoercedFloat = Field(
            3.0, description="Speed impact multiplier", ge=0.0, le=5.0
        )
        enable_low: bool = Field(True, description="Enable bass / low-frequency scan")
        color_low: Color = Field("#FF0000", description="Color of low power scan")
        enable_mid: bool = Field(True, description="Enable mid-frequency scan")
        color_mid: Color = Field("#00FF00", description="Color of mid power scan")
        enable_high_mid: bool = Field(
            False, description="Enable dedicated high-mid scan (4-band mode)"
        )
        color_high_mid: Color = Field(
            "#FFAA00", description="Color of high-mid power scan"
        )
        enable_high: bool = Field(True, description="Enable high-frequency scan")
        color_high: Color = Field("#0000FF", description="Color of high power scan")
        color_intensity: bool = Field(
            True, description="Adjust color intensity based on audio power"
        )
        min_brightness: CoercedFloat = Field(
            0.0,
            description="Minimum eye brightness floor when Audio Brightness is on",
            ge=0.0,
            le=1.0,
        )
        use_grad: bool = Field(False, description="Use colors from gradient selector")
        input_source: Annotated[str, OneOf(list(SCAN_MULTI_SOURCES.keys()))] = Field(
            "Power", description="Audio processing source for frequency bands"
        )
        attack: CoercedFloat = Field(
            0.9,
            description="Filter damping on attack, lower number is more",
            ge=0.01,
            le=0.99999,
        )
        decay: CoercedFloat = Field(
            0.7,
            description="Filter damping on decay, lower number is more",
            ge=0.01,
            le=0.99999,
        )
        filter: bool = Field(
            False, description="Enable damping filters on attack and decay"
        )

    config = TypedConfig(Config)

    def __init__(self, ledfx, config):
        self.scans: list[Scan] = [
            Scan("lows_power"),
            Scan("mids_power"),
            Scan("high_mids_power"),
            Scan("high_power"),
        ]
        self.flip_was: bool = False
        self._direction_was: str = "forward"
        self._trail_buffer: np.ndarray | None = None
        self._trail_alpha: np.ndarray | None = None
        self._trail_carve: np.ndarray | None = None
        self._beat_flip_pending: bool = False
        super().__init__(ledfx, config)
        self.flip_was = self.config.flip
        self._direction_was = self.config.direction

    def _apply_direction_and_stagger(self, reset_positions: bool) -> None:
        direction = self.config.direction
        enabled_indices = [i for i, s in enumerate(self.scans) if s.enabled]
        n_enabled = max(1, len(enabled_indices))
        for pos_idx, scan_idx in enumerate(enabled_indices):
            scan = self.scans[scan_idx]
            if direction == "reverse":
                scan.returning = True
            elif direction == "alternate":
                scan.returning = (pos_idx % 2) == 1
            else:
                scan.returning = False
            if reset_positions:
                if self.config.stagger_start and n_enabled > 1:
                    scan.scan_pos = (pos_idx / n_enabled) * max(1, self.pixel_count)
                else:
                    scan.scan_pos = 0.0

    def on_activate(self, pixel_count):
        self.last_time = self.now
        self._trail_buffer = np.zeros((pixel_count, 3), dtype=float)
        self._trail_alpha = np.zeros(pixel_count, dtype=float)
        self._trail_carve = np.zeros(pixel_count, dtype=float)
        self._beat_flip_pending = False
        self._apply_direction_and_stagger(reset_positions=True)

    def config_updated(self, config):
        self.background_color = np.array(
            parse_color(self.config.background_color), dtype=float
        )
        self.scans[Power.LOWS].enabled = self.config.enable_low
        self.scans[Power.MIDS].enabled = self.config.enable_mid
        self.scans[Power.HIGH_MIDS].enabled = self.config.enable_high_mid
        self.scans[Power.HIGH].enabled = self.config.enable_high

        self.scans[Power.LOWS].set_color_scan_cache(self.config.color_low)
        self.scans[Power.MIDS].set_color_scan_cache(self.config.color_mid)
        self.scans[Power.HIGH_MIDS].set_color_scan_cache(self.config.color_high_mid)
        self.scans[Power.HIGH].set_color_scan_cache(self.config.color_high)

        for scan in self.scans:
            scan._p_filter = self.create_filter(
                alpha_decay=self.config.decay,
                alpha_rise=self.config.attack,
            )

        if self.config.direction != self._direction_was:
            self._direction_was = self.config.direction
            if hasattr(self, "pixels"):
                self._apply_direction_and_stagger(reset_positions=False)

        if graph_dump:
            for scan in self.scans:
                if self.config.flip != self.flip_was:
                    scan.graph.dump_graph("Flip")
                scan.graph.append_tag("Config changed", scan.power, color="red")
            self.flip_was = self.config.flip

    def audio_data_updated(self, data):
        if self.config.beat_reverse and data.volume_beat_now():
            self._beat_flip_pending = True

        four_band = self.config.enable_high_mid
        if self.config.input_source == "Melbank":
            if four_band:
                mel = self.melbank(filtered=False)
                quarters = np.array_split(mel, 4)
                for idx in range(4):
                    self.scans[idx].power = (
                        2.0 * float(np.mean(quarters[idx]))
                        if len(quarters[idx]) > 0
                        else 0.0
                    )
            else:
                low_p, mid_p, high_p = (
                    2.0 * float(np.mean(i))
                    for i in self.melbank_thirds(filtered=False)
                )
                self.scans[Power.LOWS].power = low_p
                self.scans[Power.MIDS].power = mid_p
                self.scans[Power.HIGH_MIDS].power = 0.0
                self.scans[Power.HIGH].power = high_p
        else:
            self.scans[Power.LOWS].power = data.lows_power() * 2.0
            if four_band:
                self.scans[Power.MIDS].power = data.low_mids_power() * 2.0
                self.scans[Power.HIGH_MIDS].power = data.high_mids_power() * 2.0
            else:
                self.scans[Power.MIDS].power = data.mids_power() * 2.0
                self.scans[Power.HIGH_MIDS].power = 0.0
            self.scans[Power.HIGH].power = data.high_power() * 2.0

        min_bri = self.config.min_brightness
        px_count = max(1, self.pixel_count)
        for scan in self.scans:
            if not scan.enabled:
                scan.bar = 0.0
                continue
            if graph_dump:
                scan.graph.append_by_key("p_in", scan.power)
            if self.config.filter and scan._p_filter is not None:
                scan.power = scan._p_filter.update(scan.power)
            if graph_dump:
                scan.graph.append_by_key("p_out", scan.power)

            scan.bar = scan.power * self.config.multiplier

            if self.config.use_grad:
                gradient_pos = (scan.scan_pos / px_count) % 1.0
                scan.base_color = self.get_gradient_color(gradient_pos)
            else:
                scan.base_color = scan.color_scan_cache

            if self.config.color_intensity:
                scan.intensity = min(1.0, max(min_bri, scan.power))
            else:
                scan.intensity = 1.0
            scan.color_scan = scan.base_color * scan.intensity

    @staticmethod
    def _eye_profile(width: int, shape: str, returning: bool) -> np.ndarray:
        if width <= 1 or shape == "solid":
            return np.ones(max(1, width), dtype=float)
        if shape == "soft":
            x = (np.arange(width, dtype=float) + 0.5) / width
            return 0.5 - 0.5 * np.cos(2.0 * np.pi * x)
        # comet: bright leading head, tapering tail behind travel direction
        ramp = np.linspace(0.08, 1.0, width, dtype=float) ** 1.6
        return ramp[::-1] if returning else ramp

    def render(self):
        if (
            self._trail_buffer is None
            or self._trail_alpha is None
            or self._trail_carve is None
            or self._trail_buffer.shape[0] != self.pixel_count
        ):
            self._trail_buffer = np.zeros((self.pixel_count, 3), dtype=float)
            self._trail_alpha = np.zeros(self.pixel_count, dtype=float)
            self._trail_carve = np.zeros(self.pixel_count, dtype=float)

        if self._beat_flip_pending:
            self._beat_flip_pending = False
            for scan in self.scans:
                scan.returning = not scan.returning

        dt = max(0.0, float(self.passed))
        if self.config.trail_decay > 0.001:
            decay_factor = self.config.trail_decay ** (max(0.001, dt) * 60.0)
            self._trail_buffer *= decay_factor
            self._trail_alpha *= decay_factor
            self._trail_carve *= decay_factor
        else:
            self._trail_buffer.fill(0.0)
            self._trail_alpha.fill(0.0)
            self._trail_carve.fill(0.0)

        step_per_sec = self.pixel_count / 100.0 * self.config.speed
        base_step = dt * step_per_sec
        base_width_px = max(1.0, self.pixel_count / 100.0 * self.config.scan_width)
        blend_mode = self.config.blend_mode
        eye_shape = self.config.eye_shape
        min_speed = self.config.min_speed

        for scan in self.scans:
            if not scan.enabled:
                continue

            if self.config.width_reactive:
                scan_width_pixels = max(
                    1, round(base_width_px * (0.25 + 0.95 * min(1.0, scan.power)))
                )
            else:
                scan_width_pixels = max(1, int(base_width_px))
            scan_width_pixels = min(scan_width_pixels, self.pixel_count)

            scan_step = base_step * (min_speed + scan.bar)
            if scan.returning:
                scan.scan_pos -= scan_step
            else:
                scan.scan_pos += scan_step

            if self.config.bounce:
                max_pos = float(max(0, self.pixel_count - scan_width_pixels))
                if scan.scan_pos > max_pos:
                    scan.scan_pos = max_pos
                    scan.returning = True
                elif scan.scan_pos < 0.0:
                    scan.scan_pos = 0.0
                    scan.returning = False
                pixel_pos = max(
                    0, min(int(scan.scan_pos), self.pixel_count - scan_width_pixels)
                )
                idx = np.arange(pixel_pos, pixel_pos + scan_width_pixels)
            else:
                scan.scan_pos = scan.scan_pos % max(1, self.pixel_count)
                pixel_pos = int(scan.scan_pos) % max(1, self.pixel_count)
                idx = (pixel_pos + np.arange(scan_width_pixels)) % self.pixel_count

            profile = self._eye_profile(scan_width_pixels, eye_shape, scan.returning)
            eff_alpha = profile * scan.intensity
            color = scan.base_color
            is_near_black = float(np.max(color)) < 12.0

            if blend_mode == "alpha":
                a = eff_alpha[:, None]
                self._trail_buffer[idx] = (
                    self._trail_buffer[idx] * (1.0 - a) + color * a
                )
                self._trail_alpha[idx] = np.clip(
                    self._trail_alpha[idx]
                    + eff_alpha * (1.0 - self._trail_alpha[idx]),
                    0.0,
                    1.0,
                )
            elif blend_mode == "max":
                self._trail_buffer[idx] = np.maximum(
                    self._trail_buffer[idx], color * eff_alpha[:, None]
                )
                self._trail_alpha[idx] = np.maximum(
                    self._trail_alpha[idx], eff_alpha
                )
            elif is_near_black:
                a = eff_alpha[:, None]
                self._trail_buffer[idx] = self._trail_buffer[idx] * (1.0 - a)
                self._trail_carve[idx] = np.clip(
                    self._trail_carve[idx]
                    + eff_alpha * (1.0 - self._trail_carve[idx]),
                    0.0,
                    1.0,
                )
            else:
                self._trail_buffer[idx] += color * eff_alpha[:, None]
                self._trail_alpha[idx] = np.clip(
                    self._trail_alpha[idx] + eff_alpha, 0.0, 1.0
                )

        bg = self.background_color * self.config.background_brightness
        if blend_mode == "alpha":
            a = np.clip(self._trail_alpha, 0.0, 1.0)[:, None]
            self.pixels[0 : self.pixel_count] = bg * (1.0 - a) + self._trail_buffer
        elif blend_mode == "max":
            self.pixels[0 : self.pixel_count] = np.maximum(bg, self._trail_buffer)
        else:
            carve = np.clip(self._trail_carve, 0.0, 1.0)[:, None]
            self.pixels[0 : self.pixel_count] = bg * (1.0 - carve) + self._trail_buffer
