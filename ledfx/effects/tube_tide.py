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


class TubeTideEffect(AudioReactiveEffect):
    """Calm atmospheric tube swell across rings/tubes with slow-blooming accent shimmers."""

    NAME = "Tube Tide"
    CATEGORY = "Tube"
    USES_MELBANK_RANGE = False
    RESTART_ON_COLOR_CHANGE: ClassVar[bool] = False

    class Config(AudioReactiveEffect.Config):
        # Base Layer
        base_color: Color = Field(
            "#101a3a",
            description="Uniform resting base color across all tubes",
        )
        base_brightness: CoercedFloat = Field(
            0.28,
            description="Resting base brightness",
            ge=0.0,
            le=1.0,
        )
        # Primary Swell (Layer 1)
        tide_mode: Literal[
            "breathing_tide",
            "horizon_tilt",
            "slow_pendulum",
            "center_breathe",
        ] = Field(
            "breathing_tide",
            description="Primary atmospheric swell pattern across rings or whole tubes",
        )
        tide_color: Color = Field(
            "#f08c2e",
            description="Primary swell / horizon highlight color",
        )
        tide_brightness: CoercedFloat = Field(
            0.95,
            description="Peak brightness of the primary swell",
            ge=0.0,
            le=1.0,
        )
        tide_width: CoercedFloat = Field(
            0.45,
            description="Softness / width of the swell or horizon blend zone",
            ge=0.15,
            le=1.0,
        )
        speed: CoercedFloat = Field(
            0.35,
            description="Slow atmospheric motion speed",
            ge=0.05,
            le=3.0,
        )
        tube_spread: CoercedFloat = Field(
            0.25,
            description="Phase offset between tubes (0 = unison, higher = rolling wave)",
            ge=0.0,
            le=1.0,
        )
        audio_band: Literal[
            "bass", "low_mids", "high_mids", "mids", "highs", "none"
        ] = Field(
            "bass",
            description="Audio band subtly lifting swell depth or waterline",
        )
        reactivity: CoercedFloat = Field(
            0.45,
            description="How strongly audio lifts swell depth / waterline",
            ge=0.0,
            le=1.0,
        )
        # Accent Bloom (Layer 2)
        accent_enabled: bool = Field(
            True,
            description="Enable a slow-blooming secondary shimmer layer",
        )
        accent_color: Color = Field(
            "#67e8f9",
            description="Color of the slow-blooming accent layer",
        )
        accent_brightness: CoercedFloat = Field(
            0.75,
            description="Peak brightness of the accent layer",
            ge=0.0,
            le=1.0,
        )
        accent_element: Literal["ring", "bar", "tube"] = Field(
            "ring",
            description="Smallest accent element (ring = 4-side ring, bar = 9-seg side, tube = whole tube)",
        )
        accent_band: Literal[
            "bass", "low_mids", "high_mids", "mids", "highs", "beat"
        ] = Field(
            "highs",
            description="Frequency / audio source triggering accent blooms",
        )
        accent_sensitivity: CoercedFloat = Field(
            1.0,
            description="Accent bloom trigger sensitivity",
            ge=0.2,
            le=3.0,
        )
        accent_attack: CoercedFloat = Field(
            0.18,
            description="Seconds to fade accent blooms in softly",
            ge=0.02,
            le=0.8,
        )
        accent_decay: CoercedFloat = Field(
            0.88,
            description="Accent bloom tail persistence",
            ge=0.3,
            le=0.98,
        )
        # Output
        mirror: bool = Field(
            False,
            description="Mirror output across virtual",
        )

    config = TypedConfig(Config)

    def on_activate(self, pixel_count: int) -> None:
        self._n_tubes, self._sides, self._segs = TubeEffectBase._compute_grid(
            pixel_count
        )
        n = max(1, self._n_tubes)
        sides = max(1, self._sides)
        segs = max(1, self._segs)
        shape = (n, sides, segs)

        self._acc_cur = np.zeros(shape, dtype=np.float64)
        self._acc_target = np.zeros(shape, dtype=np.float64)
        self._phase = 0.0
        self._last_time = time.monotonic()
        self._last_acc_hit = 0.0
        self._last_acc_slot: tuple[int, int] = (-1, -1)
        self._acc_trigger = False
        self._low = 0.0
        self._low_mid = 0.0
        self._high_mid = 0.0
        self._mid = 0.0
        self._high = 0.0
        self._low_avg = 0.0
        self._low_mid_avg = 0.0
        self._high_mid_avg = 0.0
        self._mid_avg = 0.0
        self._high_avg = 0.0
        self._energy_state = "normal"
        self._rng = random.Random()
        self._update_rgb()

    def _update_rgb(self) -> None:
        self._base_rgb = np.array(
            parse_color(self.config.base_color), dtype=np.float64
        )
        self._tide_rgb = np.array(
            parse_color(self.config.tide_color), dtype=np.float64
        )
        self._accent_rgb = np.array(
            parse_color(self.config.accent_color), dtype=np.float64
        )

    @override
    def config_updated(self, config: object) -> None:
        self.mirror = False
        self._update_rgb()

    @staticmethod
    def _eval_accent_trigger(
        src: str,
        sens: float,
        *,
        low: float,
        low_mid: float,
        high_mid: float,
        mid: float,
        high: float,
        prev_low_avg: float,
        prev_low_mid_avg: float,
        prev_high_mid_avg: float,
        prev_mid_avg: float,
        prev_high_avg: float,
        onset: bool,
        vol_beat: bool,
        is_drop: bool,
    ) -> bool:
        hit = False
        if src == "bass":
            thresh = max(0.16 / sens, prev_low_avg * (1.45 / (sens**0.35)))
            hit = (low > thresh) and (onset or low - prev_low_avg > 0.12 / sens)
        elif src == "low_mids":
            thresh = max(0.16 / sens, prev_low_mid_avg * (1.45 / (sens**0.35)))
            hit = low_mid > thresh
        elif src == "high_mids":
            thresh = max(0.16 / sens, prev_high_mid_avg * (1.45 / (sens**0.35)))
            hit = high_mid > thresh
        elif src == "mids":
            thresh = max(0.16 / sens, prev_mid_avg * (1.45 / (sens**0.35)))
            hit = mid > thresh
        elif src == "highs":
            thresh = max(0.16 / sens, prev_high_avg * (1.45 / (sens**0.35)))
            hit = high > thresh
        else:
            if onset or vol_beat:
                hit = (low * sens >= 0.12) or (sens >= 1.0)
            elif sens > 1.05 and (low - prev_low_avg) > (0.28 / sens):
                hit = True
        return hit or is_drop

    @override
    def audio_data_updated(self, data: object) -> None:
        low = TubeEffectBase._read_band_power(data, "bass", filtered=False)
        low_mid = TubeEffectBase._read_band_power(data, "low_mids", filtered=False)
        high_mid = TubeEffectBase._read_band_power(data, "high_mids", filtered=False)
        mid = TubeEffectBase._read_band_power(data, "mids", filtered=False)
        high = TubeEffectBase._read_band_power(data, "highs", filtered=False)

        # Smooth envelopes avoid jitter on slow atmospheric waterlines
        self._low = self._low * 0.80 + low * 0.20
        self._low_mid = self._low_mid * 0.80 + low_mid * 0.20
        self._high_mid = self._high_mid * 0.80 + high_mid * 0.20
        self._mid = self._mid * 0.80 + mid * 0.20
        self._high = self._high * 0.80 + high * 0.20

        prev_low_avg = self._low_avg
        prev_low_mid_avg = self._low_mid_avg
        prev_high_mid_avg = self._high_mid_avg
        prev_mid_avg = self._mid_avg
        prev_high_avg = self._high_avg
        self._low_avg = prev_low_avg * 0.88 + low * 0.12
        self._low_mid_avg = prev_low_mid_avg * 0.88 + low_mid * 0.12
        self._high_mid_avg = prev_high_mid_avg * 0.88 + high_mid * 0.12
        self._mid_avg = prev_mid_avg * 0.88 + mid * 0.12
        self._high_avg = prev_high_avg * 0.88 + high * 0.12

        if not self.config.accent_enabled:
            return

        onset = bool(data.onset())  # type: ignore[attr-defined]
        beat_fn = getattr(data, "volume_beat_now", None)
        vol_beat = bool(beat_fn()) if callable(beat_fn) else False

        es_fn = getattr(data, "energy_state", None)
        prev_state = self._energy_state
        cur_state = str(es_fn()) if callable(es_fn) else "normal"
        self._energy_state = cur_state
        is_drop = cur_state == "drop" and prev_state != "drop"

        if self._eval_accent_trigger(
            str(self.config.accent_band),
            float(self.config.accent_sensitivity),
            low=low,
            low_mid=low_mid,
            high_mid=high_mid,
            mid=mid,
            high=high,
            prev_low_avg=prev_low_avg,
            prev_low_mid_avg=prev_low_mid_avg,
            prev_high_mid_avg=prev_high_mid_avg,
            prev_mid_avg=prev_mid_avg,
            prev_high_avg=prev_high_avg,
            onset=onset,
            vol_beat=vol_beat,
            is_drop=is_drop,
        ):
            self._acc_trigger = True

    def _pick_accent_slot(
        self, element: str, n: int, sides: int, segs: int
    ) -> tuple[int, int]:
        if element == "ring":
            slots = [(t, g) for t in range(n) for g in range(segs)]
        elif element == "bar":
            slots = [(t, s) for t in range(n) for s in range(sides)]
        else:
            slots = [(t, 0) for t in range(n)]
        if len(slots) <= 1:
            return slots[0]
        pool = [s for s in slots if s != self._last_acc_slot]
        return self._rng.choice(pool if pool else slots)

    def _compute_tide_weights(
        self, n: int, segs: int, audio_lift: float, band: str
    ) -> np.ndarray:
        seg_pos = (
            np.linspace(0.0, 1.0, segs, dtype=np.float64)
            if segs > 1
            else np.array([0.5], dtype=np.float64)
        )
        tube_off = (
            np.arange(n, dtype=np.float64)
            * float(self.config.tube_spread)
            / max(1, n)
        )
        mode = str(self.config.tide_mode)
        width = float(self.config.tide_width)

        if mode == "horizon_tilt":
            waterline = (
                0.45
                + 0.25
                * np.sin((self._phase + tube_off[:, None, None]) * 2.0 * np.pi)
                + 0.25 * audio_lift
            )
            edge = max(0.08, width * 0.6)
            t = np.clip(
                (waterline + 0.5 * edge - seg_pos[None, None, :]) / edge,
                0.0,
                1.0,
            )
            return t * t * (3.0 - 2.0 * t)

        if mode == "slow_pendulum":
            pos_t = (
                np.linspace(0.0, 1.0, n, dtype=np.float64)
                if n > 1
                else np.array([0.5], dtype=np.float64)
            )
            center = 0.5 + 0.5 * np.sin(self._phase * 2.0 * np.pi)
            sigma_t = max(0.15, width * 0.55)
            tube_w = np.exp(-0.5 * ((pos_t - center) / sigma_t) ** 2)
            if width >= 0.7:
                seg_shape = np.ones((1, 1, segs), dtype=np.float64)
            else:
                seg_shape = (0.65 + 0.35 * np.cos((seg_pos - 0.5) * np.pi))[
                    None, None, :
                ]
            lift = (
                0.75 + 0.25 * min(1.0, audio_lift)
                if band != "none"
                else 1.0
            )
            return np.clip(
                tube_w[:, None, None] * seg_shape * lift + 0.12 * audio_lift,
                0.0,
                1.0,
            )

        sharpness = 0.6 + (1.0 - width) * 3.0
        coord = (
            np.abs(seg_pos - 0.5) * 2.0
            if mode == "center_breathe"
            else seg_pos
        )
        wave = (
            0.5
            + 0.5
            * np.cos(
                (coord[None, None, :] - self._phase + tube_off[:, None, None])
                * 2.0
                * np.pi
            )
        ) ** sharpness
        base_amp = (
            1.0 - 0.30 * float(self.config.reactivity)
            if band != "none"
            else 1.0
        )
        lift_amp = base_amp + 0.35 * audio_lift
        return np.clip(0.15 + 0.85 * wave * lift_amp, 0.0, 1.0)

    def _update_accent(self, now: float, dt: float, n: int, sides: int, segs: int) -> None:
        decay_factor = float(self.config.accent_decay) ** (dt * 24.0)
        if not self.config.accent_enabled:
            self._acc_trigger = False
            self._acc_target.fill(0.0)
            self._acc_cur *= decay_factor
            self._acc_cur[self._acc_cur < 1e-3] = 0.0
            return

        if self._acc_trigger:
            self._acc_trigger = False
            if (now - self._last_acc_hit) >= 0.22:
                self._last_acc_hit = now
                elem = str(self.config.accent_element)
                slot = self._pick_accent_slot(elem, n, sides, segs)
                self._last_acc_slot = slot
                t_idx, sub_idx = slot
                if elem == "ring":
                    self._acc_target[t_idx, :, sub_idx] = 1.0
                elif elem == "bar":
                    self._acc_target[t_idx, sub_idx, :] = 1.0
                else:
                    self._acc_target[t_idx, :, :] = 1.0

        attack = max(0.01, float(self.config.accent_attack))
        alpha = min(1.0, dt / attack)
        self._acc_target *= decay_factor

        rising = self._acc_target > self._acc_cur
        if np.any(rising):
            self._acc_cur[rising] += (
                self._acc_target[rising] - self._acc_cur[rising]
            ) * alpha

        falling = ~rising
        if np.any(falling):
            self._acc_cur[falling] *= decay_factor

        self._acc_cur[self._acc_cur < 1e-3] = 0.0
        self._acc_target[self._acc_target < 1e-3] = 0.0

    @override
    def render(self) -> None:
        now = time.monotonic()
        dt = min(0.1, max(0.001, now - self._last_time))
        self._last_time = now

        self._phase = (self._phase + dt * float(self.config.speed) * 0.28) % 1.0

        n = max(1, self._n_tubes)
        sides = max(1, self._sides)
        segs = max(1, self._segs)

        band = str(self.config.audio_band)
        if band == "bass":
            audio_lvl = self._low
        elif band == "low_mids":
            audio_lvl = self._low_mid
        elif band == "high_mids":
            audio_lvl = self._high_mid
        elif band == "mids":
            audio_lvl = self._mid
        elif band == "highs":
            audio_lvl = self._high
        else:
            audio_lvl = 0.0
        audio_lift = float(np.clip(audio_lvl, 0.0, 1.5)) * float(
            self.config.reactivity
        )

        tide_w = self._compute_tide_weights(n, segs, audio_lift, band)
        tide_w_grid = np.broadcast_to(tide_w, (n, sides, segs))

        base = self._base_rgb * float(self.config.base_brightness)
        tide = self._tide_rgb * float(self.config.tide_brightness)
        grid_rgb = (
            base[None, None, None, :] * (1.0 - tide_w_grid[..., None])
            + tide[None, None, None, :] * tide_w_grid[..., None]
        )

        self._update_accent(now, dt, n, sides, segs)
        acc_bri = float(self.config.accent_brightness)
        acc_w = np.clip(self._acc_cur, 0.0, 1.0)
        if acc_bri > 0.0 and np.any(acc_w > 0.0):
            acc_w4 = acc_w[..., None] * acc_bri
            grid_rgb = (
                grid_rgb * (1.0 - acc_w4)
                + self._accent_rgb[None, None, None, :] * acc_w4
            )

        grid_rgb = TubeEffectBase.mirror_tube_sides(
            grid_rgb,
            enabled=bool(self.config.mirror),
            n_tubes=self._n_tubes,
            sides=self._sides,
        )
        flat_rgb = grid_rgb.reshape(-1, 3)
        if len(flat_rgb) == self.pixel_count:
            self.pixels = np.clip(flat_rgb, 0.0, 255.0)
        else:
            out = np.tile(base, (self.pixel_count, 1))
            count = min(len(flat_rgb), self.pixel_count)
            out[:count] = flat_rgb[:count]
            self.pixels = np.clip(out, 0.0, 255.0)
