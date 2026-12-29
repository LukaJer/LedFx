"""Modular audio DSP submodules backing ledfx.effects.audio."""

from ledfx.effects.audio_dsp.band_power import BandPowerMixin
from ledfx.effects.audio_dsp.bpm_beat import TEMPO_RESTART_SILENCE_S, BpmBeatMixin
from ledfx.effects.audio_dsp.breakdown_gate import BreakdownGateMixin
from ledfx.effects.audio_dsp.eq import (
    _LOG_EQ_BAND_FREQS,
    SHELF_POLE_HZ,
    SHELF_ZERO_HZ,
    _build_eq_curve,
    pre_emphasis_filter,
)
from ledfx.effects.audio_dsp.iir_kick import IirKickMixin
from ledfx.effects.audio_dsp.reactive import AudioReactiveEffect

__all__ = [
    "SHELF_POLE_HZ",
    "SHELF_ZERO_HZ",
    "TEMPO_RESTART_SILENCE_S",
    "_LOG_EQ_BAND_FREQS",
    "AudioReactiveEffect",
    "BandPowerMixin",
    "BpmBeatMixin",
    "BreakdownGateMixin",
    "IirKickMixin",
    "_build_eq_curve",
    "pre_emphasis_filter",
]
