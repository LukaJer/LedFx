import random
import time
from dataclasses import dataclass
from typing import ClassVar, Literal, override

import numpy as np
from pydantic import Field

from ledfx.color import parse_color
from ledfx.configuration.fields import CoercedFloat, CoercedInt, Color
from ledfx.configuration.plugin import TypedConfig
from ledfx.effects.audio import AudioReactiveEffect
from ledfx.effects.tube_base import TubeEffectBase


@dataclass
class _Ripple:
    """Lightweight state record for an active traveling echo ripple."""

    age: float
    duration: float
    tubes: tuple[int, ...]
    color_idx: int


class TubeEchoEffect(AudioReactiveEffect):
    """Ambient base glow with soft Gaussian echo ripples and slow filament blooms."""

    NAME = "Tube Echo"
    CATEGORY = "Tube"
    USES_MELBANK_RANGE = False
    RESTART_ON_COLOR_CHANGE: ClassVar[bool] = False

    _MAX_RIPPLES: ClassVar[int] = 4

    class Config(AudioReactiveEffect.Config):
        # Base Layer
        base_color: Color = Field(
            "#0d0a24", description="Uniform resting base color across all tubes"
        )
        base_brightness: CoercedFloat = Field(
            0.22, description="Resting base brightness", ge=0.0, le=1.0
        )
        base_pulse: CoercedFloat = Field(
            0.25,
            description="Subtle audio breathing on the resting base layer",
            ge=0.0,
            le=1.0,
        )
        base_pulse_source: Literal[
            "bass", "low_mids", "high_mids", "mids", "highs", "beat"
        ] = Field(
            "bass", description="Frequency band or beat driving base breathing"
        )
        # Ripple Layer (Layer 1 — traveling soft Gaussian rings / tube cascades)
        ripple_mode: Literal[
            "head_to_tip", "tip_to_head", "center_out", "tube_cascade"
        ] = Field(
            "head_to_tip",
            description="Travel path of each spawned echo ripple",
        )
        ripple_color: Color = Field(
            "#38bdf8", description="Primary echo ripple color"
        )
        alt_ripple_color: bool = Field(
            True,
            description="Alternate ripples between primary and alternate colors",
        )
        ripple_alt_color: Color = Field(
            "#a855f7",
            description="Alternate ripple color when alternating is enabled",
        )
        ripple_brightness: CoercedFloat = Field(
            0.95,
            description="Peak brightness of traveling ripples",
            ge=0.0,
            le=1.0,
        )
        speed: CoercedFloat = Field(
            0.75, description="Travel speed of echo ripples", ge=0.15, le=3.0
        )
        ripple_width: CoercedFloat = Field(
            1.8,
            description="Gaussian ring spread width (in rings)",
            ge=0.6,
            le=4.0,
        )
        ripple_scope: Literal["all_tubes", "single_tube", "pairs"] = Field(
            "all_tubes",
            description="Whether each ripple travels across all tubes, a single tube, or symmetric pairs",
        )
        ripple_trigger: Literal[
            "beat", "bass", "low_mids", "high_mids", "mids", "highs", "auto_slow"
        ] = (
            Field(
                "bass",
                description="Trigger source for spawning ripples (auto_slow spawns gentle ambient ripples)",
            )
        )
        sensitivity: CoercedFloat = Field(
            1.0, description="Ripple trigger sensitivity", ge=0.2, le=3.0
        )
        ripple_min_gap: CoercedFloat = Field(
            0.35,
            description="Minimum seconds between spawned ripples",
            ge=0.1,
            le=2.0,
        )
        # Filament Bloom Layer (Layer 2 — slow warm-up / cool-down bars, rings, or tubes)
        bloom_enabled: bool = Field(
            True, description="Enable slow-attack glowing filament blooms"
        )
        bloom_color: Color = Field(
            "#fbbf24", description="Color of glowing filament blooms"
        )
        bloom_brightness: CoercedFloat = Field(
            0.75,
            description="Peak brightness of filament blooms",
            ge=0.0,
            le=1.0,
        )
        bloom_element: Literal["bar", "ring", "tube"] = Field(
            "bar",
            description="Element illuminated by filament blooms (bar = 9-seg side, ring = 4-side ring, tube = whole tube)",
        )
        bloom_trigger: Literal[
            "low_mids", "high_mids", "mids", "highs", "bass", "beat"
        ] = Field(
            "mids",
            description="Frequency / audio source triggering filament blooms",
        )
        bloom_count: CoercedInt = Field(
            2,
            description="Number of filament elements warmed per trigger",
            ge=1,
            le=6,
        )
        bloom_attack: CoercedFloat = Field(
            0.30,
            description="Seconds for filaments to warm up to peak",
            ge=0.05,
            le=1.2,
        )
        bloom_decay: CoercedFloat = Field(
            0.92,
            description="Filament cool-down persistence",
            ge=0.4,
            le=0.98,
        )
        bloom_sensitivity: CoercedFloat = Field(
            1.0, description="Filament bloom trigger sensitivity", ge=0.2, le=3.0
        )
        # Output
        mirror: bool = Field(
            False, description="Mirror output across virtual"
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

        self._ripples: list[_Ripple] = []
        self._bloom_cur = np.zeros(shape, dtype=np.float64)
        self._bloom_target = np.zeros(shape, dtype=np.float64)
        self._bloom_hold = np.zeros(shape, dtype=np.float64)

        self._bloom_last_slots: list[tuple[int, int]] = []
        self._last_single_tube = -1
        self._pair_cursor = -1
        self._ripple_color_step = 0

        self._last_time = time.monotonic()
        self._last_ripple_time = self._last_time - 10.0
        self._last_bloom_time = self._last_time - 10.0

        self._ripple_hit = False
        self._bloom_hit = False

        self._low = 0.0
        self._low_mid = 0.0
        self._high_mid = 0.0
        self._mid = 0.0
        self._high = 0.0
        self._base_beat_env = 0.0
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
        self._ripple_rgb = np.array(
            parse_color(self.config.ripple_color), dtype=np.float64
        )
        self._ripple_alt_rgb = np.array(
            parse_color(self.config.ripple_alt_color), dtype=np.float64
        )
        self._bloom_rgb = np.array(
            parse_color(self.config.bloom_color), dtype=np.float64
        )

    @override
    def config_updated(self, config: object) -> None:
        self.mirror = False
        self._update_rgb()

    @staticmethod
    def _eval_trigger(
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

        self._low = max(low, self._low * 0.78)
        self._low_mid = max(low_mid, self._low_mid * 0.78)
        self._high_mid = max(high_mid, self._high_mid * 0.78)
        self._mid = max(mid, self._mid * 0.78)
        self._high = max(high, self._high * 0.78)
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

        onset = bool(data.onset())  # type: ignore[attr-defined]
        beat_fn = getattr(data, "volume_beat_now", None)
        vol_beat = bool(beat_fn()) if callable(beat_fn) else False

        es_fn = getattr(data, "energy_state", None)
        prev_state = self._energy_state
        cur_state = str(es_fn()) if callable(es_fn) else "normal"
        self._energy_state = cur_state
        is_drop = cur_state == "drop" and prev_state != "drop"

        if onset or vol_beat or is_drop:
            self._base_beat_env = 1.0

        ripple_src = str(self.config.ripple_trigger)
        if ripple_src != "auto_slow" and self._eval_trigger(
            ripple_src,
            float(self.config.sensitivity),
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
            self._ripple_hit = True

        if self.config.bloom_enabled and self._eval_trigger(
            str(self.config.bloom_trigger),
            float(self.config.bloom_sensitivity),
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
            self._bloom_hit = True

    def _pick_ripple_tubes(self) -> tuple[int, ...]:
        n = max(1, self._n_tubes)
        if str(self.config.ripple_mode) == "tube_cascade":
            return tuple(range(n))

        scope = str(self.config.ripple_scope)
        if scope == "single_tube":
            if n == 1:
                return (0,)
            pool = [i for i in range(n) if i != self._last_single_tube]
            picked = self._rng.choice(pool)
            self._last_single_tube = picked
            return (picked,)
        if scope == "pairs":
            if n == 1:
                return (0,)
            if n % 2 == 0:
                half = n // 2
                pairs = [(i, i + half) for i in range(half)]
            else:
                pairs = [(i, (i + 1) % n) for i in range(0, n, 2)]
            self._pair_cursor = (self._pair_cursor + 1) % len(pairs)
            return tuple(dict.fromkeys(pairs[self._pair_cursor]))
        return tuple(range(n))

    def _spawn_ripple(self, now: float) -> None:
        self._last_ripple_time = now
        duration = max(0.35, 1.35 / float(self.config.speed))
        if self.config.alt_ripple_color:
            color_idx = self._ripple_color_step
            self._ripple_color_step = 1 - self._ripple_color_step
        else:
            color_idx = 0
        ripple = _Ripple(
            age=0.0,
            duration=duration,
            tubes=self._pick_ripple_tubes(),
            color_idx=color_idx,
        )
        if len(self._ripples) >= self._MAX_RIPPLES:
            self._ripples.pop(0)
        self._ripples.append(ripple)

    def _pick_bloom_slots(self, element: str) -> list[tuple[int, int]]:
        n = max(1, self._n_tubes)
        sides = max(1, self._sides)
        segs = max(1, self._segs)
        if element == "bar":
            all_slots = [(t, s) for t in range(n) for s in range(sides)]
        elif element == "ring":
            all_slots = [(t, g) for t in range(n) for g in range(segs)]
        else:
            all_slots = [(t, 0) for t in range(n)]

        count = max(1, min(int(self.config.bloom_count), len(all_slots)))
        pool = [slot for slot in all_slots if slot not in self._bloom_last_slots]
        if len(pool) >= count:
            picked = self._rng.sample(pool, count)
        else:
            picked = list(pool)
            remainder = [slot for slot in all_slots if slot not in picked]
            needed = count - len(picked)
            if needed > 0 and remainder:
                picked.extend(
                    self._rng.sample(remainder, min(needed, len(remainder)))
                )
        self._bloom_last_slots = list(dict.fromkeys(picked))
        return self._bloom_last_slots

    def _apply_bloom_slots(
        self, element: str, slots: list[tuple[int, int]], attack: float
    ) -> None:
        n, sides, segs = self._bloom_target.shape
        for t_idx, sub_idx in slots:
            if not (0 <= t_idx < n):
                continue
            if element == "bar":
                if 0 <= sub_idx < sides:
                    self._bloom_target[t_idx, sub_idx, :] = 1.0
                    self._bloom_hold[t_idx, sub_idx, :] = attack
            elif element == "ring":
                if 0 <= sub_idx < segs:
                    self._bloom_target[t_idx, :, sub_idx] = 1.0
                    self._bloom_hold[t_idx, :, sub_idx] = attack
            else:
                self._bloom_target[t_idx, :, :] = 1.0
                self._bloom_hold[t_idx, :, :] = attack

    def _update_ripples(self, dt: float, now: float) -> None:
        for ripple in self._ripples:
            ripple.age += dt
        self._ripples = [r for r in self._ripples if r.age < r.duration]

        if str(self.config.ripple_trigger) == "auto_slow":
            self._ripple_hit = False
            auto_gap = max(0.8, 1.8 / float(self.config.speed))
            if (now - self._last_ripple_time) >= auto_gap:
                self._spawn_ripple(now)
        elif self._ripple_hit:
            self._ripple_hit = False
            if (now - self._last_ripple_time) >= float(
                self.config.ripple_min_gap
            ):
                self._spawn_ripple(now)

    def _update_bloom(self, dt: float, now: float) -> None:
        attack = max(0.05, float(self.config.bloom_attack))
        decay_factor = float(self.config.bloom_decay) ** (dt * 24.0)

        if not self.config.bloom_enabled:
            self._bloom_hit = False
            self._bloom_hold.fill(0.0)
            self._bloom_target.fill(0.0)
            self._bloom_cur *= decay_factor
            self._bloom_cur[self._bloom_cur < 1e-3] = 0.0
            return

        if self._bloom_hit:
            self._bloom_hit = False
            min_gap = max(0.10, attack * 0.55)
            if (now - self._last_bloom_time) >= min_gap:
                self._last_bloom_time = now
                element = str(self.config.bloom_element)
                slots = self._pick_bloom_slots(element)
                self._apply_bloom_slots(element, slots, attack)

        holding = self._bloom_hold > 0.0
        if np.any(holding):
            self._bloom_hold[holding] = np.maximum(
                0.0, self._bloom_hold[holding] - dt
            )
        decaying = ~holding
        self._bloom_target[decaying] *= decay_factor
        self._bloom_target[self._bloom_target < 1e-3] = 0.0

        rising = self._bloom_cur < self._bloom_target
        if np.any(rising):
            self._bloom_cur[rising] = np.minimum(
                self._bloom_target[rising],
                self._bloom_cur[rising] + dt / attack,
            )
        falling = ~rising
        self._bloom_cur[falling] = self._bloom_target[falling]

    def _accumulate_ripples(
        self, n: int, sides: int, segs: int
    ) -> tuple[np.ndarray, np.ndarray]:
        r0 = np.zeros((n, sides, segs), dtype=np.float64)
        r1 = np.zeros((n, sides, segs), dtype=np.float64)
        if not self._ripples:
            return r0, r1

        mode = str(self.config.ripple_mode)
        width = float(self.config.ripple_width)
        r_idx = np.arange(segs, dtype=np.float64)
        t_idx = np.arange(n, dtype=np.float64)

        for ripple in self._ripples:
            u = min(1.0, max(0.0, ripple.age / max(1e-6, ripple.duration)))
            env = float(np.sin(u * np.pi) ** 0.7)
            if env <= 1e-4:
                continue

            target_acc = r1 if ripple.color_idx == 1 else r0
            if mode == "tube_cascade":
                c_t = u * max(0, n - 1)
                w_t = max(0.6, width * 0.65)
                tube_prof = np.exp(-0.5 * ((t_idx - c_t) / w_t) ** 2) * env
                contrib = tube_prof[:, None, None]
                target_acc[...] = 1.0 - (1.0 - target_acc) * (1.0 - contrib)
                continue

            if mode == "tip_to_head":
                c = (1.0 - u) * max(0, segs - 1)
                ring_prof = np.exp(-0.5 * ((r_idx - c) / width) ** 2) * env
            elif mode == "center_out":
                mid = max(0, segs - 1) / 2.0
                dist = np.abs(np.abs(r_idx - mid) - u * mid)
                w_c = max(0.5, width * 0.7)
                ring_prof = np.exp(-0.5 * (dist / w_c) ** 2) * env
            else:
                c = u * max(0, segs - 1)
                ring_prof = np.exp(-0.5 * ((r_idx - c) / width) ** 2) * env

            contrib_ring = ring_prof[None, None, :]
            for tube_i in ripple.tubes:
                if 0 <= tube_i < n:
                    target_acc[tube_i] = 1.0 - (1.0 - target_acc[tube_i]) * (
                        1.0 - contrib_ring[0]
                    )

        return r0, r1

    @override
    def render(self) -> None:
        now = time.monotonic()
        dt = min(0.1, max(0.001, now - self._last_time))
        self._last_time = now

        n = max(1, self._n_tubes)
        sides = max(1, self._sides)
        segs = max(1, self._segs)

        self._update_ripples(dt, now)
        self._update_bloom(dt, now)

        # Layer 0: Base with subtle audio breathing
        base_bri = float(self.config.base_brightness)
        pulse = float(self.config.base_pulse)
        if pulse > 0.0:
            pulse_src = str(self.config.base_pulse_source)
            if pulse_src == "low_mids":
                pulse_lvl = self._low_mid
            elif pulse_src == "high_mids":
                pulse_lvl = self._high_mid
            elif pulse_src == "mids":
                pulse_lvl = self._mid
            elif pulse_src == "highs":
                pulse_lvl = self._high
            elif pulse_src == "beat":
                pulse_lvl = self._base_beat_env
            else:
                pulse_lvl = self._low
            base_bri = min(1.0, base_bri * (1.0 + pulse * 1.2 * pulse_lvl))
        self._base_beat_env *= 0.78 ** (dt * 24.0)
        if self._base_beat_env < 1e-3:
            self._base_beat_env = 0.0
        rest = self._base_rgb * base_bri

        grid_rgb = np.broadcast_to(
            rest[None, None, None, :], (n, sides, segs, 3)
        ).copy()

        # Layer 1: Traveling soft Gaussian echo ripples (primary / alternate)
        rip_bri = float(self.config.ripple_brightness)
        if rip_bri > 0.0:
            r0, r1 = self._accumulate_ripples(n, sides, segs)
            w0 = np.clip(r0, 0.0, 1.0)
            w1 = np.clip(r1, 0.0, 1.0)
            w_sum = w0 + w1
            if np.any(w_sum > 0.0):
                w_rip = (
                    np.clip(1.0 - (1.0 - w0) * (1.0 - w1), 0.0, 1.0)[..., None]
                    * rip_bri
                )
                safe_sum = np.maximum(w_sum, 1e-6)[..., None]
                rip_color = (
                    self._ripple_rgb[None, None, None, :] * w0[..., None]
                    + self._ripple_alt_rgb[None, None, None, :] * w1[..., None]
                ) / safe_sum
                grid_rgb = grid_rgb * (1.0 - w_rip) + rip_color * w_rip

        # Layer 2: Slow-attack glowing filament blooms
        bloom_bri = float(self.config.bloom_brightness)
        b_w = np.clip(self._bloom_cur, 0.0, 1.0)
        if bloom_bri > 0.0 and np.any(b_w > 0.0):
            b_w4 = b_w[..., None] * bloom_bri
            grid_rgb = (
                grid_rgb * (1.0 - b_w4)
                + self._bloom_rgb[None, None, None, :] * b_w4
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
            out = np.tile(rest, (self.pixel_count, 1))
            count = min(len(flat_rgb), self.pixel_count)
            out[:count] = flat_rgb[:count]
            self.pixels = np.clip(out, 0.0, 255.0)
