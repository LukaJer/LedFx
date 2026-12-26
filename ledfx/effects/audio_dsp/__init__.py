"""Modular audio DSP submodules backing ledfx.effects.audio."""

from ledfx.effects.audio_dsp.band_power import BandPowerMixin
from ledfx.effects.audio_dsp.bpm_beat import BpmBeatMixin, TEMPO_RESTART_SILENCE_S
from ledfx.effects.audio_dsp.breakdown_gate import BreakdownGateMixin
from ledfx.effects.audio_dsp.eq import (
    SHELF_POLE_HZ,
    SHELF_ZERO_HZ,
    _LOG_EQ_BAND_FREQS,
    _build_eq_curve,
    pre_emphasis_filter,
)
from ledfx.effects.audio_dsp.iir_kick import IirKickMixin
from ledfx.effects.audio_dsp.reactive import AudioReactiveEffect

__all__ = [
    "AudioReactiveEffect",
    "BandPowerMixin",
    "BpmBeatMixin",
    "BreakdownGateMixin",
    "IirKickMixin",
    "SHELF_POLE_HZ",
    "SHELF_ZERO_HZ",
    "TEMPO_RESTART_SILENCE_S",
    "_LOG_EQ_BAND_FREQS",
    "_build_eq_curve",
    "pre_emphasis_filter",
]
