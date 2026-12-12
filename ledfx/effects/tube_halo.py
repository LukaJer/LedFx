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


class TubeHaloEffect(AudioReactiveEffect):
    """Smooth 3D orbital 4-bar halo lighting with optional 9-ring curtain and shimmer accents."""

    NAME = "Tube Halo"
    CATEGORY = "Tube"
    USES_MELBANK_RANGE = False
    RESTART_ON_COLOR_CHANGE: ClassVar[bool] = False

    class Config(AudioReactiveEffect.Config):
        # Halo / Bar Layer (Layer 1 — 4-bar 3D orbital lighting)
        halo_mode: Literal[
            "orbit", "breathe_orbit", "opposing_bars", "aurora_curtain"
        ] = Field(
            "orbit",
            description="3D bar light-and-shadow animation style",
        )
        base_color: Color = Field(
            "#141236",
            description="Shadow / back side resting color",
        )
        halo_color: Color = Field(
            "#f59e0b",
            description="Lit front bar highlight color",
        )
        halo_mid_color: Color = Field(
            "#ec4899",
            description="Mid-tone / aurora curtain blend color",
        )
        shadow_floor: CoercedFloat = Field(
            0.22,
            description="Brightness floor on the shadowed side of each tube",
            ge=0.0,
            le=0.8,
        )
        halo_brightness: CoercedFloat = Field(
            0.95,
            description="Peak brightness of the lit halo bar",
            ge=0.0,
            le=1.0,
        )
        halo_softness: CoercedFloat = Field(
            1.2,
            description="Wrap tightness around the 4 sides (lower = wider dreamy wrap)",
            ge=0.4,
            le=3.0,
        )
        speed: CoercedFloat = Field(
            0.30,
            description="Slow orbital rotation speed",
            ge=0.05,
            le=3.0,
        )
        tube_spread: CoercedFloat = Field(
            0.25,
            description="Angular phase offset between tubes",
            ge=0.0,
            le=1.0,
        )
        halo_band: Literal[
            "bass", "low_mids", "high_mids", "mids", "highs", "none"
        ] = Field(
            "mids",
            description="Audio band modulating orbital speed and lift",
        )
        reactivity: CoercedFloat = Field(
            0.45,
            description="Audio reactivity amount on the halo",
            ge=0.0,
            le=1.0,
        )
        # Ring Curtain Layer (Layer 2 — vertical 9-ring depth modulation)
        curtain_enabled: bool = Field(
            True,
            description="Enable vertical 9-ring color curtain / depth shaping",
        )
        curtain_mode: Literal[
            "vertical_fade", "center_glow", "slow_drift", "band_lift"
        ] = Field(
            "slow_drift",
            description="Vertical ring modulation pattern",
        )
        curtain_amount: CoercedFloat = Field(
            0.55,
            description="Blend strength of the vertical ring curtain",
            ge=0.0,
            le=1.0,
        )
        curtain_band: Literal[
            "bass", "low_mids", "high_mids", "mids", "highs"
        ] = Field(
            "bass",
            description="Audio band lifting the vertical ring curtain",
        )
        # Shimmer Accent Layer (Layer 3 — subtle optional ring/bar/tube shimmer)
        shimmer_enabled: bool = Field(
            False,
            description="Enable subtle ring/bar/tube shimmer accents",
        )
        shimmer_color: Color = Field(
            "#a5f3fc",
            description="Color of subtle shimmer accents",
        )
        shimmer_brightness: CoercedFloat = Field(
            0.70,
            description="Peak brightness of shimmer accents",
            ge=0.0,
            le=1.0,
        )
        shimmer_element: Literal["ring", "bar", "tube"] = Field(
            "ring",
            description="Element illuminated by shimmer accents",
        )
        shimmer_band: Literal[
            "highs", "low_mids", "high_mids", "mids", "bass", "beat"
        ] = Field(
            "highs",
            description="Frequency band triggering shimmer accents",
        )
        shimmer_decay: CoercedFloat = Field(
            0.88,
            description="Shimmer tail persistence",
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

        self._phase = 0.0
        self._curtain_phase = 0.0
        self._dir = 1.0
        self._vel_dir = 1.0
        self._last_flip_time = 0.0
        self._flip_pending = False

        self._last_time = time.monotonic()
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

        self._shim_env = np.zeros(shape, dtype=np.float64)
        self._shim_target = np.zeros(shape, dtype=np.float64)
        self._shim_hit = False
        self._last_shim_time = 0.0
        self._last_shim_slot: tuple[int, int] | None = None
        self._rng = random.Random()
        self._update_rgb()

    def _update_rgb(self) -> None:
        self._base_rgb = np.array(parse_color(self.config.base_color), dtype=np.float64)
        self._halo_rgb = np.array(parse_color(self.config.halo_color), dtype=np.float64)
        self._halo_mid_rgb = np.array(
            parse_color(self.config.halo_mid_color), dtype=np.float64
        )
        self._shimmer_rgb = np.array(
            parse_color(self.config.shimmer_color), dtype=np.float64
        )

    @override
    def config_updated(self, config: object) -> None:
        self.mirror = False
        self._update_rgb()

    def _band_level(self, band: str) -> float:
        if band == "bass":
            return self._low
        if band == "low_mids":
            return self._low_mid
        if band == "high_mids":
            return self._high_mid
        if band == "mids":
            return self._mid
        if band == "highs":
            return self._high
        return 0.0

    @staticmethod
    def _eval_shimmer_trigger(
        band: str,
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
        if band == "highs":
            return high > max(0.16, prev_high_avg * 1.45)
        if band == "low_mids":
            return low_mid > max(0.16, prev_low_mid_avg * 1.45)
        if band == "high_mids":
            return high_mid > max(0.16, prev_high_mid_avg * 1.45)
        if band == "mids":
            return mid > max(0.16, prev_mid_avg * 1.45)
        if band == "bass":
            return (low > max(0.16, prev_low_avg * 1.45)) and (
                onset or (low - prev_low_avg) > 0.12
            )
        return onset or vol_beat or is_drop

    @override
    def audio_data_updated(self, data: object) -> None:
        low = TubeEffectBase._read_band_power(data, "bass", filtered=False)
        low_mid = TubeEffectBase._read_band_power(data, "low_mids", filtered=False)
        high_mid = TubeEffectBase._read_band_power(data, "high_mids", filtered=False)
        mid = TubeEffectBase._read_band_power(data, "mids", filtered=False)
        high = TubeEffectBase._read_band_power(data, "highs", filtered=False)

        self._low = max(low, self._low * 0.85)
        self._low_mid = max(low_mid, self._low_mid * 0.85)
        self._high_mid = max(high_mid, self._high_mid * 0.85)
        self._mid = max(mid, self._mid * 0.85)
        self._high = max(high, self._high * 0.85)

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

        strong_onset = is_drop or (onset and low > max(0.25, prev_low_avg * 1.40))
        if strong_onset and str(self.config.halo_mode) == "breathe_orbit":
            self._flip_pending = True

        if self.config.shimmer_enabled and self._eval_shimmer_trigger(
            str(self.config.shimmer_band),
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
            self._shim_hit = True

    def _compute_bar_weights(
        self, n: int, sides: int, dt: float, now: float
    ) -> np.ndarray:
        mode = str(self.config.halo_mode)
        band = str(self.config.halo_band)
        react = float(self.config.reactivity)
        band_lvl = min(1.2, self._band_level(band)) if band != "none" else 0.0

        if mode == "breathe_orbit":
            if self._flip_pending:
                self._flip_pending = False
                if (now - self._last_flip_time) >= 1.5:
                    self._last_flip_time = now
                    self._dir *= -1.0
            self._vel_dir += (self._dir - self._vel_dir) * min(1.0, dt * 3.5)
            speed_mult = 1.0 + react * 1.6 * band_lvl
            dir_vel = self._vel_dir
        else:
            self._flip_pending = False
            self._dir = 1.0
            self._vel_dir += (1.0 - self._vel_dir) * min(1.0, dt * 4.0)
            speed_mult = 1.0 + react * 0.8 * band_lvl
            dir_vel = 1.0

        self._phase += dt * float(self.config.speed) * 1.8 * speed_mult * dir_vel

        side_idx = np.arange(sides, dtype=np.float64)
        side_angle = side_idx * (2.0 * np.pi / max(1, sides))
        tube_off = np.arange(n, dtype=np.float64) * (
            float(self.config.tube_spread) * np.pi
        )

        if mode == "opposing_bars":
            parity = np.where((side_idx % 2) == 0, 1.0, -1.0)[None, :]
            raw = 0.5 + 0.5 * parity * np.cos(self._phase + tube_off[:, None])
        elif mode == "aurora_curtain":
            raw = 0.5 + 0.5 * np.sin(
                self._phase * (1.0 + 0.17 * side_idx[None, :])
                + tube_off[:, None]
                + side_angle[None, :] * 0.7
            )
        else:
            raw = 0.5 + 0.5 * np.cos(
                side_angle[None, :] - self._phase + tube_off[:, None]
            )

        softness = float(self.config.halo_softness)
        bar_w = np.clip(raw, 0.0, 1.0) ** softness

        if band != "none" and react > 0.0:
            lift_scale = 0.35 if mode == "breathe_orbit" else 0.18
            lift = min(0.6, react * band_lvl * lift_scale)
            bar_w = np.clip(bar_w + (1.0 - bar_w) * lift, 0.0, 1.0)

        return bar_w[:, :, None]

    def _three_stop_blend(self, bar_w: np.ndarray) -> np.ndarray:
        shadow_floor = float(self.config.shadow_floor)
        halo_bri = float(self.config.halo_brightness)
        mid_bri = (shadow_floor + halo_bri) * 0.5

        c_low = self._base_rgb * shadow_floor
        c_mid = self._halo_mid_rgb * mid_bri
        c_high = self._halo_rgb * halo_bri

        w = bar_w[..., None]
        t_low = np.clip(w * 2.0, 0.0, 1.0)
        t_high = np.clip((w - 0.5) * 2.0, 0.0, 1.0)

        low_blend = c_low * (1.0 - t_low) + c_mid * t_low
        high_blend = c_mid * (1.0 - t_high) + c_high * t_high
        return np.where(w <= 0.5, low_blend, high_blend)

    def _compute_curtain(self, n: int, segs: int, dt: float) -> np.ndarray:
        mode = str(self.config.curtain_mode)
        c_lvl = min(1.2, self._band_level(str(self.config.curtain_band)))
        react = float(self.config.reactivity)

        z = np.linspace(0.0, 1.0, segs, dtype=np.float64)
        tube_off = np.arange(n, dtype=np.float64) * (
            float(self.config.tube_spread) * np.pi
        )

        if mode == "vertical_fade":
            base_prof = 1.0 - 0.65 * z[None, :]
            env = np.clip(
                base_prof + (1.0 - base_prof) * (react * c_lvl * 0.5),
                0.0,
                1.0,
            )
            env = np.broadcast_to(env, (n, segs))
        elif mode == "center_glow":
            dist = np.abs(z - 0.5) * 2.0
            base_prof = (1.0 - 0.70 * (dist**1.4))[None, :]
            env = np.clip(
                base_prof + (1.0 - base_prof) * (react * c_lvl * 0.55),
                0.0,
                1.0,
            )
            env = np.broadcast_to(env, (n, segs))
        elif mode == "band_lift":
            fill = np.clip(0.25 + c_lvl * (0.45 + 0.55 * react), 0.2, 1.15)
            env = 0.5 + 0.5 * np.tanh((fill - z[None, :]) * 3.5)
            env = np.broadcast_to(env, (n, segs))
        else:
            self._curtain_phase += (
                dt
                * (0.45 * float(self.config.speed) + 0.25)
                * (1.0 + 0.5 * react * c_lvl)
            )
            wave = 0.5 + 0.5 * np.sin(
                z[None, :] * (2.0 * np.pi * 0.75)
                - self._curtain_phase
                + tube_off[:, None] * 0.6
            )
            env = np.clip(0.25 + 0.75 * wave, 0.0, 1.0)

        return env[:, None, :]

    def _pick_shimmer_slot(
        self, element: str, n: int, sides: int, segs: int
    ) -> tuple[int, int]:
        if element == "ring":
            slots = [(t, g) for t in range(n) for g in range(segs)]
        elif element == "bar":
            slots = [(t, s) for t in range(n) for s in range(sides)]
        else:
            slots = [(t, 0) for t in range(n)]

        if len(slots) > 1 and self._last_shim_slot in slots:
            pool = [s for s in slots if s != self._last_shim_slot]
            chosen = self._rng.choice(pool)
        else:
            chosen = self._rng.choice(slots)
        self._last_shim_slot = chosen
        return chosen

    def _trigger_shimmer(self, element: str, n: int, sides: int, segs: int) -> None:
        t_idx, sub_idx = self._pick_shimmer_slot(element, n, sides, segs)
        if element == "ring":
            self._shim_target[t_idx, :, sub_idx] = 1.0
        elif element == "bar":
            self._shim_target[t_idx, sub_idx, :] = 1.0
        else:
            self._shim_target[t_idx, :, :] = 1.0

    def _step_shimmer(self, dt: float) -> None:
        decay = float(self.config.shimmer_decay) ** (dt * 24.0)
        attack = 1.0 - float(np.exp(-dt * 18.0))
        self._shim_env += (self._shim_target - self._shim_env) * attack
        self._shim_target *= decay
        self._shim_target[self._shim_target < 1e-3] = 0.0
        self._shim_env[self._shim_env < 1e-3] = 0.0

    @override
    def render(self) -> None:
        now = time.monotonic()
        dt = min(0.1, max(0.001, now - self._last_time))
        self._last_time = now

        n = max(1, self._n_tubes)
        sides = max(1, self._sides)
        segs = max(1, self._segs)

        bar_w = self._compute_bar_weights(n, sides, dt, now)
        grid_rgb = np.broadcast_to(
            self._three_stop_blend(bar_w), (n, sides, segs, 3)
        ).copy()

        if self.config.curtain_enabled:
            amt = float(self.config.curtain_amount)
            if amt > 0.0:
                curtain_env = self._compute_curtain(n, segs, dt)[..., None]
                shadow_floor = float(self.config.shadow_floor)
                halo_bri = float(self.config.halo_brightness)
                lum_scale = (1.0 - amt * 0.55) + (amt * 0.55) * curtain_env
                curtain_bri = shadow_floor * 0.35 + halo_bri * 0.65
                tint_rgb = self._halo_mid_rgb * curtain_bri
                tint_w = amt * 0.45 * curtain_env
                grid_rgb = (
                    grid_rgb * lum_scale * (1.0 - tint_w)
                    + tint_rgb[None, None, None, :] * tint_w
                )

        if self.config.shimmer_enabled:
            if self._shim_hit:
                self._shim_hit = False
                if (now - self._last_shim_time) >= 0.10:
                    self._last_shim_time = now
                    self._trigger_shimmer(
                        str(self.config.shimmer_element), n, sides, segs
                    )
            self._step_shimmer(dt)
            shim_bri = float(self.config.shimmer_brightness)
            if shim_bri > 0.0 and np.any(self._shim_env > 0.0):
                shim_w = np.clip(self._shim_env, 0.0, 1.0)[..., None] * shim_bri
                grid_rgb = (
                    grid_rgb * (1.0 - shim_w)
                    + self._shimmer_rgb[None, None, None, :] * shim_w
                )
        else:
            self._shim_hit = False
            self._shim_target.fill(0.0)
            self._shim_env.fill(0.0)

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
            fallback = self._base_rgb * float(self.config.shadow_floor)
            out = np.tile(fallback, (self.pixel_count, 1))
            count = min(len(flat_rgb), self.pixel_count)
            out[:count] = flat_rgb[:count]
            self.pixels = np.clip(out, 0.0, 255.0)
