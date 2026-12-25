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
        self.velocity: float = 0.0
        self.returning: bool = False
        self.bar: float = 0.0
        self.power_func: str = power_func
        self.power: float = 0.0
        self.smooth_power: float = 0.0
        self.smooth_width: float = 0.0
        self.comet_tail: float = 0.0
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
            "soft", description="Luminance profile of each scanning eye"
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
            30, description="Scan base % per second", ge=0, le=100
        )
        min_speed: CoercedFloat = Field(
            0.0,
            description="Minimum cruise speed floor during quiet parts",
            ge=0.0,
            le=1.0,
        )
        multiplier: CoercedFloat = Field(
            1.8, description="Speed impact multiplier", ge=0.0, le=5.0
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
        self._last_beat_flip: float = 0.0
        super().__init__(ledfx, config)
        self.background_mode = "overwrite"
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
        self._last_beat_flip = 0.0
        base_width = max(1.0, pixel_count / 100.0 * self.config.scan_width)
        for scan in self.scans:
            scan.velocity = 0.0
            scan.smooth_power = 0.0
            scan.smooth_width = min(float(max(1, pixel_count)), base_width)
            scan.comet_tail = scan.smooth_width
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

        enabled_flags = (
            self.config.enable_low,
            self.config.enable_mid,
            self.config.enable_high_mid,
            self.config.enable_high,
        )
        enabled_changed = enabled_flags != getattr(self, "_enabled_was", None)
        self._enabled_was = enabled_flags
        if self.config.direction != self._direction_was or (
            enabled_changed and self.config.direction == "alternate"
        ):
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

        px_count = max(1, self.pixel_count)
        for scan in self.scans:
            if not scan.enabled:
                continue
            if not np.isfinite(scan.power):
                scan.power = 0.0
            if graph_dump:
                scan.graph.append_by_key("p_in", scan.power)
            if self.config.filter and scan._p_filter is not None:
                filtered_p = scan._p_filter.update(scan.power)
                scan.power = float(filtered_p) if np.isfinite(filtered_p) else 0.0
            if graph_dump:
                scan.graph.append_by_key("p_out", scan.power)

            if self.config.use_grad:
                gradient_pos = (scan.scan_pos / px_count) % 1.0
                scan.base_color = self.get_gradient_color(gradient_pos)
            else:
                scan.base_color = scan.color_scan_cache

    @staticmethod
    def _render_subpixel_eye(
        pixel_count: int,
        left: float,
        width: float,
        shape: str,
        returning: bool,
        bounce: bool,
    ) -> np.ndarray:
        """Evaluate an anti-aliased sub-pixel luminance profile across all pixels."""
        if pixel_count <= 0:
            return np.zeros(0, dtype=float)
        w = max(1.0, min(float(pixel_count), width))
        px_idx = np.arange(pixel_count, dtype=float)
        px_lo = px_idx
        px_hi = px_idx + 1.0
        px_mid = px_idx + 0.5

        def eval_segment(seg_left: float, seg_right: float, u_offset: float) -> np.ndarray:
            cov = np.clip(
                np.minimum(seg_right, px_hi) - np.maximum(seg_left, px_lo),
                0.0,
                1.0,
            )
            if shape == "solid":
                return cov
            u = (px_mid - seg_left + u_offset) / w
            if shape == "soft":
                # Smooth cosine bell blended with exact box coverage for narrow eyes
                u_clamped = np.clip(u, 0.0, 1.0)
                bell = 0.5 - 0.5 * np.cos(2.0 * np.pi * u_clamped)
                narrow_mix = max(0.0, min(1.0, (2.0 - w) / 1.0))
                return cov * (narrow_mix + (1.0 - narrow_mix) * bell)
            # comet: bright leading head tapering smoothly to tail
            t = np.clip(u, 0.0, 1.0)
            if returning:
                t = 1.0 - t
            return cov * (0.08 + 0.92 * (t**1.6))

        if bounce:
            return eval_segment(left, left + w, 0.0)

        n_f = float(pixel_count)
        start = left % n_f
        end = start + w
        if end <= n_f:
            return eval_segment(start, end, 0.0)
        first = eval_segment(start, n_f, 0.0)
        second = eval_segment(0.0, end - n_f, n_f - start)
        return np.maximum(first, second)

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

        dt = min(0.1, max(0.0, float(self.passed)))
        if self.config.trail_decay > 0.001:
            decay_factor = self.config.trail_decay ** (max(0.001, dt) * 60.0)
            self._trail_buffer *= decay_factor
            self._trail_alpha *= decay_factor
            self._trail_carve *= decay_factor
        else:
            self._trail_buffer.fill(0.0)
            self._trail_alpha.fill(0.0)
            self._trail_carve.fill(0.0)

        # Calmer base speed curve (~0.45x raw %/s) with smooth momentum inertia
        step_per_sec = (self.pixel_count / 100.0) * self.config.speed * 0.45
        base_width_px = max(1.0, self.pixel_count / 100.0 * self.config.scan_width)
        blend_mode = self.config.blend_mode
        eye_shape = self.config.eye_shape
        min_speed = self.config.min_speed
        min_bri = self.config.min_brightness
        n_f = float(max(1, self.pixel_count))

        if self._beat_flip_pending:
            self._beat_flip_pending = False
            now_t = self.now
            if now_t - self._last_beat_flip >= 0.22:
                self._last_beat_flip = now_t
                for scan in self.scans:
                    if eye_shape == "comet":
                        eff_w = max(
                            1.0,
                            min(
                                n_f,
                                scan.comet_tail
                                if scan.comet_tail >= 1.0
                                else scan.smooth_width,
                            ),
                        )
                        head_w = max(1.5, min(3.0, eff_w * 0.20))
                        # Keep the bright comet tip at the exact same pixel on flip
                        if not scan.returning:
                            # Was moving right: bright tip at [scan_pos + eff_w - head_w, scan_pos + eff_w]
                            scan.scan_pos = scan.scan_pos + eff_w - head_w
                        # If was moving left, bright tip is already at [scan_pos, scan_pos + head_w]
                        scan.comet_tail = head_w
                    scan.returning = not scan.returning
                    # Reflect momentum immediately on the beat so reversal is tight
                    scan.velocity = -scan.velocity * 0.80

        # Frame-rate-independent smoothing factors
        pwr_rise_a = 1.0 - float(np.exp(-dt / 0.08))
        pwr_fall_a = 1.0 - float(np.exp(-dt / 0.26))
        width_a = 1.0 - float(np.exp(-dt / 0.18))
        vel_accel_a = 1.0 - float(np.exp(-dt / 0.16))
        vel_decel_a = 1.0 - float(np.exp(-dt / 0.38))

        for scan in self.scans:
            if not scan.enabled:
                continue

            # Smooth band power for jitter-free motion, width, and brightness
            raw_p = min(1.8, max(0.0, float(scan.power)))
            pa = pwr_rise_a if raw_p >= scan.smooth_power else pwr_fall_a
            scan.smooth_power += (raw_p - scan.smooth_power) * pa

            # Smooth width around the eye's center (or head for comets)
            if self.config.width_reactive:
                target_width = base_width_px * (
                    0.30 + 0.85 * min(1.0, scan.smooth_power)
                )
            else:
                target_width = base_width_px
            target_width = max(1.0, min(n_f, target_width))
            prev_width = scan.smooth_width if scan.smooth_width >= 1.0 else target_width
            scan.smooth_width = prev_width + (target_width - prev_width) * width_a
            if eye_shape != "comet" and abs(scan.smooth_width - prev_width) > 1e-6:
                scan.scan_pos -= (scan.smooth_width - prev_width) * 0.5

            # Inertia-smoothed signed velocity (soft acceleration & graceful coast-down)
            audio_boost = scan.smooth_power * self.config.multiplier * 0.65
            target_speed = step_per_sec * (min_speed + audio_boost)
            target_vel = -target_speed if scan.returning else target_speed
            accelerating = (
                abs(target_vel) > abs(scan.velocity)
                or (target_vel * scan.velocity) < 0.0
            )
            va = vel_accel_a if accelerating else vel_decel_a
            scan.velocity += (target_vel - scan.velocity) * va
            step_dx = scan.velocity * dt
            scan.scan_pos += step_dx

            if eye_shape == "comet":
                prev_tail = (
                    scan.comet_tail if scan.comet_tail >= 1.0 else scan.smooth_width
                )
                if prev_tail < scan.smooth_width:
                    # Grow tail organically behind the moving head without jumping past turnaround
                    grow = abs(step_dx) + scan.smooth_width * dt * 0.6
                    new_tail = min(scan.smooth_width, prev_tail + grow)
                else:
                    new_tail = scan.smooth_width
                delta_tail = new_tail - prev_tail
                if not scan.returning and abs(delta_tail) > 1e-6:
                    # Moving right: keep head (scan_pos + tail) anchored as tail grows left
                    scan.scan_pos -= delta_tail
                scan.comet_tail = new_tail
                render_width = new_tail
            else:
                scan.comet_tail = scan.smooth_width
                render_width = scan.smooth_width

            if self.config.bounce:
                max_pos = max(0.0, n_f - render_width)
                if scan.scan_pos > max_pos:
                    if eye_shape == "comet":
                        head_w = max(1.5, min(3.0, render_width * 0.20))
                        scan.comet_tail = head_w
                        render_width = head_w
                        scan.scan_pos = max(0.0, n_f - head_w)
                    else:
                        scan.scan_pos = max_pos
                    scan.returning = True
                    scan.velocity = -abs(scan.velocity) * 0.65
                elif scan.scan_pos < 0.0:
                    if eye_shape == "comet":
                        head_w = max(1.5, min(3.0, render_width * 0.20))
                        scan.comet_tail = head_w
                        render_width = head_w
                    scan.scan_pos = 0.0
                    scan.returning = False
                    scan.velocity = abs(scan.velocity) * 0.65
            else:
                scan.scan_pos = scan.scan_pos % n_f

            profile = self._render_subpixel_eye(
                self.pixel_count,
                scan.scan_pos,
                render_width,
                eye_shape,
                scan.returning,
                self.config.bounce,
            )
            if self.config.color_intensity:
                smooth_int = min(1.0, max(min_bri, scan.smooth_power))
            else:
                smooth_int = 1.0
            eff_alpha = profile * smooth_int
            if not np.any(eff_alpha > 1e-4):
                continue

            color = scan.base_color
            is_near_black = float(np.max(color)) < 12.0

            if blend_mode == "alpha":
                a = eff_alpha[:, None]
                self._trail_buffer = self._trail_buffer * (1.0 - a) + color * a
                self._trail_alpha = np.clip(
                    self._trail_alpha + eff_alpha * (1.0 - self._trail_alpha),
                    0.0,
                    1.0,
                )
            elif blend_mode == "max":
                self._trail_buffer = np.maximum(
                    self._trail_buffer, color * eff_alpha[:, None]
                )
                self._trail_alpha = np.maximum(self._trail_alpha, eff_alpha)
            elif is_near_black:
                a = eff_alpha[:, None]
                self._trail_buffer = self._trail_buffer * (1.0 - a)
                self._trail_carve = np.clip(
                    self._trail_carve + eff_alpha * (1.0 - self._trail_carve),
                    0.0,
                    1.0,
                )
            else:
                self._trail_buffer += color * eff_alpha[:, None]
                np.clip(self._trail_buffer, 0.0, 255.0, out=self._trail_buffer)
                self._trail_alpha = np.clip(self._trail_alpha + eff_alpha, 0.0, 1.0)

        bg = self.background_color * self.config.background_brightness
        if blend_mode == "alpha":
            a = np.clip(self._trail_alpha, 0.0, 1.0)[:, None]
            self.pixels[0 : self.pixel_count] = np.clip(
                bg * (1.0 - a) + self._trail_buffer, 0.0, 255.0
            )
        elif blend_mode == "max":
            self.pixels[0 : self.pixel_count] = np.clip(
                np.maximum(bg, self._trail_buffer), 0.0, 255.0
            )
        else:
            carve = np.clip(self._trail_carve, 0.0, 1.0)[:, None]
            self.pixels[0 : self.pixel_count] = np.clip(
                bg * (1.0 - carve) + self._trail_buffer, 0.0, 255.0
            )
