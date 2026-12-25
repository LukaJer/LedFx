import math
import time
from typing import ClassVar, Literal, override

import numpy as np
from pydantic import Field

from ledfx.color import parse_color
from ledfx.configuration.fields import CoercedFloat, Color
from ledfx.configuration.plugin import TypedConfig
from ledfx.effects.audio import AudioReactiveEffect
from ledfx.effects.tube_base import TubeEffectBase


class TubeReeseSwellEffect(AudioReactiveEffect):
    """Sub & Reese bass pressure: smooth low-end core expansion with twisting 4-side bar phase."""

    NAME = "Tube Reese Swell"
    CATEGORY = "Tube"
    USES_MELBANK_RANGE = False
    RESTART_ON_COLOR_CHANGE: ClassVar[bool] = False

    class Config(AudioReactiveEffect.Config):
        base_color: Color = Field(
            "#041418", description="Deep resting sub-floor background color"
        )
        base_brightness: CoercedFloat = Field(
            0.16, description="Resting background brightness", ge=0.0, le=1.0
        )
        sub_color: Color = Field(
            "#0d9488", description="Warm sub-bass core color"
        )
        reese_color: Color = Field(
            "#a3e635", description="Gritty Reese mid-bass crest color"
        )
        swell_brightness: CoercedFloat = Field(
            0.95, description="Peak brightness of the bass swell", ge=0.0, le=1.0
        )
        twist_speed: CoercedFloat = Field(
            0.85,
            description="Rotational twist speed around the 4 tube sides",
            ge=0.05,
            le=5.0,
        )
        twist_depth: CoercedFloat = Field(
            0.55,
            description="Contrast between lit and shadowed sides during bar twist",
            ge=0.0,
            le=1.0,
        )
        sensitivity: CoercedFloat = Field(
            1.35, description="Sub & Reese bass input sensitivity", ge=0.2, le=4.0
        )
        attack_speed: CoercedFloat = Field(
            7.0,
            description="How smoothly the swell rises on bass notes",
            ge=1.0,
            le=20.0,
        )
        release_speed: CoercedFloat = Field(
            2.4,
            description="How smoothly the swell releases between bass phrases",
            ge=0.4,
            le=10.0,
        )
        grit_shimmer: CoercedFloat = Field(
            0.35,
            description="Extra mid-bass harmonic shimmer along tube edges",
            ge=0.0,
            le=1.0,
        )
        spread_mode: Literal["center_out", "bottom_up", "full_tube"] = Field(
            "center_out",
            description="How sub pressure expands along the 9 tube rings",
        )
        mirror: bool = Field(
            True, description="Mirror phase symmetrically across paired tubes"
        )

    config = TypedConfig(Config)

    def on_activate(self, pixel_count: int) -> None:
        self._n_tubes, self._sides, self._segs = TubeEffectBase._compute_grid(
            pixel_count
        )
        self._last_time = time.monotonic()
        self._phase = 0.0
        self._raw_low = 0.0
        self._raw_mid = 0.0
        self._low_floor = 0.0
        self._energy_state = "normal"
        self._sub_env = 0.0
        self._grit_env = 0.0
        self._base_rgb = np.zeros(3, dtype=np.float64)
        self._sub_rgb = np.zeros(3, dtype=np.float64)
        self._reese_rgb = np.zeros(3, dtype=np.float64)
        self._sync_colors()

    def _sync_colors(self) -> None:
        self._base_rgb = np.asarray(
            parse_color(self.config.base_color), dtype=np.float64
        )
        self._sub_rgb = np.asarray(
            parse_color(self.config.sub_color), dtype=np.float64
        )
        self._reese_rgb = np.asarray(
            parse_color(self.config.reese_color), dtype=np.float64
        )

    @override
    def config_updated(self, config: object) -> None:
        self.mirror = False
        self._sync_colors()

    @override
    def audio_data_updated(self, data: object) -> None:
        raw_low = float(np.max(data.lows_power(filtered=False)))  # type: ignore[attr-defined]
        raw_mid = float(np.max(data.mids_power(filtered=False)))  # type: ignore[attr-defined]
        low = raw_low if math.isfinite(raw_low) else 0.0
        mid = raw_mid if math.isfinite(raw_mid) else 0.0
        self._raw_low = max(0.0, min(10.0, low))
        self._raw_mid = max(0.0, min(10.0, mid))
        if not math.isfinite(self._low_floor):
            self._low_floor = 0.0
        self._low_floor = self._low_floor * 0.992 + self._raw_low * 0.008
        es_fn = getattr(data, "energy_state", None)
        self._energy_state = str(es_fn()) if callable(es_fn) else "normal"

    def _tube_offsets(self, n: int) -> np.ndarray:
        idx = np.arange(n, dtype=np.float64)
        if not self.config.mirror or n <= 1:
            return idx * 0.55
        if n == 6:
            return (idx % 3.0) * 0.55
        mid = (n - 1) / 2.0
        return np.abs(idx - mid) * 0.55

    @override
    def render(self) -> None:
        now = time.monotonic()
        dt = min(0.1, max(0.001, now - self._last_time))
        self._last_time = now

        sens = float(self.config.sensitivity)
        stretched_low = max(0.0, self._raw_low - self._low_floor * 0.35)
        sub_target = min(1.0, (stretched_low * sens) ** 0.85)
        grit_target = min(1.0, (self._raw_mid * sens * 0.9) ** 0.9)

        sub_rate = (
            float(self.config.attack_speed)
            if sub_target > self._sub_env
            else float(self.config.release_speed)
        )
        self._sub_env += (sub_target - self._sub_env) * (
            1.0 - math.exp(-sub_rate * dt)
        )
        grit_rate = 9.0 if grit_target > self._grit_env else 3.5
        self._grit_env += (grit_target - self._grit_env) * (
            1.0 - math.exp(-grit_rate * dt)
        )

        # Reese filter-sweep twists faster as mid-bass grit rises
        self._phase += dt * float(self.config.twist_speed) * (
            1.0 + 1.8 * self._grit_env
        )

        n = max(1, self._n_tubes)
        sides = max(1, self._sides)
        segs = max(1, self._segs)

        rest = self._base_rgb * float(self.config.base_brightness)
        grid = np.broadcast_to(
            rest[None, None, None, :], (n, sides, segs, 3)
        ).copy()

        if self.pixel_count <= 0:
            self.pixels = np.zeros((0, 3), dtype=np.float64)
            return

        swell_bri = float(self.config.swell_brightness)
        if swell_bri <= 0.0:
            self.pixels = np.clip(grid.reshape(-1, 3)[: self.pixel_count], 0.0, 255.0)
            return

        seg_idx = np.arange(segs, dtype=np.float64)
        mode = str(self.config.spread_mode)
        if mode == "bottom_up":
            norm_dist = seg_idx / max(1.0, float(segs - 1))
        elif mode == "full_tube":
            norm_dist = np.zeros(segs, dtype=np.float64)
        else:
            c = (segs - 1) * 0.5
            norm_dist = np.abs(seg_idx - c) / max(1.0, c)

        # Thick glowing core expands outward with sub_env
        reach = 0.2 + 0.95 * self._sub_env
        ring_env = np.exp(-0.5 * (norm_dist / max(0.18, reach * 0.55)) ** 2)
        if mode == "full_tube":
            ring_env = 0.72 + 0.28 * np.sin(seg_idx * 0.7 - self._phase * 1.4)

        # Twisting 4-side helical bar phase
        side_idx = np.arange(sides, dtype=np.float64)[None, :, None]
        t_off = self._tube_offsets(n)[:, None, None]
        twist = 0.5 + 0.5 * np.sin(
            self._phase * 2.2
            + side_idx * (math.pi * 0.5)
            + seg_idx[None, None, :] * 0.45
            + t_off
        )
        twist_depth = float(self.config.twist_depth)
        side_mod = (1.0 - twist_depth) + twist_depth * twist

        pressure = (0.12 + 0.88 * self._sub_env) * ring_env[None, None, :] * side_mod
        w = np.clip(pressure * swell_bri, 0.0, 1.0)[..., None]

        # Blend sub_color -> reese_color as mid-bass grit & twist crest rise
        grit_mix = np.clip(
            self._grit_env * float(self.config.grit_shimmer) * (0.45 + 0.55 * twist),
            0.0,
            1.0,
        )[..., None]
        col = (
            self._sub_rgb[None, None, None, :] * (1.0 - grit_mix)
            + self._reese_rgb[None, None, None, :] * grit_mix
        )
        grid = grid * (1.0 - w) + col * w

        flat = grid.reshape(-1, 3)
        if len(flat) == self.pixel_count:
            self.pixels = np.clip(flat, 0.0, 255.0)
        else:
            out = np.tile(rest, (self.pixel_count, 1))
            cnt = min(len(flat), self.pixel_count)
            out[:cnt] = flat[:cnt]
            self.pixels = np.clip(out, 0.0, 255.0)
