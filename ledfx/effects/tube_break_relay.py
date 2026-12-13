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
            "#ff2e88", description="Color for kick hits"
        )
        kick_brightness: CoercedFloat = Field(
            1.0,
            description="Kick hit brightness (0 mutes kicks)",
            ge=0.0,
            le=1.0,
        )
        kick_placement: Literal[
            "outer", "center", "all", "alternate", "chase", "random"
        ] = Field(
            "outer",
            description="Which tubes fire on kick hits",
        )
        snare_color: Color = Field(
            "#f8fafc", description="Color for snare slams"
        )
        snare_brightness: CoercedFloat = Field(
            1.0,
            description="Snare hit brightness (0 mutes snares)",
            ge=0.0,
            le=1.0,
        )
        snare_placement: Literal[
            "center", "outer", "all", "alternate", "chase", "random"
        ] = Field(
            "center",
            description="Which tubes fire on snare hits",
        )
        hat_color: Color = Field(
            "#22d3ee", description="Color for fast hi-hat/ghost-note darts"
        )
        hat_brightness: CoercedFloat = Field(
            1.0,
            description="Hi-hat brightness (0 mutes hi-hats)",
            ge=0.0,
            le=1.0,
        )
        hat_placement: Literal[
            "random", "symmetric", "outer", "center", "all", "chase"
        ] = Field(
            "random",
            description="Whether hi-hat hits land on random, symmetric, or grouped tubes",
        )
        hat_style: Literal[
            "dart", "ring_flick", "top_spark", "bottom_spark", "streak", "side_flash"
        ] = Field(
            "dart",
            description="Visual shape of hi-hat hits",
        )
        hat_count: CoercedInt = Field(
            1,
            description="Number of hi-hat hits spawned per trigger",
            ge=1,
            le=4,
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
        kick_style: Literal[
            "bottom_half",
            "top_half",
            "full_tube",
            "rings",
            "top_rings",
            "center_band",
            "bar_slam",
        ] = Field(
            "bottom_half",
            description="Visual shape of kick hits",
        )
        snare_style: Literal[
            "bar_slam",
            "full_tube",
            "ring_burst",
            "top_half",
            "bottom_half",
            "cross_slash",
            "end_caps",
        ] = Field(
            "bar_slam",
            description="Visual shape of snare hits",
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
        self._snare_step = 0
        self._hat_step = 0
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

    @staticmethod
    def _mirror_partner(t: int, n: int) -> int:
        if n <= 1:
            return 0
        if n == 6:
            return (t + 3) % 6
        return (n - 1) - t

    def _outer_tubes(self, n: int, step: int) -> list[int]:
        if n <= 1:
            return [0]
        if n == 6:
            return [0, 2, 3, 5] if self.config.mirror else [step % 6]
        return [0, n - 1]

    def _center_tubes(self, n: int) -> list[int]:
        if n <= 1:
            return [0]
        if n == 6:
            return [1, 4]
        mid = n // 2
        return sorted({max(0, mid - 1), mid})

    def _resolve_targets(self, placement: str, n: int, step: int) -> list[int]:
        if n <= 1:
            return [0]
        if placement == "outer":
            return self._outer_tubes(n, step)
        if placement == "center":
            return self._center_tubes(n)
        if placement == "all":
            return list(range(n))
        if placement == "alternate":
            parity = step % 2
            return [i for i in range(n) if i % 2 == parity]
        if placement == "chase":
            if self.config.mirror and n >= 4:
                half = n // 2
                t = step % half
                return sorted({t, self._mirror_partner(t, n)})
            return [step % n]
        # "random"
        t = self._rng.randrange(n)
        if self.config.mirror:
            return sorted({t, self._mirror_partner(t, n)})
        return [t]

    def _paint_kick(
        self, t: int, style: str, sides: int, segs: int, is_drop: bool
    ) -> None:
        if style == "full_tube" or is_drop:
            self._kick_env[t, :, :] = 1.0
        elif style == "top_half":
            self._kick_env[t, :, segs // 2 :] = 1.0
        elif style == "rings":
            self._kick_env[t, :, : min(2, segs)] = 1.0
        elif style == "top_rings":
            self._kick_env[t, :, max(0, segs - 2) :] = 1.0
        elif style == "center_band":
            c = segs // 2
            self._kick_env[t, :, max(0, c - 1) : min(segs, c + 2)] = 1.0
        elif style == "bar_slam":
            s = self._rng.randrange(sides)
            self._kick_env[t, s, :] = 1.0
            self._kick_env[t, (s + 2) % sides, :] = 1.0
        else:  # bottom_half
            self._kick_env[t, :, : max(1, segs // 2 + 1)] = 1.0

    def _paint_snare(
        self,
        t: int,
        style: str,
        n: int,
        sides: int,
        segs: int,
        is_drop: bool,
        use_top_split: bool,
    ) -> None:
        if style == "bar_slam":
            s = self._rng.randrange(sides)
            if use_top_split and not is_drop:
                top_start = segs // 2
                self._snare_env[t, s, top_start:] = 1.0
                self._snare_env[t, (s + 2) % sides, top_start:] = 1.0
            else:
                self._snare_env[t, s, :] = 1.0
                self._snare_env[t, (s + 2) % sides, :] = 1.0
        elif style == "ring_burst":
            c = segs // 2 if n != 2 else max(segs // 2, segs - 3)
            self._snare_env[t, :, max(0, c - 1) : min(segs, c + 2)] = 1.0
        elif style == "top_half":
            self._snare_env[t, :, segs // 2 :] = 1.0
        elif style == "bottom_half":
            self._snare_env[t, :, : max(1, segs // 2 + 1)] = 1.0
        elif style == "cross_slash":
            base_s = self._rng.randrange(sides)
            for g in range(segs):
                s = (base_s + g) % sides
                self._snare_env[t, s, g] = 1.0
                self._snare_env[t, (s + 2) % sides, g] = 1.0
        elif style == "end_caps":
            self._snare_env[t, :, 0] = 1.0
            self._snare_env[t, :, segs - 1] = 1.0
        else:  # full_tube
            if use_top_split and not is_drop:
                self._snare_env[t, :, segs // 2 :] = 1.0
            else:
                self._snare_env[t, :, :] = 1.0

    def _paint_hat(
        self, t: int, style: str, g: int, s: int, sides: int, segs: int
    ) -> None:
        s_opp = (s + 2) % sides
        if style == "ring_flick":
            self._hat_env[t, :, g] = 1.0
        elif style == "top_spark":
            span = min(3, segs)
            top_g = max(0, segs - span) + (g % span)
            self._hat_env[t, s, top_g] = 1.0
            self._hat_env[t, s_opp, top_g] = 1.0
        elif style == "bottom_spark":
            bot_g = g % min(3, segs)
            self._hat_env[t, s, bot_g] = 1.0
            self._hat_env[t, s_opp, bot_g] = 1.0
        elif style == "streak":
            g0 = min(g, max(0, segs - 3))
            g1 = min(segs, g0 + 3)
            self._hat_env[t, s, g0:g1] = 1.0
            self._hat_env[t, s_opp, g0:g1] = 1.0
        elif style == "side_flash":
            self._hat_env[t, s, :] = 1.0
        else:  # dart
            self._hat_env[t, s, g] = 1.0
            self._hat_env[t, s_opp, g] = 1.0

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

        k_bri = float(self.config.kick_brightness)
        s_bri = float(self.config.snare_brightness)
        h_bri = float(self.config.hat_brightness)

        is_drop = self._drop_hit
        self._drop_hit = False

        if self._kick_hit:
            self._kick_hit = False
            if k_bri > 0.0 and (
                is_drop or (now - self._last_kick_t) >= float(self.config.min_kick_gap)
            ):
                self._last_kick_t = now
                self._kick_step += 1
                k_targets = (
                    list(range(n))
                    if is_drop
                    else self._resolve_targets(
                        str(self.config.kick_placement), n, self._kick_step
                    )
                )
                k_style = str(self.config.kick_style)
                for t in k_targets:
                    self._paint_kick(t, k_style, sides, segs, is_drop)

        if self._snare_hit:
            self._snare_hit = False
            if s_bri > 0.0 and (
                is_drop
                or (now - self._last_snare_t) >= float(self.config.min_snare_gap)
            ):
                self._last_snare_t = now
                self._snare_step += 1
                s_placement = str(self.config.snare_placement)
                s_style = str(self.config.snare_style)
                s_targets = (
                    list(range(n))
                    if is_drop
                    else self._resolve_targets(s_placement, n, self._snare_step)
                )
                use_top_split = n == 2 and s_placement == "center"
                for t in s_targets:
                    self._paint_snare(
                        t, s_style, n, sides, segs, is_drop, use_top_split
                    )

        if self._hat_hit:
            self._hat_hit = False
            if h_bri > 0.0 and (now - self._last_hat_t) >= float(
                self.config.hat_min_gap
            ):
                self._last_hat_t = now
                h_placement = str(self.config.hat_placement)
                h_style = str(self.config.hat_style)
                h_count = max(1, int(self.config.hat_count))
                for _ in range(h_count):
                    self._hat_step += 1
                    g = self._rng.randrange(segs)
                    s = self._rng.randrange(sides)
                    if h_placement == "symmetric":
                        t = self._rng.randrange(n)
                        h_targets = sorted({t, self._mirror_partner(t, n)})
                    elif h_placement == "outer":
                        h_targets = self._outer_tubes(n, self._hat_step)
                    elif h_placement == "center":
                        h_targets = self._center_tubes(n)
                    elif h_placement == "all":
                        h_targets = list(range(n))
                    elif h_placement == "chase":
                        h_targets = [self._hat_step % n]
                    else:  # random
                        h_targets = [self._rng.randrange(n)]
                    for t in h_targets:
                        self._paint_hat(t, h_style, g, s, sides, segs)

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

        if k_bri > 0.0:
            kw = np.clip(self._kick_env * k_bri, 0.0, 1.0)[..., None]
            if np.any(kw > 0.0):
                grid = (
                    grid * (1.0 - kw)
                    + self._kick_rgb[None, None, None, :] * kw
                )

        if s_bri > 0.0:
            sw = np.clip(self._snare_env * s_bri, 0.0, 1.0)[..., None]
            if np.any(sw > 0.0):
                grid = (
                    grid * (1.0 - sw)
                    + self._snare_rgb[None, None, None, :] * sw
                )

        if h_bri > 0.0:
            hw = np.clip(self._hat_env * h_bri, 0.0, 1.0)[..., None]
            if np.any(hw > 0.0):
                grid = (
                    grid * (1.0 - hw)
                    + self._hat_rgb[None, None, None, :] * hw
                )

        flat = grid.reshape(-1, 3)
        if len(flat) == self.pixel_count:
            self.pixels = np.clip(flat, 0.0, 255.0)
        else:
            out = np.tile(rest, (self.pixel_count, 1))
            cnt = min(len(flat), self.pixel_count)
            out[:cnt] = flat[:cnt]
            self.pixels = np.clip(out, 0.0, 255.0)
