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


class TubeBreakRelayEffect(AudioReactiveEffect):
    """Breakbeat drum sequencer across tubes: kick outer tubes, snare center slam, hi-hat darts."""

    NAME = "Tube Break Relay"
    CATEGORY = "Tube"
    USES_MELBANK_RANGE = False
    RESTART_ON_COLOR_CHANGE: ClassVar[bool] = False

    class Config(AudioReactiveEffect.Config):
        base_color: Color = Field(
            "#09071a", description="Resting background color between break hits"
        )
        base_brightness: CoercedFloat = Field(
            0.14, description="Resting background brightness", ge=0.0, le=1.0
        )
        base_pulse: CoercedFloat = Field(
            0.0,
            description="Audio-reactive breathing added to the resting background",
            ge=0.0,
            le=1.0,
        )
        base_pulse_source: Literal[
            "bass", "low_mids", "high_mids", "mids", "highs", "beat"
        ] = Field(
            "bass",
            description="Frequency band or beat driving background pulse",
        )
        kick_color: Color = Field(
            "#ff2e88", description="Color for kick hits on outer/bottom tubes"
        )
        snare_color: Color = Field(
            "#f8fafc", description="Color for snare slams on center/inner tubes"
        )
        hat_color: Color = Field(
            "#22d3ee", description="Color for fast hi-hat/ghost-note darts"
        )
        kick_decay: CoercedFloat = Field(
            0.78, description="Afterglow persistence for kick hits", ge=0.2, le=0.95
        )
        snare_decay: CoercedFloat = Field(
            0.68, description="Afterglow persistence for snare slams", ge=0.2, le=0.95
        )
        hat_decay: CoercedFloat = Field(
            0.55, description="Afterglow persistence for hi-hat darts", ge=0.15, le=0.9
        )
        min_kick_gap: CoercedFloat = Field(
            0.16,
            description="Minimum seconds between kick triggers (prevents 174 BPM blur)",
            ge=0.05,
            le=0.5,
        )
        min_snare_gap: CoercedFloat = Field(
            0.18,
            description="Minimum seconds between snare triggers",
            ge=0.05,
            le=0.5,
        )
        hat_min_gap: CoercedFloat = Field(
            0.08,
            description="Minimum seconds between hi-hat darts",
            ge=0.03,
            le=0.4,
        )
        sensitivity: CoercedFloat = Field(
            1.15, description="Overall drum detection sensitivity", ge=0.2, le=3.0
        )
        kick_style: Literal["bottom_half", "full_tube", "rings"] = Field(
            "bottom_half",
            description="Visual shape of kick hits on outer tubes",
        )
        snare_style: Literal["bar_slam", "full_tube", "ring_burst"] = Field(
            "bar_slam",
            description="Visual shape of snare hits on center tubes",
        )
        mirror: bool = Field(
            True, description="Mirror kick and snare hits symmetrically"
        )

    config = TypedConfig(Config)

    def on_activate(self, pixel_count: int) -> None:
        self._n_tubes, self._sides, self._segs = TubeEffectBase._compute_grid(
            pixel_count
        )
        shape = (max(1, self._n_tubes), max(1, self._sides), max(1, self._segs))
        self._kick_env = np.zeros(shape, dtype=np.float64)
        self._snare_env = np.zeros(shape, dtype=np.float64)
        self._hat_env = np.zeros(shape, dtype=np.float64)
        self._low_avg = 0.0
        self._mid_avg = 0.0
        self._high_avg = 0.0
        self._low = 0.0
        self._low_mid = 0.0
        self._high_mid = 0.0
        self._mid = 0.0
        self._high = 0.0
        self._base_beat_env = 0.0
        self._kick_hit = False
        self._snare_hit = False
        self._hat_hit = False
        self._drop_hit = False
        self._energy_state = "normal"
        self._last_kick_t = 0.0
        self._last_snare_t = 0.0
        self._last_hat_t = 0.0
        self._kick_step = 0
        self._last_time = time.monotonic()
        self._rng = random.Random()
        self._base_rgb = np.zeros(3, dtype=np.float64)
        self._kick_rgb = np.zeros(3, dtype=np.float64)
        self._snare_rgb = np.zeros(3, dtype=np.float64)
        self._hat_rgb = np.zeros(3, dtype=np.float64)
        self._sync_colors()

    def _sync_colors(self) -> None:
        self._base_rgb = np.asarray(
            parse_color(self.config.base_color), dtype=np.float64
        )
        self._kick_rgb = np.asarray(
            parse_color(self.config.kick_color), dtype=np.float64
        )
        self._snare_rgb = np.asarray(
            parse_color(self.config.snare_color), dtype=np.float64
        )
        self._hat_rgb = np.asarray(
            parse_color(self.config.hat_color), dtype=np.float64
        )

    @override
    def config_updated(self, config: object) -> None:
        self.mirror = False
        self._sync_colors()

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

        prev_low = self._low_avg
        prev_mid = self._mid_avg
        prev_high = self._high_avg
        self._low_avg = prev_low * 0.86 + low * 0.14
        self._mid_avg = prev_mid * 0.86 + mid * 0.14
        self._high_avg = prev_high * 0.86 + high * 0.14

        sens = max(0.2, float(self.config.sensitivity))
        onset = bool(data.onset())  # type: ignore[attr-defined]
        beat_fn = getattr(data, "volume_beat_now", None)
        vol_beat = bool(beat_fn()) if callable(beat_fn) else False
        if onset or vol_beat:
            self._base_beat_env = 1.0

        es_fn = getattr(data, "energy_state", None)
        prev_state = self._energy_state
        cur_state = str(es_fn()) if callable(es_fn) else "normal"
        self._energy_state = cur_state
        is_drop = cur_state == "drop" and prev_state != "drop"

        if cur_state != "breakdown" and (
            ((onset or vol_beat) and low * sens >= 0.14)
            or (low > max(0.18 / sens, prev_low * (1.36 / (sens**0.3))))
        ):
            self._kick_hit = True
        if mid > max(0.17 / sens, prev_mid * (1.38 / (sens**0.3))):
            self._snare_hit = True
        if high > max(0.15 / sens, prev_high * (1.35 / (sens**0.3))):
            self._hat_hit = True
        if is_drop:
            self._drop_hit = True
            self._kick_hit = True
            self._snare_hit = True

    def _outer_tubes(self, n: int) -> list[int]:
        if n <= 1:
            return [0]
        if n == 6:
            return [0, 2, 3, 5] if self.config.mirror else [self._kick_step % 6]
        return [0, n - 1]

    def _center_tubes(self, n: int) -> list[int]:
        if n <= 1:
            return [0]
        if n == 6:
            return [1, 4]
        mid = n // 2
        return sorted({max(0, mid - 1), mid})

    @override
    def render(self) -> None:
        now = time.monotonic()
        dt = min(0.1, max(0.001, now - self._last_time))
        self._last_time = now

        self._kick_env *= float(self.config.kick_decay) ** (dt * 24.0)
        self._snare_env *= float(self.config.snare_decay) ** (dt * 24.0)
        self._hat_env *= float(self.config.hat_decay) ** (dt * 24.0)
        self._kick_env[self._kick_env < 1e-3] = 0.0
        self._snare_env[self._snare_env < 1e-3] = 0.0
        self._hat_env[self._hat_env < 1e-3] = 0.0

        n = max(1, self._n_tubes)
        sides = max(1, self._sides)
        segs = max(1, self._segs)

        is_drop = self._drop_hit
        self._drop_hit = False

        if self._kick_hit:
            self._kick_hit = False
            if is_drop or (now - self._last_kick_t) >= float(self.config.min_kick_gap):
                self._last_kick_t = now
                self._kick_step += 1
                k_targets = list(range(n)) if is_drop else self._outer_tubes(n)
                k_style = str(self.config.kick_style)
                for t in k_targets:
                    if k_style == "full_tube" or is_drop:
                        self._kick_env[t, :, :] = 1.0
                    elif k_style == "rings":
                        self._kick_env[t, :, : min(2, segs)] = 1.0
                    else:
                        self._kick_env[t, :, : max(1, segs // 2 + 1)] = 1.0

        if self._snare_hit:
            self._snare_hit = False
            if is_drop or (now - self._last_snare_t) >= float(self.config.min_snare_gap):
                self._last_snare_t = now
                style = str(self.config.snare_style)
                s_targets = list(range(n)) if is_drop else self._center_tubes(n)
                for t in s_targets:
                    if style == "bar_slam":
                        s = self._rng.randrange(sides)
                        if n == 2 and not is_drop:
                            # Differentiate from bottom-half kick on 2-tube rigs
                            top_start = segs // 2
                            self._snare_env[t, s, top_start:] = 1.0
                            self._snare_env[t, (s + 2) % sides, top_start:] = 1.0
                        else:
                            self._snare_env[t, s, :] = 1.0
                            self._snare_env[t, (s + 2) % sides, :] = 1.0
                    elif style == "ring_burst":
                        c = segs // 2 if n != 2 else max(segs // 2, segs - 3)
                        self._snare_env[t, :, max(0, c - 1) : min(segs, c + 2)] = 1.0
                    else:
                        if n == 2 and not is_drop:
                            self._snare_env[t, :, segs // 2 :] = 1.0
                        else:
                            self._snare_env[t, :, :] = 1.0

        if self._hat_hit:
            self._hat_hit = False
            if (now - self._last_hat_t) >= float(self.config.hat_min_gap):
                self._last_hat_t = now
                t = self._rng.randrange(n)
                g = self._rng.randrange(segs)
                s = self._rng.randrange(sides)
                s_opp = (s + 2) % sides
                self._hat_env[t, s, g] = 1.0
                self._hat_env[t, s_opp, g] = 1.0
                if self.config.mirror and n == 6:
                    t_pair = (t + 3) % 6
                    self._hat_env[t_pair, s, g] = 1.0
                    self._hat_env[t_pair, s_opp, g] = 1.0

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
            base_bri = min(1.0, base_bri + pulse * pulse_lvl)
        self._base_beat_env *= 0.78 ** (dt * 24.0)
        if self._base_beat_env < 1e-3:
            self._base_beat_env = 0.0
        rest = self._base_rgb * base_bri
        grid = np.broadcast_to(
            rest[None, None, None, :], (n, sides, segs, 3)
        ).copy()

        kw = np.clip(self._kick_env, 0.0, 1.0)[..., None]
        if np.any(kw > 0.0):
            grid = grid * (1.0 - kw) + self._kick_rgb[None, None, None, :] * kw

        sw = np.clip(self._snare_env, 0.0, 1.0)[..., None]
        if np.any(sw > 0.0):
            grid = grid * (1.0 - sw) + self._snare_rgb[None, None, None, :] * sw

        hw = np.clip(self._hat_env, 0.0, 1.0)[..., None]
        if np.any(hw > 0.0):
            grid = grid * (1.0 - hw) + self._hat_rgb[None, None, None, :] * hw

        flat = grid.reshape(-1, 3)
        if len(flat) == self.pixel_count:
            self.pixels = np.clip(flat, 0.0, 255.0)
        else:
            out = np.tile(rest, (self.pixel_count, 1))
            cnt = min(len(flat), self.pixel_count)
            out[:cnt] = flat[:cnt]
            self.pixels = np.clip(out, 0.0, 255.0)
