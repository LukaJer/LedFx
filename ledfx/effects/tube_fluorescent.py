import math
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
from ledfx.effects.tube_base import (
    TubeEffectBase,
    is_breakdown_inhibited,
    read_gate_scales,
)


@dataclass
class _Element2Hit:
    """Active hit state for Element 2 overlays."""

    age: float
    travel_dur: float
    tubes: tuple[int, ...]
    side: int
    seg: int
    env: float = 1.0


class TubeFluorescentEffect(AudioReactiveEffect):
    """Stylized & industrial fluorescent tubes with neon wave, sputter strikes, and a 2nd element."""

    NAME = "Tube Fluorescent"
    CATEGORY = "Tube"
    USES_MELBANK_RANGE = False
    RESTART_ON_COLOR_CHANGE: ClassVar[bool] = False

    _MAX_E2_HITS: ClassVar[int] = 8

    class Config(AudioReactiveEffect.Config):
        # Ballast / Neon Wave Layer
        base_color: Color = Field(
            "#0c141a",
            description="Dim ballast glow color when tubes are resting",
        )
        idle_glow: CoercedFloat = Field(
            0.16,
            description="Resting ballast hum brightness",
            ge=0.0,
            le=0.6,
        )
        hum_depth: CoercedFloat = Field(
            0.12,
            description="Subtle 50/60 Hz ballast shimmer depth",
            ge=0.0,
            le=0.5,
        )
        cathode_glow: CoercedFloat = Field(
            0.22,
            description="End-cap cathode filament warmth at idle and during sputters",
            ge=0.0,
            le=1.0,
        )
        base_wave_mode: Literal[
            "flat", "plasma_wave", "breathing_rings", "bar_spin"
        ] = Field(
            "plasma_wave",
            description="Optional reactive neon/plasma wave underneath strikes",
        )
        wave_color: Color = Field(
            "#0ea5e9",
            description="Color of the background neon/plasma wave",
        )
        wave_amount: CoercedFloat = Field(
            0.35,
            description="Intensity of the background neon/plasma wave",
            ge=0.0,
            le=1.0,
        )
        wave_speed: CoercedFloat = Field(
            0.7,
            description="Speed of the background neon/plasma wave",
            ge=0.1,
            le=6.0,
        )
        wave_band: Literal[
            "bass", "low_mids", "high_mids", "mids", "highs", "none"
        ] = Field(
            "bass",
            description="Audio band modulating the background wave",
        )
        # Ignition / Stylized Strike Layer
        tube_color: Color = Field(
            "#cfe8ff",
            description="Primary fluorescent tube color on ignition",
        )
        alt_tube_color: bool = Field(
            False,
            description="Alternate strikes between primary and alternate tube colors",
        )
        tube_alt_color: Color = Field(
            "#a855f7",
            description="Alternate tube strike color when alternating is enabled",
        )
        flicker_mode: Literal[
            "ignition_sputter",
            "single_tube",
            "all_tubes",
            "bar_arc",
            "chase",
            "center_out",
        ] = Field(
            "ignition_sputter",
            description="How ignition strikes select and fire across tubes",
        )
        strike_style: Literal["instant", "ends_meet", "scan_sweep"] = Field(
            "ends_meet",
            description="How plasma travels down the tube on ignition",
        )
        trigger_source: Literal[
            "highs", "low_mids", "high_mids", "mids", "bass", "beat", "any_onset"
        ] = Field(
            "highs",
            description="Audio band or onset that triggers tube ignition flickers",
        )
        sensitivity: CoercedFloat = Field(
            1.1,
            description="Ignition trigger sensitivity",
            ge=0.2,
            le=3.0,
        )
        flicker_rate: CoercedFloat = Field(
            9.0,
            description="Ballast sputter oscillation rate (Hz)",
            ge=4.0,
            le=40.0,
        )
        decay: CoercedFloat = Field(
            0.74,
            description="Afterglow persistence after an ignition strike",
            ge=0.1,
            le=0.96,
        )
        min_gap: CoercedFloat = Field(
            0.22,
            description="Minimum seconds between ignition strikes",
            ge=0.03,
            le=0.8,
        )
        double_strike_chance: CoercedFloat = Field(
            0.3,
            description="Probability of a brief starter blink before full ignition",
            ge=0.0,
            le=1.0,
        )
        dying_ballast: CoercedFloat = Field(
            0.2,
            description="Subtle background sputtering on a random weak tube",
            ge=0.0,
            le=1.0,
        )
        drop_all_tubes: bool = Field(
            True,
            description="Ignite all tubes simultaneously with full arc on detected drops",
        )
        # Sub-Bass Voltage Sag / Surge
        voltage_mode: Literal["sag", "surge"] = Field(
            "sag",
            description="Whether sub-bass browns out (sag) or boosts (surge) the tubes",
        )
        sag_amount: CoercedFloat = Field(
            0.7,
            description="Strength of sub-bass voltage sag or surge",
            ge=0.0,
            le=1.0,
        )
        sag_recovery: CoercedFloat = Field(
            0.65,
            description="Speed of voltage recovery after a sub-bass hit",
            ge=0.1,
            le=1.0,
        )
        # Element 2 — Independent Stylized Overlay
        element_2_enabled: bool = Field(
            True,
            description="Enable independent 2nd element overlay (rings, bars, bolts, or tubes)",
        )
        element_2_shape: Literal["ring", "bar", "bolt", "tube"] = Field(
            "ring",
            description="Geometry of the 2nd element",
        )
        element_2_motion: Literal[
            "pulse", "travel_up", "travel_down", "center_out", "spin", "jump"
        ] = Field(
            "travel_up",
            description="Animation motion for the 2nd element",
        )
        element_2_trigger: Literal[
            "beat", "bass", "low_mids", "high_mids", "mids", "highs", "continuous"
        ] = Field(
            "beat",
            description="Trigger source or continuous mode for the 2nd element",
        )
        element_2_color: Color = Field(
            "#ff2e88",
            description="Color of the 2nd element",
        )
        element_2_brightness: CoercedFloat = Field(
            0.9,
            description="Peak brightness of the 2nd element",
            ge=0.0,
            le=1.0,
        )
        element_2_speed: CoercedFloat = Field(
            1.0,
            description="Travel / spin speed for the 2nd element",
            ge=0.3,
            le=6.0,
        )
        element_2_decay: CoercedFloat = Field(
            0.78,
            description="Decay / persistence of 2nd element hits",
            ge=0.1,
            le=0.96,
        )
        element_2_sensitivity: CoercedFloat = Field(
            1.2,
            description="Audio sensitivity for the 2nd element",
            ge=0.2,
            le=3.0,
        )
        element_2_min_gap: CoercedFloat = Field(
            0.16,
            description="Minimum seconds between 2nd element hits",
            ge=0.05,
            le=1.0,
        )
        element_2_count: CoercedInt = Field(
            2,
            description="Number of rings/bars/bolts/tubes lit per hit",
            ge=1,
            le=6,
        )
        mirror: bool = Field(
            True,
            description="Mirror strikes and elements symmetrically across paired tubes",
        )

    config = TypedConfig(Config)

    def on_activate(self, pixel_count: int) -> None:
        self._n_tubes, self._sides, self._segs = TubeEffectBase._compute_grid(
            pixel_count
        )
        n = max(1, self._n_tubes)
        shape = (n, max(1, self._sides), max(1, self._segs))
        self._strike_env = np.zeros(shape, dtype=np.float64)
        self._strike_color_idx = np.zeros(n, dtype=np.int32)
        self._sputter_timer = np.zeros(n, dtype=np.float64)
        self._arc_env = np.zeros(shape, dtype=np.float64)
        self._strike_age = np.full(n, 1.0, dtype=np.float64)
        self._retrigger_at = np.full(n, -1.0, dtype=np.float64)
        self._chase_idx = 0
        self._color_toggle = 0
        self._dying_tube = 0
        self._dying_next_swap = 0.0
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
        self._sag_env = 0.0
        self._trigger_hit = False
        self._drop_hit = False
        self._e2_trigger_hit = False
        self._last_hit_time = 0.0
        self._e2_last_hit_time = 0.0
        self._e2_hits: list[_Element2Hit] = []
        self._e2_jump_tube = 0
        self._last_time = time.monotonic()
        self._phase = 0.0
        self._wave_phase = 0.0
        self._e2_phase = 0.0
        self._hum_phase = 0.0
        self._e2_cont_env = 0.0
        self._energy_state = "normal"
        self._gate_flash_scale = 1.0
        self._gate_sputter_scale = 1.0
        self._gate_active = False
        self._breakdown_glow = 0.0
        self._last_tube = -1
        self._rng = random.Random()
        self._update_rgb()

    def _update_rgb(self) -> None:
        self._base_rgb = np.array(
            parse_color(self.config.base_color), dtype=np.float64
        )
        self._wave_rgb = np.array(
            parse_color(self.config.wave_color), dtype=np.float64
        )
        self._tube_rgb = np.array(
            parse_color(self.config.tube_color), dtype=np.float64
        )
        self._tube_alt_rgb = np.array(
            parse_color(self.config.tube_alt_color), dtype=np.float64
        )
        # Auto-derive arc highlight & warm cathode end-cap glow from palette colors
        self._arc_rgb = np.clip(
            self._tube_rgb * 0.45 + np.array([255.0, 255.0, 255.0]) * 0.55,
            0.0,
            255.0,
        )
        cathode_src = (
            self._wave_rgb
            if str(self.config.base_wave_mode) != "flat"
            else self._tube_rgb
        )
        self._cathode_rgb = np.clip(
            cathode_src * 0.72 + np.array([255.0, 165.0, 95.0]) * 0.28,
            0.0,
            255.0,
        )
        self._e2_rgb = np.array(
            parse_color(self.config.element_2_color), dtype=np.float64
        )

    @override
    def config_updated(self, config: object) -> None:
        self.mirror = False
        self._update_rgb()

    def _band_hit(
        self,
        src: str,
        sens: float,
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
    ) -> bool:
        if src == "any_onset":
            return onset or vol_beat
        if src == "beat":
            return vol_beat
        if src == "bass":
            thresh = max(0.16 / sens, prev_low_avg * (1.35 / (sens**0.35)))
            return low > thresh
        if src == "low_mids":
            thresh = max(0.16 / sens, prev_low_mid_avg * (1.42 / (sens**0.35)))
            return low_mid > thresh
        if src == "high_mids":
            thresh = max(0.16 / sens, prev_high_mid_avg * (1.42 / (sens**0.35)))
            return high_mid > thresh
        if src == "mids":
            thresh = max(0.16 / sens, prev_mid_avg * (1.42 / (sens**0.35)))
            return mid > thresh
        thresh = max(0.15 / sens, prev_high_avg * (1.40 / (sens**0.35)))
        return high > thresh

    @override
    def audio_data_updated(self, data: object) -> None:
        low = TubeEffectBase._read_band_power(data, "bass", filtered=False)
        low_mid = TubeEffectBase._read_band_power(data, "low_mids", filtered=False)
        high_mid = TubeEffectBase._read_band_power(data, "high_mids", filtered=False)
        mid = TubeEffectBase._read_band_power(data, "mids", filtered=False)
        high = TubeEffectBase._read_band_power(data, "highs", filtered=False)

        self._low = max(low, self._low * 0.80)
        self._low_mid = max(low_mid, self._low_mid * 0.78)
        self._high_mid = max(high_mid, self._high_mid * 0.78)
        self._mid = max(mid, self._mid * 0.78)
        self._high = max(high, self._high * 0.76)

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

        (
            self._gate_flash_scale,
            self._gate_sputter_scale,
            _spark_scale,
            self._breakdown_glow,
            self._gate_active,
        ) = read_gate_scales(data)

        # Sub-bass drives voltage sag / surge
        if low > max(0.18, prev_low_avg * 1.25):
            self._sag_env = min(1.0, max(self._sag_env, min(1.0, low * 1.15)))

        sens = max(0.2, float(self.config.sensitivity))
        t1_src = str(self.config.trigger_source)
        hit = self._band_hit(
            t1_src,
            sens,
            low,
            low_mid,
            high_mid,
            mid,
            high,
            prev_low_avg,
            prev_low_mid_avg,
            prev_high_mid_avg,
            prev_mid_avg,
            prev_high_avg,
            onset,
            vol_beat,
        )
        if cur_state == "breakdown" and not (hit and high > 0.35):
            hit = False
        gate_inhibit = is_breakdown_inhibited(
            self._gate_active, self._breakdown_glow, self._gate_flash_scale
        )
        if t1_src in ("beat", "bass") and gate_inhibit:
            hit = False
        if hit or is_drop:
            self._trigger_hit = True
        if is_drop:
            self._drop_hit = True

        if self.config.element_2_enabled:
            e2_src = str(self.config.element_2_trigger)
            if e2_src != "continuous":
                e2_sens = max(0.2, float(self.config.element_2_sensitivity))
                e2_hit = self._band_hit(
                    e2_src,
                    e2_sens,
                    low,
                    low_mid,
                    high_mid,
                    mid,
                    high,
                    prev_low_avg,
                    prev_low_mid_avg,
                    prev_high_mid_avg,
                    prev_mid_avg,
                    prev_high_avg,
                    onset,
                    vol_beat,
                )
                if cur_state == "breakdown" and e2_src == "beat":
                    e2_hit = False
                if e2_src in ("beat", "bass") and gate_inhibit:
                    e2_hit = False
                if e2_hit or is_drop:
                    self._e2_trigger_hit = True

    def _paired_tubes(self, t_idx: int) -> list[int]:
        n = max(1, self._n_tubes)
        if not self.config.mirror or n <= 1:
            return [t_idx]
        if n == 6:
            return [t_idx % 3, (t_idx % 3) + 3]
        other = n - 1 - t_idx
        if other != t_idx:
            return [t_idx, other]
        return [t_idx]

    def _select_strike_targets(
        self, n: int, mode: str, is_drop: bool
    ) -> list[int]:
        if mode == "all_tubes" or (is_drop and self.config.drop_all_tubes):
            return list(range(n))
        if mode == "chase":
            if self.config.mirror and n > 1:
                half = (n + 1) // 2 if n != 6 else 3
                t = self._chase_idx % half
                self._chase_idx += 1
                return self._paired_tubes(t)
            t = self._chase_idx % n
            self._chase_idx += 1
            return [t]
        if mode == "center_out":
            if n == 6:
                step = self._chase_idx % 2
                self._chase_idx += 1
                return [1, 4] if step == 0 else [0, 2, 3, 5]
            step = self._chase_idx % max(1, (n + 1) // 2)
            self._chase_idx += 1
            mid_l = (n - 1) // 2
            mid_r = n // 2
            targets = {max(0, mid_l - step), min(n - 1, mid_r + step)}
            return sorted(targets)
        pool = [i for i in range(n) if i != self._last_tube] or [0]
        chosen = self._rng.choice(pool)
        self._last_tube = chosen
        return self._paired_tubes(chosen)

    def _spawn_element_2(self, now: float, n: int, sides: int, segs: int) -> None:
        if (now - self._e2_last_hit_time) < float(self.config.element_2_min_gap):
            return
        self._e2_last_hit_time = now
        motion = str(self.config.element_2_motion)
        count = max(1, int(self.config.element_2_count))
        travel_dur = max(
            0.12, 0.85 / max(0.3, float(self.config.element_2_speed))
        )
        if motion == "jump":
            self._e2_jump_tube = (self._e2_jump_tube + 1) % n
            tubes = tuple(self._paired_tubes(self._e2_jump_tube))
        elif str(self.config.element_2_shape) == "tube":
            chosen = self._rng.sample(range(n), min(n, count))
            tubes_set: set[int] = set()
            for t in chosen:
                tubes_set.update(self._paired_tubes(t))
            tubes = tuple(sorted(tubes_set))
        else:
            tubes = tuple(range(n))
        self._e2_hits.append(
            _Element2Hit(
                age=0.0,
                travel_dur=travel_dur,
                tubes=tubes,
                side=self._rng.randrange(sides),
                seg=self._rng.randrange(segs),
                env=1.0,
            )
        )
        if len(self._e2_hits) > self._MAX_E2_HITS:
            self._e2_hits = self._e2_hits[-self._MAX_E2_HITS :]

    def _render_base_wave(
        self, n: int, sides: int, segs: int, sag_factor: float
    ) -> np.ndarray:
        wave_mode = str(self.config.base_wave_mode)
        wave_amt = float(self.config.wave_amount)
        if wave_mode == "flat" or wave_amt <= 0.005:
            return np.zeros((n, sides, segs), dtype=np.float64)

        wband = str(self.config.wave_band)
        if wband == "bass":
            blvl = self._low
        elif wband == "low_mids":
            blvl = self._low_mid
        elif wband == "high_mids":
            blvl = self._high_mid
        elif wband == "mids":
            blvl = self._mid
        elif wband == "highs":
            blvl = self._high
        else:
            blvl = 0.5

        idx = np.arange(n, dtype=np.float64)
        if self.config.mirror and n > 1:
            t_off = (idx % 3.0) if n == 6 else np.abs(idx - (n - 1) / 2.0)
        else:
            t_off = idx
        t_off = t_off[:, None, None] * 0.75

        seg_idx = np.arange(segs, dtype=np.float64)[None, None, :]
        side_idx = np.arange(sides, dtype=np.float64)[None, :, None]
        if wave_mode == "breathing_rings":
            center = (segs - 1) * 0.5
            pat = 0.5 + 0.5 * np.cos(
                np.abs(seg_idx - center) * 1.35 - self._wave_phase + t_off
            )
        elif wave_mode == "bar_spin":
            pat = 0.5 + 0.5 * np.sin(
                side_idx * (math.pi * 0.5) - self._wave_phase + t_off
            )
        else:
            norm_s = seg_idx / max(1.0, float(segs - 1))
            pat = 0.5 + 0.5 * np.sin(
                norm_s * (2.0 * math.pi * 1.25) - self._wave_phase + t_off
            )
        amp = wave_amt * (0.35 + 0.65 * min(1.0, blvl * 1.4)) * sag_factor
        return np.clip(pat * amp, 0.0, 1.0)

    def _render_element_2(
        self, dt: float, n: int, sides: int, segs: int
    ) -> np.ndarray:
        out = np.zeros((n, sides, segs), dtype=np.float64)
        if not self.config.element_2_enabled or float(self.config.element_2_brightness) <= 0.0:
            self._e2_hits.clear()
            return out

        shape = str(self.config.element_2_shape)
        motion = str(self.config.element_2_motion)
        count = max(1, int(self.config.element_2_count))
        e2_bri = float(self.config.element_2_brightness)
        seg_idx = np.arange(segs, dtype=np.float64)
        side_idx = np.arange(sides, dtype=np.float64)

        # Continuous mode (smooth audio-driven motion without discrete triggers)
        if str(self.config.element_2_trigger) == "continuous":
            sens = float(self.config.element_2_sensitivity)
            target_lvl = min(1.0, max(self._low, self._mid, self._high) * sens)
            rate = 6.5 if target_lvl > self._e2_cont_env else 2.2
            self._e2_cont_env += (target_lvl - self._e2_cont_env) * (
                1.0 - math.exp(-rate * dt)
            )
            lvl = self._e2_cont_env
            if shape == "ring":
                pos = (self._e2_phase * 1.8) % max(1.0, float(segs))
                if motion == "travel_down":
                    pos = (segs - 1) - pos
                elif motion == "center_out":
                    c = (segs - 1) * 0.5
                    r = (self._e2_phase * 1.2) % max(1.0, c + 1.0)
                    w = np.exp(-0.5 * ((np.abs(seg_idx - c) - r) / 0.85) ** 2)
                    out[:, :, :] = w[None, None, :] * lvl
                    return np.clip(out * e2_bri, 0.0, 1.0)
                w = np.exp(-0.5 * ((seg_idx - pos) / 0.9) ** 2)
                out[:, :, :] = w[None, None, :] * lvl
            elif shape == "bar":
                s_pos = (self._e2_phase * 1.4) % float(sides)
                d = np.minimum(
                    np.abs(side_idx - s_pos), sides - np.abs(side_idx - s_pos)
                )
                w = np.exp(-0.5 * (d / 0.55) ** 2)
                out[:, :, :] = w[None, :, None] * lvl
            elif shape == "bolt":
                s_pos = (self._e2_phase * 2.4) % max(1.0, float(segs))
                b_side = int(self._e2_phase * 2.0) % sides
                w = np.exp(-0.5 * ((seg_idx - s_pos) / 0.65) ** 2)
                out[:, b_side, :] = w[None, :] * lvl
            else:
                out[:, :, :] = lvl
            return np.clip(out * e2_bri, 0.0, 1.0)

        # Discrete hit-driven overlays: element_2_speed governs travel velocity,
        # element_2_decay governs exponential brightness persistence independently.
        e2_decay = float(self.config.element_2_decay)
        e2_decay_step = e2_decay ** (dt * 24.0)
        is_travel = motion in ("travel_up", "travel_down", "center_out")
        keep: list[_Element2Hit] = []
        for h in self._e2_hits:
            h.age += dt
            h.env *= e2_decay_step
            raw_prog = h.age / max(0.05, h.travel_dur)
            if h.env > 0.015 and h.age < 5.0 and (not is_travel or raw_prog <= 1.35):
                keep.append(h)
        self._e2_hits = keep

        for h in self._e2_hits:
            raw_prog = h.age / max(0.05, h.travel_dur)
            exit_fade = (
                1.0
                if (not is_travel or raw_prog <= 1.0)
                else max(0.0, 1.0 - (raw_prog - 1.0) / 0.35)
            )
            env = max(0.0, min(1.0, h.env)) * exit_fade
            if env <= 0.005:
                continue
            if shape == "ring":
                if motion == "travel_up":
                    pos = raw_prog * max(1, segs - 1)
                    w = np.exp(-0.5 * ((seg_idx - pos) / 0.85) ** 2)
                elif motion == "travel_down":
                    pos = (1.0 - raw_prog) * max(1, segs - 1)
                    w = np.exp(-0.5 * ((seg_idx - pos) / 0.85) ** 2)
                elif motion == "center_out":
                    c = (segs - 1) * 0.5
                    r = raw_prog * max(1.0, c)
                    w = np.exp(-0.5 * ((np.abs(seg_idx - c) - r) / 0.85) ** 2)
                else:
                    w = np.zeros(segs, dtype=np.float64)
                    for k in range(count):
                        idx = (h.seg + k * max(1, segs // count)) % segs
                        w[idx] = 1.0
                for t in h.tubes:
                    out[t, :, :] = np.maximum(out[t, :, :], w[None, :] * env)
            elif shape == "bar":
                if motion == "spin":
                    s_pos = (h.side + raw_prog * sides) % sides
                    d = np.minimum(
                        np.abs(side_idx - s_pos), sides - np.abs(side_idx - s_pos)
                    )
                    sw = np.exp(-0.5 * (d / 0.5) ** 2) * env
                    for t in h.tubes:
                        out[t, :, :] = np.maximum(out[t, :, :], sw[:, None])
                else:
                    for k in range(min(sides, count)):
                        s = (h.side + k) % sides
                        for t in h.tubes:
                            out[t, s, :] = max(float(out[t, s, 0]), env)
            elif shape == "bolt":
                pos = (
                    raw_prog * max(1, segs - 1)
                    if motion in ("travel_up", "center_out")
                    else (1.0 - raw_prog) * max(1, segs - 1)
                    if motion == "travel_down"
                    else float(h.seg)
                )
                s = (h.side + int(raw_prog * sides)) % sides if motion == "spin" else h.side
                w = np.exp(-0.5 * ((seg_idx - pos) / 0.6) ** 2) * env
                for t in h.tubes:
                    out[t, s, :] = np.maximum(out[t, s, :], w)
            else:
                for t in h.tubes:
                    out[t, :, :] = np.maximum(out[t, :, :], env)

        return np.clip(out * e2_bri, 0.0, 1.0)

    @override
    def render(self) -> None:
        now = time.monotonic()
        dt = min(0.1, max(0.001, now - self._last_time))
        self._last_time = now
        self._phase += dt * float(self.config.flicker_rate) * 2.0 * math.pi
        self._wave_phase += dt * float(self.config.wave_speed) * 2.2
        self._e2_phase += dt * float(self.config.element_2_speed) * 2.5
        self._hum_phase += dt * 3.2 * 2.0 * math.pi

        base_decay = float(self.config.decay)
        eff_decay = (
            base_decay ** (1.0 - 0.35 * self._breakdown_glow)
            if self._breakdown_glow > 0.01
            else base_decay
        )
        decay_rate = eff_decay ** (dt * 24.0)
        self._strike_env *= decay_rate
        self._strike_env[self._strike_env < 1e-3] = 0.0

        arc_decay = (eff_decay * 0.72) ** (dt * 24.0)
        self._arc_env *= arc_decay
        self._arc_env[self._arc_env < 1e-3] = 0.0

        self._sputter_timer = np.maximum(0.0, self._sputter_timer - dt)
        self._strike_age += dt

        sag_rec = 1.0 - (0.04 + 0.16 * float(self.config.sag_recovery))
        self._sag_env *= sag_rec ** (dt * 24.0)
        if self._sag_env < 1e-3:
            self._sag_env = 0.0

        n = max(1, self._n_tubes)
        sides = max(1, self._sides)
        segs = max(1, self._segs)

        gate_scale = self._gate_sputter_scale

        # Rotate which tube has a dying ballast every few seconds (inhibited when Breakdown Gate closes)
        dying_amt = float(self.config.dying_ballast) * gate_scale
        if dying_amt > 0.01 and now >= self._dying_next_swap:
            self._dying_tube = self._rng.randrange(n)
            self._dying_next_swap = now + self._rng.uniform(3.0, 7.5)

        # Process queued double-strike second hits
        for t in range(n):
            if 0.0 <= self._retrigger_at[t] <= now:
                self._retrigger_at[t] = -1.0
                self._strike_env[t, :, :] = 1.0
                self._arc_env[t, :, 0] = 1.0
                self._arc_env[t, :, -1] = 1.0
                self._strike_age[t] = 0.0
                self._sputter_timer[t] = 0.14

        if self._trigger_hit:
            self._trigger_hit = False
            is_drop = self._drop_hit
            self._drop_hit = False
            if is_drop or (now - self._last_hit_time) >= float(self.config.min_gap):
                self._last_hit_time = now
                mode = str(self.config.flicker_mode)
                targets = self._select_strike_targets(n, mode, is_drop)
                c_idx = self._color_toggle if self.config.alt_tube_color else 0
                self._color_toggle = 1 - self._color_toggle

                dbl_chance = float(self.config.double_strike_chance) * gate_scale
                shared_side = self._rng.randrange(sides)
                shared_dbl = (
                    not is_drop
                    and dbl_chance > 0.0
                    and self._rng.random() < dbl_chance
                )
                shared_retrig = now + self._rng.uniform(0.07, 0.12)
                for t in targets:
                    self._strike_color_idx[t] = c_idx
                    if mode == "bar_arc" and not is_drop:
                        s = shared_side if self.config.mirror else self._rng.randrange(sides)
                        self._strike_env[t, s, :] = 1.0
                        self._arc_env[t, s, :] = 1.0
                    else:
                        self._strike_env[t, :, :] = 1.0
                        self._arc_env[t, :, 0] = 1.0
                        self._arc_env[t, :, -1] = 1.0
                        self._strike_age[t] = 0.0
                        if mode == "ignition_sputter":
                            self._sputter_timer[t] = 0.14
                        if self.config.mirror:
                            if shared_dbl:
                                self._retrigger_at[t] = shared_retrig
                        elif (
                            not is_drop
                            and dbl_chance > 0.0
                            and self._rng.random() < dbl_chance
                        ):
                            self._retrigger_at[t] = now + self._rng.uniform(0.07, 0.12)

        if self._e2_trigger_hit:
            self._e2_trigger_hit = False
            self._spawn_element_2(now, n, sides, segs)

        # Ballast hum + voltage sag or surge (smooth low-rate breathing instead of harsh high-Hz jitter)
        hum = 1.0 - float(self.config.hum_depth) * 0.5 * (
            1.0 + np.sin(self._hum_phase)
        )
        if str(self.config.voltage_mode) == "surge":
            sag_factor = 1.0 + float(self.config.sag_amount) * 0.75 * self._sag_env
        else:
            sag_factor = max(0.12, 1.0 - float(self.config.sag_amount) * self._sag_env)
        idle_level = float(self.config.idle_glow) * hum * min(1.3, sag_factor)

        grid = np.broadcast_to(
            (self._base_rgb * idle_level)[None, None, None, :],
            (n, sides, segs, 3),
        ).copy()

        # Optional neon/plasma wave layer
        wave_w = self._render_base_wave(n, sides, segs, min(1.3, sag_factor))
        if np.any(wave_w > 0.0):
            ww4 = wave_w[..., None]
            grid = grid * (1.0 - ww4) + self._wave_rgb[None, None, None, :] * ww4

        # Warm cathode end-cap glow
        cathode_lvl = float(self.config.cathode_glow)
        if cathode_lvl > 0.0 and segs >= 2:
            seg_idx = np.arange(segs, dtype=np.float64)
            end_dist = np.minimum(seg_idx, (segs - 1) - seg_idx)
            cathode_shape = np.exp(-1.15 * end_dist)
            sputter_boost = np.where(self._sputter_timer > 0.0, 1.65, 1.0)[:, None]
            cw = np.clip(
                cathode_lvl
                * 0.55
                * sputter_boost
                * cathode_shape[None, :]
                * min(1.3, sag_factor),
                0.0,
                1.0,
            )[:, None, :, None]
            grid = grid * (1.0 - cw) + self._cathode_rgb[None, None, None, :] * cw

        # Dying ballast subtle background sputter
        if dying_amt > 0.01:
            t_d = min(n - 1, self._dying_tube)
            buzz = max(
                0.0,
                float(np.sin(self._phase * 2.1 + 1.3) * np.sin(self._phase * 0.37)),
            )
            if buzz > 0.55:
                dw = min(1.0, (buzz - 0.55) / 0.45 * dying_amt * 0.55)
                grid[t_d, :, 0, :] = (
                    grid[t_d, :, 0, :] * (1.0 - dw) + self._cathode_rgb * dw
                )
                grid[t_d, :, -1, :] = (
                    grid[t_d, :, -1, :] * (1.0 - dw) + self._arc_rgb * (dw * 0.7)
                )

        # Travelling plasma mask for strike_style
        style = str(self.config.strike_style)
        plasma_mask = np.ones((n, 1, segs), dtype=np.float64)
        if style != "instant" and segs > 1:
            seg_idx = np.arange(segs, dtype=np.float64)
            norm_pos = seg_idx / float(segs - 1)
            for t in range(n):
                prog = min(1.0, float(self._strike_age[t]) / 0.09)
                if prog < 1.0:
                    if style == "ends_meet":
                        dist_from_end = 1.0 - np.abs(2.0 * norm_pos - 1.0)
                        plasma_mask[t, 0, :] = np.clip(
                            (prog - dist_from_end * 0.85) / 0.15, 0.0, 1.0
                        )
                    elif style == "scan_sweep":
                        plasma_mask[t, 0, :] = np.clip(
                            (prog - norm_pos * 0.85) / 0.15, 0.0, 1.0
                        )

        # Smooth sputter modulation on active ignition tubes (calmed down when Breakdown Gate closes)
        sputter_gate = np.ones((n, 1, 1), dtype=np.float64)
        sputter_depth = 0.35 * gate_scale
        if sputter_depth > 0.01:
            for t in range(n):
                if self._sputter_timer[t] > 0.0:
                    gate = (1.0 - sputter_depth) + sputter_depth * math.sin(
                        self._phase * 1.1 + t * 1.9
                    )
                    sputter_gate[t, 0, 0] = gate

        strike_w = np.clip(
            self._strike_env * plasma_mask * sputter_gate * sag_factor, 0.0, 1.0
        )[..., None]
        if np.any(strike_w > 0.0):
            tube_cols = np.where(
                self._strike_color_idx[:, None, None, None] == 1,
                self._tube_alt_rgb[None, None, None, :],
                self._tube_rgb[None, None, None, :],
            )
            grid = grid * (1.0 - strike_w) + tube_cols * strike_w

        arc_w = np.clip(self._arc_env * sputter_gate, 0.0, 1.0)[..., None]
        if np.any(arc_w > 0.0):
            grid = grid * (1.0 - arc_w) + self._arc_rgb[None, None, None, :] * arc_w

        # Element 2 overlay
        e2_w = self._render_element_2(dt, n, sides, segs)
        if np.any(e2_w > 0.0):
            e2_w4 = e2_w[..., None]
            grid = grid * (1.0 - e2_w4) + self._e2_rgb[None, None, None, :] * e2_w4

        grid = TubeEffectBase.mirror_tube_sides(
            grid,
            enabled=bool(self.config.mirror),
            n_tubes=self._n_tubes,
            sides=self._sides,
        )
        flat_rgb = grid.reshape(-1, 3)
        if len(flat_rgb) == self.pixel_count:
            self.pixels = np.clip(flat_rgb, 0.0, 255.0)
        else:
            out = np.tile(self._base_rgb * idle_level, (self.pixel_count, 1))
            count = min(len(flat_rgb), self.pixel_count)
            out[:count] = flat_rgb[:count]
            self.pixels = np.clip(out, 0.0, 255.0)
