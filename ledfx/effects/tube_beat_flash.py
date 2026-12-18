import math
import random
import time
from typing import ClassVar, Literal, override

import numpy as np
from pydantic import Field

from ledfx.color import parse_color
from ledfx.configuration.fields import CoercedFloat, CoercedInt, Color
from ledfx.configuration.plugin import TypedConfig
from ledfx.effects.audio import AudioReactiveEffect
from ledfx.effects.tube_base import TubeEffectBase


class TubeBeatFlashEffect(AudioReactiveEffect):
    """Uniform base color across all tubes with up to two beat/band flash element layers."""

    NAME = "Tube Beat Flash"
    CATEGORY = "Tube"
    USES_MELBANK_RANGE = False
    RESTART_ON_COLOR_CHANGE: ClassVar[bool] = False

    class Config(AudioReactiveEffect.Config):
        # Base Layer
        base_color: Color = Field(
            "#1e0b4b", description="Uniform resting color across all tubes"
        )
        base_brightness: CoercedFloat = Field(
            0.45,
            description="Uniform resting brightness between beats",
            ge=0.0,
            le=1.0,
        )
        base_pulse: CoercedFloat = Field(
            0.0,
            description="Audio-reactive breathing amount on the resting base layer",
            ge=0.0,
            le=1.0,
        )
        base_pulse_source: Literal[
            "bass", "low_mids", "high_mids", "mids", "highs", "beat"
        ] = Field(
            "bass",
            description="Frequency band or beat driving the resting base layer pulse",
        )
        base_decay: CoercedFloat = Field(
            0.78,
            description="Base layer pulse decay (higher = slower fade)",
            ge=0.1,
            le=0.98,
        )
        # Flash 1 (Primary)
        flash_color: Color = Field(
            "#ff7b00", description="Primary flash color on Flash 1 hits"
        )
        alt_flash_color: bool = Field(
            False,
            description="Alternate Flash 1 between Flash Color and Alt Color on each hit",
        )
        flash_alt_color: Color = Field(
            "#ff2a85",
            description="Alternate color for Flash 1 when Alt Flash Color is enabled",
        )
        flash_brightness: CoercedFloat = Field(
            1.0,
            description="Peak brightness of Flash 1 elements",
            ge=0.0,
            le=1.0,
        )
        flash_element: Literal["tube", "bar", "ring"] = Field(
            "tube",
            description="Element flashed on Flash 1 hits (tube = whole tube, bar = 9-seg side, ring = 4-side ring)",
        )
        flash_count: CoercedInt = Field(
            1,
            description="Number of Flash 1 elements that flash together on each hit",
            ge=1,
            le=6,
        )
        pick_mode: Literal[
            "random", "sequential", "bounce", "pairs", "alternate_sides"
        ] = Field(
            "random",
            description="Element selection pattern (pairs = Libelle wings, alternate_sides = left/right halves)",
        )
        flash_style: Literal["full", "head_fade", "center_out", "tip_fade"] = Field(
            "full",
            description="Spatial flash shape along each triggered tube/bar",
        )
        trigger_source: Literal[
            "beat", "bass", "low_mids", "high_mids", "mids", "highs", "any_onset"
        ] = Field(
            "beat", description="Frequency / audio trigger source for Flash 1"
        )
        sensitivity: CoercedFloat = Field(
            1.0,
            description="Flash 1 trigger sensitivity (higher catches subtler hits)",
            ge=0.2,
            le=3.0,
        )
        decay: CoercedFloat = Field(
            0.80, description="Flash 1 decay persistence", ge=0.1, le=0.98
        )
        decay_curve: CoercedFloat = Field(
            1.0,
            description="Decay shape (>1 punchier drop, <1 fuller tail)",
            ge=0.4,
            le=3.0,
        )
        attack_hold: CoercedFloat = Field(
            0.0,
            description="Seconds to hold peak flash before decaying",
            ge=0.0,
            le=0.25,
        )
        min_beat_gap: CoercedFloat = Field(
            0.14, description="Minimum seconds between Flash 1 hits", ge=0.04, le=0.8
        )
        beat_skip: CoercedInt = Field(
            1,
            description="Trigger Flash 1 every Nth hit (2 = half-time, 4 = bar)",
            ge=1,
            le=4,
        )
        flash_blend_mode: Literal["overwrite", "additive"] = Field(
            "overwrite",
            description="How Flash 1 blends with the background (overwrite replaces, additive adds light)",
        )
        # Flash 2 (Secondary Layer)
        flash_2_enabled: bool = Field(
            False,
            description="Enable a second independent flash element layer",
        )
        flash_2_color: Color = Field(
            "#00e5ff",
            description="Color for the independent Flash 2 layer",
        )
        flash_2_brightness: CoercedFloat = Field(
            1.0,
            description="Peak brightness of Flash 2 elements",
            ge=0.0,
            le=1.0,
        )
        flash_2_element: Literal["tube", "bar", "ring"] = Field(
            "ring",
            description="Element flashed on Flash 2 hits (tube, 9-seg bar, or 4-side ring)",
        )
        flash_2_trigger: Literal[
            "beat", "bass", "low_mids", "high_mids", "mids", "highs", "any_onset"
        ] = Field(
            "highs",
            description="Frequency / audio trigger source for Flash 2",
        )
        flash_2_count: CoercedInt = Field(
            1,
            description="Number of Flash 2 elements triggered per hit",
            ge=1,
            le=8,
        )
        flash_2_decay: CoercedFloat = Field(
            0.72, description="Decay persistence for Flash 2", ge=0.1, le=0.98
        )
        flash_2_sensitivity: CoercedFloat = Field(
            1.2,
            description="Trigger sensitivity for Flash 2",
            ge=0.2,
            le=3.0,
        )
        flash_2_min_gap: CoercedFloat = Field(
            0.08,
            description="Minimum seconds between Flash 2 hits",
            ge=0.03,
            le=0.8,
        )
        flash_2_blend_mode: Literal["overwrite", "additive"] = Field(
            "overwrite",
            description="How Flash 2 blends with the background (overwrite replaces, additive adds light)",
        )
        # Output
        energy_count_scale: CoercedFloat = Field(
            0.5,
            description="Scale Flash 1 & Flash 2 element count with audio energy (0 = off, 1 = half in breakdown / 2x on drop)",
            ge=0.0,
            le=1.0,
        )
        mirror: bool = Field(
            False,
            description="Mirror output across virtual (splits tubes in half symmetrically)",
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

        self._f1_env = np.zeros(shape, dtype=np.float64)
        self._f1_hold = np.zeros(shape, dtype=np.float64)
        self._f1_color_idx = np.zeros(shape, dtype=np.int64)
        self._f2_env = np.zeros(shape, dtype=np.float64)

        self._last_tubes: list[int] = []
        self._f1_last_slots: list[tuple[int, int]] = []
        self._f2_last_slots: list[tuple[int, int]] = []
        self._seq_cursor = -1
        self._seq_dir = 1
        self._pair_cursor = -1
        self._slot_cursor = -1
        self._slot_dir = 1
        self._side_flag = 0
        self._color_step = 0
        self._beat_counter = 0
        self._last_hit_time = 0.0
        self._f2_last_hit_time = 0.0
        self._last_time = time.monotonic()
        self._trigger_hit = False
        self._f2_trigger_hit = False
        self._low = 0.0
        self._low_mid = 0.0
        self._high_mid = 0.0
        self._mid = 0.0
        self._high = 0.0
        self._base_beat_env = 0.0
        self._base_pulse_env = 0.0
        self._low_avg = 0.0
        self._low_mid_avg = 0.0
        self._high_mid_avg = 0.0
        self._mid_avg = 0.0
        self._high_avg = 0.0
        self._energy_state = "normal"
        self._gate_flash_scale = 1.0
        self._breakdown_glow = 0.0
        self._gate_active = False
        self._rng = random.Random()
        self._update_rgb()

    def _update_rgb(self) -> None:
        self._base_rgb = np.array(
            parse_color(self.config.base_color), dtype=np.float64
        )
        self._flash_rgb = np.array(
            parse_color(self.config.flash_color), dtype=np.float64
        )
        self._flash_alt_rgb = np.array(
            parse_color(self.config.flash_alt_color), dtype=np.float64
        )
        self._flash2_rgb = np.array(
            parse_color(self.config.flash_2_color), dtype=np.float64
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
        if src == "any_onset":
            hit = onset or vol_beat
        elif src == "bass":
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
            # Strict beat trigger: respect AudioAnalysisSource's beat_threshold & BPM Lockout
            hit = vol_beat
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

        scale_fn = getattr(data, "gate_flash_scale", None)
        self._gate_flash_scale = (
            max(0.0, min(1.0, float(scale_fn()))) if callable(scale_fn) else 1.0
        )
        glow_fn = getattr(data, "breakdown_glow", None)
        self._breakdown_glow = (
            max(0.0, min(1.0, float(glow_fn()))) if callable(glow_fn) else 0.0
        )
        gate_fn = getattr(data, "bass_gate_active", None)
        self._gate_active = bool(gate_fn()) if callable(gate_fn) else False

        if vol_beat or is_drop:
            self._base_beat_env = 1.0 if is_drop else self._gate_flash_scale

        src1 = str(self.config.trigger_source)
        inhibit1 = (
            self._gate_active
            and not is_drop
            and src1 in ("beat", "bass", "any_onset")
            and self._breakdown_glow >= 0.65
            and self._gate_flash_scale <= 0.50
        )
        if not inhibit1 and self._eval_trigger(
            src1,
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
            self._trigger_hit = True

        src2 = str(self.config.flash_2_trigger)
        inhibit2 = (
            self._gate_active
            and not is_drop
            and src2 in ("beat", "bass", "any_onset")
            and self._breakdown_glow >= 0.65
            and self._gate_flash_scale <= 0.50
        )
        if self.config.flash_2_enabled and not inhibit2 and self._eval_trigger(
            src2,
            float(self.config.flash_2_sensitivity),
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
            self._f2_trigger_hit = True

    def _scaled_count(self, base_count: int, max_count: int) -> int:
        scale = float(self.config.energy_count_scale)
        mult = 1.0
        if scale > 0.0:
            if self._energy_state == "breakdown":
                mult = 1.0 - 0.5 * scale
            elif self._energy_state == "drop":
                mult = 1.0 + 1.0 * scale
        return max(1, min(round(base_count * mult), max_count))

    def _pick_tubes(self) -> list[int]:
        n = max(1, self._n_tubes)
        count = self._scaled_count(int(self.config.flash_count), n)
        mode = str(self.config.pick_mode)
        picked: list[int] = []

        if mode == "sequential":
            for _ in range(count):
                self._seq_cursor = (self._seq_cursor + 1) % n
                picked.append(self._seq_cursor)
        elif mode == "bounce":
            if n == 1:
                picked = [0]
            else:
                for _ in range(count):
                    if self._seq_cursor < 0:
                        self._seq_cursor = 0
                        self._seq_dir = 1
                    else:
                        nxt = self._seq_cursor + self._seq_dir
                        if nxt >= n:
                            self._seq_dir = -1
                            nxt = n - 2
                        elif nxt < 0:
                            self._seq_dir = 1
                            nxt = 1
                        self._seq_cursor = nxt
                    picked.append(self._seq_cursor)
        elif mode == "pairs":
            if n >= 2 and n % 2 == 0:
                half = n // 2
                pairs = [(i, i + half) for i in range(half)]
            else:
                pairs = [(i, (i + 1) % n) for i in range(0, n, 2)]
            self._pair_cursor = (self._pair_cursor + 1) % max(1, len(pairs))
            picked = list(pairs[self._pair_cursor])
        elif mode == "alternate_sides":
            half = max(1, n // 2)
            self._side_flag = 1 - self._side_flag
            picked = (
                list(range(half))
                if (self._side_flag == 0 or n == 1)
                else list(range(half, n))
            )
        else:
            pool = [i for i in range(n) if i not in self._last_tubes]
            if len(pool) >= count:
                picked = self._rng.sample(pool, count)
            else:
                remainder = [i for i in range(n) if i not in pool]
                picked = list(pool)
                needed = count - len(picked)
                if needed > 0 and remainder:
                    picked.extend(self._rng.sample(remainder, min(needed, len(remainder))))

        self._last_tubes = list(dict.fromkeys(picked))
        return self._last_tubes

    def _element_slots(self, element: str) -> list[tuple[int, int]]:
        n = max(1, self._n_tubes)
        sides = max(1, self._sides)
        segs = max(1, self._segs)
        if element == "bar":
            return [(t, s) for t in range(n) for s in range(sides)]
        if element == "ring":
            return [(t, g) for t in range(n) for g in range(segs)]
        return [(t, 0) for t in range(n)]

    def _pick_random_slots(
        self,
        all_slots: list[tuple[int, int]],
        count: int,
        last_slots: list[tuple[int, int]],
    ) -> list[tuple[int, int]]:
        k = max(1, min(count, len(all_slots)))
        pool = [s for s in all_slots if s not in last_slots]
        if len(pool) >= k:
            return self._rng.sample(pool, k)
        picked = list(pool)
        remainder = [s for s in all_slots if s not in picked]
        needed = k - len(picked)
        if needed > 0 and remainder:
            picked.extend(self._rng.sample(remainder, min(needed, len(remainder))))
        return picked

    def _pick_f1_slots(self, element: str) -> list[tuple[int, int]]:
        if element == "tube":
            return [(t, 0) for t in self._pick_tubes()]

        all_slots = self._element_slots(element)
        total = len(all_slots)
        count = self._scaled_count(int(self.config.flash_count), total)
        mode = str(self.config.pick_mode)
        picked: list[tuple[int, int]] = []

        if mode == "sequential":
            for _ in range(count):
                self._slot_cursor = (self._slot_cursor + 1) % total
                picked.append(all_slots[self._slot_cursor])
        elif mode == "bounce":
            if total == 1:
                picked = [all_slots[0]]
            else:
                for _ in range(count):
                    if self._slot_cursor < 0 or self._slot_cursor >= total:
                        self._slot_cursor = 0
                        self._slot_dir = 1
                    else:
                        nxt = self._slot_cursor + self._slot_dir
                        if nxt >= total:
                            self._slot_dir = -1
                            nxt = total - 2
                        elif nxt < 0:
                            self._slot_dir = 1
                            nxt = 1
                        self._slot_cursor = nxt
                    picked.append(all_slots[self._slot_cursor])
        elif mode == "pairs":
            tubes = self._pick_tubes()
            per_tube = max(1, self._sides if element == "bar" else self._segs)
            sub_idx = self._rng.randrange(per_tube)
            picked = [(t, sub_idx) for t in tubes]
        elif mode == "alternate_sides":
            tubes = self._pick_tubes()
            per_tube = max(1, self._sides if element == "bar" else self._segs)
            picked = [
                (t, sub_idx)
                for t in tubes
                for sub_idx in self._rng.sample(range(per_tube), min(per_tube, count))
            ]
        else:
            picked = self._pick_random_slots(all_slots, count, self._f1_last_slots)

        self._f1_last_slots = list(dict.fromkeys(picked))
        return self._f1_last_slots

    def _apply_element_hit(
        self,
        env: np.ndarray,
        element: str,
        slots: list[tuple[int, int]],
        *,
        hold: np.ndarray | None = None,
        hold_sec: float = 0.0,
        color_arr: np.ndarray | None = None,
        c_idx: int = 0,
    ) -> None:
        n, sides, segs = env.shape
        for t_idx, sub_idx in slots:
            if not (0 <= t_idx < n):
                continue
            if element == "bar":
                if 0 <= sub_idx < sides:
                    env[t_idx, sub_idx, :] = 1.0
                    if hold is not None:
                        hold[t_idx, sub_idx, :] = hold_sec
                    if color_arr is not None:
                        color_arr[t_idx, sub_idx, :] = c_idx
            elif element == "ring":
                if 0 <= sub_idx < segs:
                    env[t_idx, :, sub_idx] = 1.0
                    if hold is not None:
                        hold[t_idx, :, sub_idx] = hold_sec
                    if color_arr is not None:
                        color_arr[t_idx, :, sub_idx] = c_idx
            else:
                env[t_idx, :, :] = 1.0
                if hold is not None:
                    hold[t_idx, :, :] = hold_sec
                if color_arr is not None:
                    color_arr[t_idx, :, :] = c_idx

    def _style_profile(self) -> np.ndarray:
        segs = max(1, self._segs)
        style = str(self.config.flash_style)
        if style == "head_fade":
            return np.linspace(1.0, 0.15, segs, dtype=np.float64)
        if style == "tip_fade":
            return np.linspace(0.15, 1.0, segs, dtype=np.float64)
        if style == "center_out":
            return 1.0 - 0.85 * np.abs(np.linspace(-1.0, 1.0, segs, dtype=np.float64))
        return np.ones(segs, dtype=np.float64)

    @override
    def render(self) -> None:
        now = time.monotonic()
        dt = min(0.1, max(0.001, now - self._last_time))
        self._last_time = now

        glow = float(getattr(self, "_breakdown_glow", 0.0))
        f1_is_mh = str(self.config.trigger_source) in (
            "low_mids",
            "high_mids",
            "mids",
            "highs",
        )
        f2_is_mh = str(self.config.flash_2_trigger) in (
            "low_mids",
            "high_mids",
            "mids",
            "highs",
        )
        f1_rate = dt * 24.0 * (1.0 - 0.55 * glow if f1_is_mh else 1.0)
        f2_rate = dt * 24.0 * (1.0 - 0.55 * glow if f2_is_mh else 1.0)

        f1_decay = float(self.config.decay) ** f1_rate
        holding = self._f1_hold > 0.0
        if np.any(holding):
            self._f1_hold[holding] = np.maximum(0.0, self._f1_hold[holding] - dt)
        decaying = ~holding
        self._f1_env[decaying] *= f1_decay
        self._f1_env[self._f1_env < 1e-3] = 0.0

        f2_decay = float(self.config.flash_2_decay) ** f2_rate
        self._f2_env *= f2_decay
        self._f2_env[self._f2_env < 1e-3] = 0.0

        f1_element = str(self.config.flash_element)
        if self._trigger_hit:
            self._trigger_hit = False
            if (now - self._last_hit_time) >= float(self.config.min_beat_gap):
                self._last_hit_time = now
                self._beat_counter += 1
                skip = max(1, int(self.config.beat_skip))
                if (self._beat_counter % skip) == 0:
                    c_idx = 0
                    if self.config.alt_flash_color:
                        self._color_step = 1 - self._color_step
                        c_idx = self._color_step
                    self._apply_element_hit(
                        self._f1_env,
                        f1_element,
                        self._pick_f1_slots(f1_element),
                        hold=self._f1_hold,
                        hold_sec=float(self.config.attack_hold),
                        color_arr=self._f1_color_idx,
                        c_idx=c_idx,
                    )

        if self._f2_trigger_hit:
            self._f2_trigger_hit = False
            if self.config.flash_2_enabled and (
                now - self._f2_last_hit_time
            ) >= float(self.config.flash_2_min_gap):
                self._f2_last_hit_time = now
                f2_element = str(self.config.flash_2_element)
                f2_all_slots = self._element_slots(f2_element)
                f2_slots = self._pick_random_slots(
                    f2_all_slots,
                    self._scaled_count(
                        int(self.config.flash_2_count), len(f2_all_slots)
                    ),
                    self._f2_last_slots,
                )
                self._f2_last_slots = list(f2_slots)
                self._apply_element_hit(self._f2_env, f2_element, f2_slots)

        base_bri = float(self.config.base_brightness)
        pulse = float(self.config.base_pulse)
        base_decay_factor = float(self.config.base_decay) ** (dt * 24.0)
        if pulse > 0.0:
            pulse_src = str(self.config.base_pulse_source)
            if pulse_src == "beat":
                target_lvl = self._base_beat_env
                attack_tau = 0.025
            else:
                if pulse_src == "low_mids":
                    target_lvl = self._low_mid
                elif pulse_src == "high_mids":
                    target_lvl = self._high_mid
                elif pulse_src == "mids":
                    target_lvl = self._mid
                elif pulse_src == "highs":
                    target_lvl = self._high
                else:
                    target_lvl = self._low
                attack_tau = 0.055
            if target_lvl > self._base_pulse_env:
                attack_alpha = 1.0 - math.exp(-dt / attack_tau)
                self._base_pulse_env += (
                    target_lvl - self._base_pulse_env
                ) * attack_alpha
            else:
                self._base_pulse_env = (
                    self._base_pulse_env * base_decay_factor
                    + target_lvl * (1.0 - base_decay_factor)
                )
            if self._base_pulse_env < 1e-3:
                self._base_pulse_env = 0.0
            base_bri = min(1.0, base_bri + pulse * self._base_pulse_env)
        else:
            self._base_pulse_env = 0.0
        self._base_beat_env *= base_decay_factor
        if self._base_beat_env < 1e-3:
            self._base_beat_env = 0.0
        rest = self._base_rgb * base_bri

        n = max(1, self._n_tubes)
        sides = max(1, self._sides)
        segs = max(1, self._segs)
        grid_rgb = np.broadcast_to(
            rest[None, None, None, :], (n, sides, segs, 3)
        ).copy()

        gate_scale = float(getattr(self, "_gate_flash_scale", 1.0))
        flash1_bri = float(self.config.flash_brightness)
        if str(self.config.trigger_source) in ("beat", "bass", "any_onset"):
            flash1_bri *= gate_scale
        flash2_bri = float(self.config.flash_2_brightness)
        if str(self.config.flash_2_trigger) in ("beat", "bass", "any_onset"):
            flash2_bri *= gate_scale
        curve = float(self.config.decay_curve)
        f1_curve = (
            max(0.7, curve * (1.0 - 0.35 * glow))
            if (f1_is_mh and glow > 0.01)
            else curve
        )
        f2_curve = (
            max(0.7, curve * (1.0 - 0.35 * glow))
            if (f2_is_mh and glow > 0.01)
            else curve
        )

        if flash1_bri > 0.0 and np.any(self._f1_env > 0.0):
            profile = self._style_profile()[None, None, :]
            f1_raw = np.clip(self._f1_env, 0.0, 1.0)
            f1_shaped = np.where(f1_raw > 0.0, f1_raw**f1_curve, 0.0)
            if f1_element != "ring":
                f1_w = np.clip(f1_shaped * profile, 0.0, 1.0)
            else:
                f1_w = f1_shaped
            if np.any(f1_w > 0.0):
                f1_w4 = f1_w[..., None] * flash1_bri
                target1 = np.where(
                    self._f1_color_idx[..., None] == 1,
                    self._flash_alt_rgb[None, None, None, :],
                    self._flash_rgb[None, None, None, :],
                )
                if self.config.flash_blend_mode == "additive":
                    is_dark = np.max(target1, axis=-1, keepdims=True) < 12.0
                    additive = np.clip(grid_rgb + target1 * f1_w4, 0.0, 255.0)
                    over = grid_rgb * (1.0 - f1_w4) + target1 * f1_w4
                    grid_rgb = np.where(is_dark, over, additive)
                else:
                    grid_rgb = grid_rgb * (1.0 - f1_w4) + target1 * f1_w4

        f2_raw = np.clip(self._f2_env, 0.0, 1.0)
        if flash2_bri > 0.0 and np.any(f2_raw > 0.0):
            f2_w = (
                np.where(f2_raw > 0.0, f2_raw**f2_curve, 0.0)[..., None]
                * flash2_bri
            )
            if (
                self.config.flash_2_blend_mode == "additive"
                and float(np.max(self._flash2_rgb)) >= 12.0
            ):
                grid_rgb = np.clip(
                    grid_rgb + self._flash2_rgb[None, None, None, :] * f2_w,
                    0.0,
                    255.0,
                )
            else:
                grid_rgb = (
                    grid_rgb * (1.0 - f2_w)
                    + self._flash2_rgb[None, None, None, :] * f2_w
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
