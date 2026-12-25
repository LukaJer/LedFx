import numpy as np
from pydantic import Field

from ledfx.color import parse_color
from ledfx.configuration.fields import CoercedFloat, Color
from ledfx.configuration.plugin import TypedConfig
from ledfx.effects.audio import AudioReactiveEffect
from ledfx.effects.gradient import GradientEffect


class PowerAudioEffect(AudioReactiveEffect, GradientEffect):
    NAME = "Power"
    CATEGORY = "Classic"
    USES_MELBANK_RANGE = True

    class Config(GradientEffect.Config):
        mirror: bool = Field(True, description="Mirror the effect")
        blur: CoercedFloat = Field(
            0.0, description="Amount to blur the effect", ge=0.0, le=10
        )
        sparks_color: Color = Field("#ffffff", description="Flash on percussive hits")
        bass_decay_rate: CoercedFloat = Field(
            0.05, description="Bass decay rate. Higher -> decays faster.", ge=0, le=1
        )
        sparks_decay_rate: CoercedFloat = Field(
            0.15, description="Sparks decay rate. Higher -> decays faster.", ge=0, le=1
        )

    config = TypedConfig(Config)

    def on_activate(self, pixel_count):
        self.sparks_alpha = np.zeros(pixel_count, dtype=np.float64)
        self.bass_overlay = np.zeros((pixel_count, 3))
        self.bg = np.zeros((pixel_count, 3))
        self.onset = False

    def config_updated(self, config):
        # Create the filters used for the effect
        self._bass_filter = self.create_filter(alpha_decay=0.1, alpha_rise=0.8)
        self.sparks_color = np.asarray(
            parse_color(self.config.sparks_color), dtype=np.float64
        )
        self.sparks_decay_rate = 1 - self.config.sparks_decay_rate
        self.bass_decay_rate = 1 - self.config.bass_decay_rate

    def audio_data_updated(self, data):
        if self.pixel_count <= 0:
            return
        # Fade existing sparks a little
        self.sparks_alpha *= self.sparks_decay_rate
        # Get onset data
        if data.onset():
            # Apply new sparks (at least 1 spark on short <20px virtuals)
            n_sparks = max(1, self.pixel_count // 20)
            sparks = np.random.choice(self.pixel_count, n_sparks)
            self.sparks_alpha[sparks] = 1.0

        # Fade bass overlay a little
        self.bass_overlay *= self.bass_decay_rate
        # Get bass power through filter (sanitize NaN/Inf)
        raw_bass = float(np.max(data.lows_power(filtered=False)))
        if not np.isfinite(raw_bass):
            raw_bass = 0.0
        bass = float(self._bass_filter.update(max(0.0, min(1.0, raw_bass))))
        if not np.isfinite(bass):
            bass = 0.0
        bass = max(0.0, min(1.0, bass))
        # Map it to the length of the overlay and apply it
        bass_idx = max(0, min(self.pixel_count, int(bass * self.pixel_count)))
        if bass_idx > 0:
            self.bass_overlay[:bass_idx] = self.get_gradient_color(bass)

        # Grab the filtered melbank
        r = self.melbank(filtered=True, size=self.pixel_count)
        # Apply the melbank data to the gradient curve
        self.bg = self.apply_gradient(r)

    def render(self):
        if self.pixel_count <= 0:
            return
        base = np.clip(self.bg + self.bass_overlay, 0.0, 255.0)
        alpha = np.clip(self.sparks_alpha, 0.0, 1.0)[:, None]
        self.pixels = base * (1.0 - alpha) + self.sparks_color * alpha
