import time
from dataclasses import dataclass
from typing import ClassVar, override

import numpy as np
from pydantic import Field

from ledfx.color import parse_color
from ledfx.configuration.fields import CoercedFloat, CoercedInt, Color
from ledfx.configuration.plugin import TypedConfig
from ledfx.effects.tube_base import TubeEffectBase, decay_factor


@dataclass
class _KickSegment:
    tube: int
    side: int
    pos: float
    seg_len: int
    vel: float
    color: np.ndarray
    alpha: float


class TubeKickStrobeEffect(TubeEffectBase):
    """Dynamic gliding segment flashes on onsets + whole-background flashes on kicks."""

    NAME = "Tube Kick Strobe"
    HIDDEN_KEYS: ClassVar[list[str]] = [
        "speed",
        "reactivity",
        "color_by_intensity",
        "beat_flash",
        "mirror",
    ]

    class Config(TubeEffectBase.Config):
        beat_flash: CoercedFloat = Field(
            0.0, description="Extra brightness pump on beat transients", ge=0.0, le=1.0
        )
        strobe_color: Color = Field(
            "#FFFFFF", description="Primary color for percussive segment/line flashes"
        )
        segment_length: CoercedInt = Field(
            3, description="Max length of each flashing segment (in rings, 1-9)", ge=1, le=9
        )
        drift_speed: CoercedFloat = Field(
            14.0, description="How fast segments glide along the tube (rings/sec)", ge=0.0, le=40.0
        )
        single_side_line: bool = Field(
            True, description="Flash individual tube side lines instead of full 4-side rings"
        )
        strobe_decay: CoercedFloat = Field(
            0.64, description="Segment flash decay (higher = longer tail)", ge=0.1, le=0.96
        )
        bass_decay: CoercedFloat = Field(
            0.66, description="Whole-background kick flash decay (higher = longer tail)", ge=0.1, le=0.96
        )
        kick_cooldown: CoercedFloat = Field(
            0.22, description="Minimum seconds between whole-background kick flashes", ge=0.05, le=1.0
        )
        idle_glow: CoercedFloat = Field(
            0.0, description="Subtle resting background glow between flashes", ge=0.0, le=0.25
        )

    config = TypedConfig(Config)

    @override
    def on_activate(self, pixel_count: int) -> None:
        super().on_activate(pixel_count)
        self._segments: list[_KickSegment] = []
        self._bass_overlay = np.zeros(
            (self._n_tubes, self._sides, self._segs, 3), dtype=np.float64
        )
        self._last_kick_time = 0.0
        self._color_idx = 0.0
        self._volume_beat = False

    @override
    def audio_data_updated(self, data: object) -> None:
        super().audio_data_updated(data)
        vb = getattr(data, "volume_beat_now", None)
        if callable(vb) and vb():
            self._volume_beat = True

    def _spawn_segment(self, base_col: np.ndarray) -> None:
        t = int(np.random.randint(self._n_tubes))
        s = int(np.random.randint(self._sides))
        max_len = min(int(self.config.segment_length), self._segs)
        seg_len = int(np.random.randint(1, max_len + 1))
        pos = float(np.random.randint(max(1, self._segs - seg_len + 1)))
        direction = -1.0 if np.random.random() < 0.5 else 1.0
        vel = direction * float(self.config.drift_speed) * (0.6 + 0.8 * np.random.random())
        self._segments.append(_KickSegment(t, s, pos, seg_len, vel, base_col, 1.0))

    @override
    def render(self) -> None:
        dt = self._dt()
        now = time.monotonic()

        if self._volume_beat:
            self._volume_beat = False
            if now - self._last_kick_time >= float(self.config.kick_cooldown):
                self._last_kick_time = now
                self._color_idx = (self._color_idx + 0.12) % 1.0
                bass_col = np.array(
                    self.get_gradient_color(self._color_idx), dtype=np.float64
                )
                self._bass_overlay[:] = bass_col

        if self._onset:
            self._onset = False
            white_col = np.array(parse_color(self.config.strobe_color), dtype=np.float64)
            grad_col = np.array(
                self.get_gradient_color((self._color_idx + 0.35) % 1.0), dtype=np.float64
            )
            col = white_col if np.random.random() < 0.7 else grad_col
            self._spawn_segment(col)
            if self._low > 0.5 or self._high > 0.45:
                self._spawn_segment(white_col)
            if len(self._segments) > 24:
                self._segments = self._segments[-24:]

        bass_decay = decay_factor(float(self.config.bass_decay), dt)
        seg_decay = decay_factor(float(self.config.strobe_decay), dt)
        self._bass_overlay *= bass_decay

        seg_layer = np.zeros_like(self._bass_overlay)
        kept: list[_KickSegment] = []
        for seg in self._segments:
            seg.alpha *= seg_decay
            if seg.alpha < 0.03:
                continue
            seg.pos += seg.vel * dt
            if seg.pos < 0.0:
                seg.pos = 0.0
                seg.vel = abs(seg.vel)
            elif seg.pos + seg.seg_len > self._segs:
                seg.pos = float(max(0, self._segs - seg.seg_len))
                seg.vel = -abs(seg.vel)
            kept.append(seg)

            i0 = round(seg.pos)
            i1 = min(self._segs, i0 + seg.seg_len)
            if self.config.single_side_line and self._sides > 1:
                seg_layer[seg.tube, seg.side, i0:i1] = np.maximum(
                    seg_layer[seg.tube, seg.side, i0:i1], seg.color * seg.alpha
                )
            else:
                seg_layer[seg.tube, :, i0:i1] = np.maximum(
                    seg_layer[seg.tube, :, i0:i1], seg.color * seg.alpha
                )
        self._segments = kept

        idle = float(self.config.idle_glow)
        if idle > 0.0:
            bg_col = (
                np.array(self.get_gradient_color(self._color_idx), dtype=np.float64)
                * idle
            )
            out = bg_col + self._bass_overlay + seg_layer
        else:
            out = self._bass_overlay + seg_layer

        if self.pixel_count <= 0:
            return
        np.clip(out, 0.0, 255.0, out=out)
        flat_out = out.reshape(-1, 3)
        if len(flat_out) != self.pixel_count:
            resized = np.zeros((self.pixel_count, 3), dtype=np.float64)
            n_copy = min(len(flat_out), self.pixel_count)
            resized[:n_copy] = flat_out[:n_copy]
            self.pixels = resized
        else:
            self.pixels = flat_out
