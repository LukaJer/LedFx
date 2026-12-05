import random
import time
from typing import ClassVar, Literal, override

import numpy as np
from pydantic import Field

from ledfx.color import parse_color
from ledfx.configuration.fields import CoercedFloat
from ledfx.configuration.plugin import TypedConfig
from ledfx.effects.audio import AudioReactiveEffect
from ledfx.effects.tube_base import TubeEffectBase


class TubeFluorescentEffect(AudioReactiveEffect):
    """Faulty industrial fluorescent ballast with high-hat ignition sputters and sub-bass voltage sag."""

    NAME = "Tube Fluorescent"
    CATEGORY = "Tube"
    USES_MELBANK_RANGE = False
    RESTART_ON_COLOR_CHANGE: ClassVar[bool] = False

    class Config(AudioReactiveEffect.Config):
        # Ballast / Idle Layer
        base_color: str = Field(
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
        # Ignition / Faulty Arc Layer
        tube_color: str = Field(
            "#cfe8ff",
            description="Primary fluorescent tube color on ignition",
        )
        arc_color: str = Field(
            "#ffffff",
            description="Sharp ignition arc / sputter highlight color",
        )
        flicker_mode: Literal[
            "ignition_sputter", "single_tube", "all_tubes", "bar_arc"
        ] = Field(
            "ignition_sputter",
            description="How faulty ignition strikes fire across tubes",
        )
        trigger_source: Literal["highs", "mids", "beat", "any_onset"] = Field(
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
            18.0,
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
            0.09,
            description="Minimum seconds between ignition strikes",
            ge=0.03,
            le=0.8,
        )
        # Sub-Bass Voltage Sag
        sag_amount: CoercedFloat = Field(
            0.7,
            description="How strongly heavy sub-bass dims/browns out the ballast",
            ge=0.0,
            le=1.0,
        )
        sag_recovery: CoercedFloat = Field(
            0.65,
            description="Speed of voltage recovery after a sub-bass hit",
            ge=0.1,
            le=1.0,
        )
        mirror: bool = Field(
            True,
            description="Mirror ignition strikes symmetrically across paired tubes",
        )

    config = TypedConfig(Config)

    def on_activate(self, pixel_count: int) -> None:
        self._n_tubes, self._sides, self._segs = TubeEffectBase._compute_grid(
            pixel_count
        )
        shape = (max(1, self._n_tubes), max(1, self._sides), max(1, self._segs))
        self._strike_env = np.zeros(shape, dtype=np.float64)
        self._sputter_timer = np.zeros(max(1, self._n_tubes), dtype=np.float64)
        self._arc_env = np.zeros(shape, dtype=np.float64)
        self._low = 0.0
        self._mid = 0.0
        self._high = 0.0
        self._low_avg = 0.0
        self._mid_avg = 0.0
        self._high_avg = 0.0
        self._sag_env = 0.0
        self._trigger_hit = False
        self._last_hit_time = 0.0
        self._last_time = time.monotonic()
        self._phase = 0.0
        self._energy_state = "normal"
        self._last_tube = -1
        self._rng = random.Random()
        self._update_rgb()

    def _update_rgb(self) -> None:
        self._base_rgb = np.array(
            parse_color(self.config.base_color), dtype=np.float64
        )
        self._tube_rgb = np.array(
            parse_color(self.config.tube_color), dtype=np.float64
        )
        self._arc_rgb = np.array(
            parse_color(self.config.arc_color), dtype=np.float64
        )

    @override
    def config_updated(self, config: object) -> None:
        self._update_rgb()

    @override
    def audio_data_updated(self, data: object) -> None:
        low = float(np.max(data.lows_power(filtered=False)))  # type: ignore[attr-defined]
        mid = float(np.max(data.mids_power(filtered=False)))  # type: ignore[attr-defined]
        high = float(np.max(data.high_power(filtered=False)))  # type: ignore[attr-defined]

        self._low = max(low, self._low * 0.80)
        self._mid = max(mid, self._mid * 0.78)
        self._high = max(high, self._high * 0.76)

        prev_low_avg = self._low_avg
        prev_mid_avg = self._mid_avg
        prev_high_avg = self._high_avg
        self._low_avg = prev_low_avg * 0.88 + low * 0.12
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

        # Sub-bass drives voltage brownout / sag
        if low > max(0.18, prev_low_avg * 1.25):
            self._sag_env = min(1.0, max(self._sag_env, min(1.0, low * 1.15)))

        sens = max(0.2, float(self.config.sensitivity))
        src = str(self.config.trigger_source)
        hit = False
        if src == "any_onset":
            hit = onset or vol_beat
        elif src == "beat":
            hit = (onset or vol_beat) and ((low * sens >= 0.12) or sens >= 1.0)
        elif src == "mids":
            thresh = max(0.16 / sens, prev_mid_avg * (1.42 / (sens**0.35)))
            hit = mid > thresh
        else:
            thresh = max(0.15 / sens, prev_high_avg * (1.40 / (sens**0.35)))
            hit = high > thresh

        if cur_state == "breakdown" and not (hit and high > 0.35):
            hit = False
        if hit or is_drop:
            self._trigger_hit = True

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

    @override
    def render(self) -> None:
        now = time.monotonic()
        dt = min(0.1, max(0.001, now - self._last_time))
        self._last_time = now
        self._phase += dt * float(self.config.flicker_rate) * 2.0 * np.pi

        decay_rate = float(self.config.decay) ** (dt * 24.0)
        self._strike_env *= decay_rate
        self._strike_env[self._strike_env < 1e-3] = 0.0

        arc_decay = (float(self.config.decay) * 0.72) ** (dt * 24.0)
        self._arc_env *= arc_decay
        self._arc_env[self._arc_env < 1e-3] = 0.0

        self._sputter_timer = np.maximum(0.0, self._sputter_timer - dt)

        sag_rec = 1.0 - (0.04 + 0.16 * float(self.config.sag_recovery))
        self._sag_env *= sag_rec ** (dt * 24.0)
        if self._sag_env < 1e-3:
            self._sag_env = 0.0

        if self._trigger_hit:
            self._trigger_hit = False
            if (now - self._last_hit_time) >= float(self.config.min_gap):
                self._last_hit_time = now
                n = max(1, self._n_tubes)
                sides = max(1, self._sides)
                mode = str(self.config.flicker_mode)

                if mode == "all_tubes":
                    targets = list(range(n))
                else:
                    pool = [i for i in range(n) if i != self._last_tube] or [0]
                    chosen = self._rng.choice(pool)
                    self._last_tube = chosen
                    targets = self._paired_tubes(chosen)

                for t in targets:
                    if mode == "bar_arc":
                        s = self._rng.randrange(sides)
                        self._strike_env[t, s, :] = 1.0
                        self._arc_env[t, s, :] = 1.0
                    else:
                        self._strike_env[t, :, :] = 1.0
                        # End-cap ignition arc bias (cathodes at ends of tube)
                        self._arc_env[t, :, 0] = 1.0
                        self._arc_env[t, :, -1] = 1.0
                        if mode == "ignition_sputter":
                            self._sputter_timer[t] = 0.14

        n = max(1, self._n_tubes)
        sides = max(1, self._sides)
        segs = max(1, self._segs)

        # Ballast hum + voltage brownout sag
        hum = 1.0 - float(self.config.hum_depth) * 0.5 * (
            1.0 + np.sin(self._phase)
        )
        sag_factor = max(0.12, 1.0 - float(self.config.sag_amount) * self._sag_env)
        idle_level = float(self.config.idle_glow) * hum * sag_factor

        grid = np.broadcast_to(
            (self._base_rgb * idle_level)[None, None, None, :],
            (n, sides, segs, 3),
        ).copy()

        # Sputter modulation on active ignition tubes
        sputter_gate = np.ones((n, 1, 1), dtype=np.float64)
        for t in range(n):
            if self._sputter_timer[t] > 0.0:
                gate = 0.25 if np.sin(self._phase * 1.7 + t * 1.9) < 0.0 else 1.0
                sputter_gate[t, 0, 0] = gate

        strike_w = np.clip(self._strike_env * sputter_gate * sag_factor, 0.0, 1.0)[
            ..., None
        ]
        if np.any(strike_w > 0.0):
            grid = grid * (1.0 - strike_w) + self._tube_rgb[None, None, None, :] * strike_w

        arc_w = np.clip(self._arc_env * sputter_gate, 0.0, 1.0)[..., None]
        if np.any(arc_w > 0.0):
            grid = grid * (1.0 - arc_w) + self._arc_rgb[None, None, None, :] * arc_w

        flat_rgb = grid.reshape(-1, 3)
        if len(flat_rgb) == self.pixel_count:
            self.pixels = np.clip(flat_rgb, 0.0, 255.0)
        else:
            out = np.tile(self._base_rgb * idle_level, (self.pixel_count, 1))
            count = min(len(flat_rgb), self.pixel_count)
            out[:count] = flat_rgb[:count]
            self.pixels = np.clip(out, 0.0, 255.0)
