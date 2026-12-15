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

BandSource = Literal["bass", "low_mids", "high_mids", "highs"]
PulseTrigger = Literal["beat", "bass", "low_mids", "high_mids"]
PulseStyle = Literal["shock_ring", "node_invert", "crest_flare", "phase_kick"]


class TubeInterferenceEffect(AudioReactiveEffect):
    """Detuned standing waves / moire drone across 4x9 tubes with dark-node static grain."""

    NAME = "Tube Interference"
    CATEGORY = "Tube"
    USES_MELBANK_RANGE = False
    RESTART_ON_COLOR_CHANGE: ClassVar[bool] = False

    class Config(AudioReactiveEffect.Config):
        # Resting floor & wave colors
        base_color: Color = Field(
            "#040609", description="Deep resting background floor color"
        )
        base_brightness: CoercedFloat = Field(
            0.08, description="Resting background floor brightness", ge=0.0, le=1.0
        )
        wave_a_color: Color = Field(
            "#475569", description="Primary forward-traveling drone wave color"
        )
        wave_b_color: Color = Field(
            "#c2410c", description="Counter-propagating detuned wave color"
        )
        wave_brightness: CoercedFloat = Field(
            0.92, description="Peak brightness of constructive wave antinodes", ge=0.0, le=1.0
        )

        # Standing wave & moire geometry
        symmetry_mode: Literal["asymmetric", "flow", "opposing", "center_out"] = Field(
            "asymmetric",
            description="Phase layout across tubes (asymmetric prime offsets, continuous flow, opposing halves, or mirrored center-out)",
        )
        speed: CoercedFloat = Field(
            0.55, description="Base wave drift speed", ge=0.05, le=4.0
        )
        detune: CoercedFloat = Field(
            0.22,
            description="Frequency/speed detune between Wave A and Wave B (controls beating & moire drift)",
            ge=0.0,
            le=1.0,
        )
        spatial_freq: CoercedFloat = Field(
            1.35,
            description="Number of wave cycles along each 9-ring tube",
            ge=0.3,
            le=4.0,
        )
        tube_spread: CoercedFloat = Field(
            0.55,
            description="Phase stagger between neighboring tubes",
            ge=0.0,
            le=1.5,
        )
        side_twist: CoercedFloat = Field(
            0.35,
            description="Helical phase offset across the 4 tube sides (0 = flat rings, 1 = full spiral)",
            ge=0.0,
            le=1.0,
        )
        node_contrast: CoercedFloat = Field(
            0.72,
            description="Sharpness of dark cancellation voids between wave crests",
            ge=0.1,
            le=1.0,
        )

        # Audio reactivity (smooth drone push + phase bend)
        bass_push: CoercedFloat = Field(
            0.55,
            description="How strongly bass pressure lifts wave crests and bends drift speed",
            ge=0.0,
            le=1.0,
        )
        phase_band: BandSource = Field(
            "high_mids",
            description="Audio band that smoothly shifts Wave B phase (moves dark nodes)",
        )
        phase_reactivity: CoercedFloat = Field(
            0.55,
            description="Strength of audio-driven phase drift on Wave B",
            ge=0.0,
            le=1.5,
        )
        sensitivity: CoercedFloat = Field(
            1.2, description="Overall audio sensitivity", ge=0.2, le=3.0
        )

        # Beat / bass reactive element
        pulse_enabled: bool = Field(
            True,
            description="Enable beat/bass reactive element cutting through the standing waves",
        )
        pulse_style: PulseStyle = Field(
            "shock_ring",
            description="Visual style of beat/bass element (expanding shock ring, inverted dark-node flash, antinode crest flare, or phase kick jolt)",
        )
        pulse_trigger: PulseTrigger = Field(
            "beat",
            description="Audio trigger for the beat/bass reactive element",
        )
        pulse_color: Color = Field(
            "#f97316",
            description="Color of the beat/bass reactive element",
        )
        pulse_brightness: CoercedFloat = Field(
            0.85,
            description="Peak brightness of the beat/bass reactive element",
            ge=0.0,
            le=1.0,
        )
        pulse_decay: CoercedFloat = Field(
            0.78,
            description="How long each beat/bass hit lingers",
            ge=0.3,
            le=0.95,
        )
        pulse_min_gap: CoercedFloat = Field(
            0.22,
            description="Minimum seconds between beat/bass element triggers",
            ge=0.08,
            le=1.0,
        )

        # Dark-node static grain
        grain_enabled: bool = Field(
            True,
            description="Inject faint metallic static grain inside dark cancellation nodes",
        )
        grain_color: Color = Field(
            "#e2e8f0", description="Color of dark-node static grain"
        )
        grain_trigger: BandSource = Field(
            "highs", description="Audio band driving dark-node static grain"
        )
        grain_amount: CoercedFloat = Field(
            0.55, description="Density & intensity of dark-node grain", ge=0.0, le=1.5
        )
        grain_decay: CoercedFloat = Field(
            0.76, description="Persistence of dark-node grain flecks", ge=0.2, le=0.95
        )
        mirror: bool = Field(
            False, description="Mirror left/right tube order"
        )

    config = TypedConfig(Config)

    def on_activate(self, pixel_count: int) -> None:
        self._n_tubes, self._sides, self._segs = TubeEffectBase._compute_grid(
            pixel_count
        )
        self._last_time = time.monotonic()
        self._phase_a = 0.0
        self._phase_b = 0.0
        self._audio_phase_offset = 0.0
        self._bass_env = 0.0
        self._phase_env = 0.0
        self._grain_env = 0.0
        self._prev_grain_raw = 0.0
        self._raw_bass = 0.0
        self._raw_phase = 0.0
        self._raw_grain = 0.0
        self._raw_pulse = 0.0
        self._prev_pulse_raw = 0.0
        self._pulse_env = 0.0
        self._pulse_ring_pos = 0.0
        self._pulse_phase_jolt = 0.0
        self._last_pulse_ts = 0.0
        self._gate_flash_scale = 1.0
        self._gate_spark_scale = 1.0
        self._grain_grid = np.zeros(
            (self._n_tubes, self._sides, self._segs), dtype=np.float64
        )
        self._rng = np.random.default_rng()
        self._base_rgb = np.zeros(3, dtype=np.float64)
        self._wave_a_rgb = np.zeros(3, dtype=np.float64)
        self._wave_b_rgb = np.zeros(3, dtype=np.float64)
        self._pulse_rgb = np.zeros(3, dtype=np.float64)
        self._grain_rgb = np.zeros(3, dtype=np.float64)
        self._sync_colors()

    def _sync_colors(self) -> None:
        self._base_rgb = np.asarray(
            parse_color(self.config.base_color), dtype=np.float64
        )
        self._wave_a_rgb = np.asarray(
            parse_color(self.config.wave_a_color), dtype=np.float64
        )
        self._wave_b_rgb = np.asarray(
            parse_color(self.config.wave_b_color), dtype=np.float64
        )
        self._pulse_rgb = np.asarray(
            parse_color(self.config.pulse_color), dtype=np.float64
        )
        self._grain_rgb = np.asarray(
            parse_color(self.config.grain_color), dtype=np.float64
        )

    @override
    def config_updated(self, config: object) -> None:
        self.mirror = False
        self._sync_colors()

    @override
    def audio_data_updated(self, data: object) -> None:
        self._raw_bass = TubeEffectBase._read_band_power(data, "bass", filtered=False)
        self._raw_phase = TubeEffectBase._read_band_power(
            data, str(self.config.phase_band), filtered=False
        )
        self._raw_grain = TubeEffectBase._read_band_power(
            data, str(self.config.grain_trigger), filtered=False
        )
        flash_fn = getattr(data, "gate_flash_scale", None)
        self._gate_flash_scale = (
            max(0.0, min(1.0, float(flash_fn()))) if callable(flash_fn) else 1.0
        )
        spark_fn = getattr(data, "gate_spark_scale", None)
        self._gate_spark_scale = (
            max(0.0, min(1.0, float(spark_fn()))) if callable(spark_fn) else 1.0
        )

        # Beat / bass reactive element trigger
        if bool(self.config.pulse_enabled):
            now = time.monotonic()
            min_gap = float(self.config.pulse_min_gap)
            trig = str(self.config.pulse_trigger)
            hit_strength = 0.0
            if trig == "beat":
                beat_fn = getattr(data, "volume_beat_now", None)
                if callable(beat_fn) and bool(beat_fn()):
                    hit_strength = 1.0
            else:
                val = TubeEffectBase._read_band_power(data, trig, filtered=False)
                sens = float(self.config.sensitivity)
                scaled = val * sens
                delta = scaled - self._prev_pulse_raw
                self._prev_pulse_raw = scaled * 0.72 + self._prev_pulse_raw * 0.28
                if scaled > 0.32 and delta > 0.14:
                    hit_strength = min(1.0, 0.55 + delta * 1.4)
            hit_strength *= self._gate_flash_scale
            if hit_strength > 0.08 and (now - self._last_pulse_ts) >= min_gap:
                self._last_pulse_ts = now
                self._pulse_env = max(self._pulse_env, hit_strength)
                self._pulse_ring_pos = 0.0
                if str(self.config.pulse_style) == "phase_kick":
                    self._pulse_phase_jolt = min(
                        math.pi * 1.5, self._pulse_phase_jolt + 1.15 * hit_strength
                    )

    def _tube_phase_offsets(self) -> tuple[np.ndarray, np.ndarray]:
        """Return (offset_a, offset_b) per-tube phase arrays."""
        n = self._n_tubes
        mode = str(self.config.symmetry_mode)
        spread = float(self.config.tube_spread) * math.pi
        idx = np.arange(n, dtype=np.float64)

        if mode == "center_out":
            center = (n - 1) * 0.5
            dist = np.abs(idx - center) / max(1.0, center)
            off_a = dist * spread
            off_b = -dist * spread * 1.15
        elif mode == "opposing":
            half = n * 0.5
            off_a = idx * (spread / max(1.0, n))
            off_b = np.where(idx < half, off_a, -off_a + math.pi)
        elif mode == "asymmetric":
            # Golden-ratio / prime-like spacing so neighboring tubes drift independently
            off_a = (idx * 1.6180339887) * spread
            off_b = ((n - 1 - idx) * 1.2720196495 + 0.7) * spread
        else:  # flow
            off_a = idx * (spread / max(1.0, n - 1)) * 2.0
            off_b = (n - 1 - idx) * (spread / max(1.0, n - 1)) * 2.0

        if bool(self.config.mirror) and n > 1:
            off_a = off_a[::-1]
            off_b = off_b[::-1]
        return off_a, off_b

    @override
    def render(self) -> None:
        now = time.monotonic()
        dt = min(0.1, max(0.001, now - self._last_time))
        self._last_time = now

        sens = float(self.config.sensitivity)
        bass_in = min(1.5, self._raw_bass * sens)
        phase_in = min(1.5, self._raw_phase * sens)
        grain_in = min(1.5, self._raw_grain * sens)

        # Smooth, heavy envelopes (no twitchy frame-to-frame jitter)
        a_bass = 1.0 - math.exp(-dt * (6.0 if bass_in > self._bass_env else 2.2))
        self._bass_env += (bass_in - self._bass_env) * a_bass

        a_phase = 1.0 - math.exp(-dt * (4.5 if phase_in > self._phase_env else 1.8))
        self._phase_env += (phase_in - self._phase_env) * a_phase

        # Advance counter-propagating wave phases
        speed = float(self.config.speed)
        detune = float(self.config.detune)
        bass_push = float(self.config.bass_push)
        speed_mod = 1.0 + bass_push * 0.75 * min(1.0, self._bass_env)

        self._phase_a = (self._phase_a + dt * speed * speed_mod * 2.2) % (2.0 * math.pi * 64.0)
        self._phase_b = (
            self._phase_b - dt * speed * (1.0 + detune * 0.65) * speed_mod * 2.2
        ) % (2.0 * math.pi * 64.0)

        # Smooth audio-driven phase bend on Wave B
        phase_react = float(self.config.phase_reactivity)
        self._audio_phase_offset = (
            self._audio_phase_offset + dt * phase_react * self._phase_env * 2.4
        ) % (2.0 * math.pi * 64.0)

        n, sides, segs = self._n_tubes, self._sides, self._segs
        z = np.linspace(0.0, 1.0, segs, dtype=np.float64)[None, None, :]  # (1, 1, segs)
        s_idx = np.arange(sides, dtype=np.float64)[None, :, None] / max(1, sides)  # (1, sides, 1)
        off_a, off_b = self._tube_phase_offsets()

        freq_a = float(self.config.spatial_freq) * 2.0 * math.pi
        freq_b = freq_a * (1.0 + detune * 0.45)
        twist = float(self.config.side_twist) * 2.0 * math.pi

        # Decay beat/bass pulse envelope & advance shock ring
        pulse_decay_pow = float(self.config.pulse_decay) ** (dt * 60.0)
        self._pulse_env *= pulse_decay_pow
        self._pulse_phase_jolt *= pulse_decay_pow
        if self._pulse_env > 0.005:
            self._pulse_ring_pos = min(1.2, self._pulse_ring_pos + dt * (1.4 + speed * 0.8))

        theta_a = z * freq_a + s_idx * twist + off_a[:, None, None] - self._phase_a
        theta_b = (
            z * freq_b
            - s_idx * twist * 0.75
            + off_b[:, None, None]
            - self._phase_b
            + self._audio_phase_offset
            + self._pulse_phase_jolt
        )

        # Wave A and Wave B in [-1, 1]
        wa = np.sin(theta_a)
        wb = np.sin(theta_b)

        # Constructive interference envelope in [0, 1]; destructive cancellation -> 0.0 (dark void)
        combined = 0.5 * (wa + wb)  # [-1, 1]
        # Half-wave + absolute beating gives distinct dark cancellation nodes
        raw_env = np.clip(np.abs(combined), 0.0, 1.0)
        # Sharpen dark nodes with contrast gamma (1.2 .. 4.2)
        gamma = 1.0 + float(self.config.node_contrast) * 3.2
        wave_env = np.power(raw_env, gamma)

        # Subtle bass lift on crests without washing out dark nodes
        crest_scale = float(self.config.wave_brightness) * (
            (1.0 - 0.35 * bass_push) + 0.55 * bass_push * min(1.2, self._bass_env)
        )
        wave_env = np.clip(wave_env * crest_scale, 0.0, 1.0)

        # Color mix between Wave A and Wave B based on instantaneous wave balance
        mix_b = np.clip(0.5 + 0.5 * (wb - wa) * 0.85, 0.0, 1.0)
        wave_rgb = (
            self._wave_a_rgb[None, None, None, :] * (1.0 - mix_b[..., None])
            + self._wave_b_rgb[None, None, None, :] * mix_b[..., None]
        )

        # Dark-node static grain (spawns only inside dark voids where raw_env < 0.35)
        decay_pow = float(self.config.grain_decay) ** (dt * 60.0)
        self._grain_grid *= decay_pow
        if bool(self.config.grain_enabled) and float(self.config.grain_amount) > 0.0:
            grain_gate = self._gate_spark_scale
            transient = max(0.0, grain_in - self._prev_grain_raw * 0.72)
            self._prev_grain_raw = grain_in
            drive = (grain_in * 0.45 + transient * 1.4) * float(self.config.grain_amount) * grain_gate
            if drive > 0.08:
                dark_mask = raw_env < 0.38
                prob = min(0.28, drive * dt * 5.5)
                hits = (self._rng.random((n, sides, segs)) < prob) & dark_mask
                if np.any(hits):
                    intens = self._rng.uniform(0.45, 1.0, size=(n, sides, segs)) * min(1.0, 0.55 + drive * 0.5)
                    self._grain_grid = np.where(hits, np.maximum(self._grain_grid, intens), self._grain_grid)
        else:
            self._prev_grain_raw = grain_in

        # Compose: resting floor + interference waves + beat/bass element + dark-node grain
        base_floor = self._base_rgb * float(self.config.base_brightness)
        frame = (
            base_floor[None, None, None, :]
            + wave_rgb * wave_env[..., None]
        )

        if bool(self.config.pulse_enabled) and self._pulse_env > 0.01:
            p_bri = float(self.config.pulse_brightness) * self._pulse_env
            p_style = str(self.config.pulse_style)
            if p_style == "shock_ring":
                # Expanding dual-ring shockwave from tube center (z=0.5) outward
                dist = np.abs(z - 0.5) * 2.0  # 0 at center, 1 at ends
                ring_mask = np.exp(-((dist - self._pulse_ring_pos) ** 2) / 0.022)
                p_mask = np.broadcast_to(ring_mask, (n, sides, segs))
                frame = frame + self._pulse_rgb[None, None, None, :] * (p_mask * p_bri)[..., None]
            elif p_style == "node_invert":
                # Negative flash inside the dark cancellation voids
                void_mask = np.power(np.clip(1.0 - raw_env, 0.0, 1.0), 2.2)
                frame = frame + self._pulse_rgb[None, None, None, :] * (void_mask * p_bri)[..., None]
            elif p_style == "crest_flare":
                # Punch bright antinode crests while briefly ducking dim areas
                crest_mask = np.power(raw_env, 1.6)
                frame = frame * (1.0 - 0.35 * self._pulse_env) + (
                    self._pulse_rgb[None, None, None, :] * (crest_mask * p_bri)[..., None]
                )
            else:  # phase_kick
                # Edge glow along moving zero-crossings during phase jolt
                edge_mask = np.exp(-((raw_env - 0.35) ** 2) / 0.025)
                frame = frame + self._pulse_rgb[None, None, None, :] * (edge_mask * p_bri * 0.9)[..., None]

        frame = frame + self._grain_rgb[None, None, None, :] * self._grain_grid[..., None]

        flat = frame.reshape(-1, 3)
        if flat.shape[0] >= self.pixel_count:
            self.pixels = np.clip(flat[: self.pixel_count], 0.0, 255.0)
        else:
            out = np.zeros((self.pixel_count, 3), dtype=np.float64)
            out[: flat.shape[0]] = np.clip(flat, 0.0, 255.0)
            self.pixels = out
