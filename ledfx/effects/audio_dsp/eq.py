"""Pre-emphasis filter and zero-latency 5-band FFT EQ helpers."""

from __future__ import annotations

import math

import aubio
import numpy as np
from numpy.typing import NDArray

from ledfx.configuration.models import AudioConfig
from ledfx.effects.melbank import MIC_RATE

# The shelf's corners in pre_emphasis_filter.
SHELF_ZERO_HZ = 700
SHELF_POLE_HZ = 2000


def pre_emphasis_filter(coeffs_type: str) -> aubio.digital_filter:
    """The filter ahead of the melbanks, which keeps bass, the loudest part of
    most music, from hiding the higher bands.

    matt_mel, scott_mel, and log_bass also scale each band by its width, so
    their narrow low bands read highest and need a stronger cut than the other
    types' do.
    """
    emphasis = aubio.digital_filter(3)
    if coeffs_type in ("matt_mel", "scott_mel", "log_bass"):
        # First-order high-pass: -3 dB at 1972 Hz, 6 dB less per octave below.
        emphasis.set_biquad(0.8268, -1.6536, 0.8268, -1.6536, 0.6536)
    else:
        # First-order shelf: -9 dB in the bass, rising to 0 dB at the top.
        zero = math.exp(-2 * math.pi * SHELF_ZERO_HZ / MIC_RATE)
        pole = math.exp(-2 * math.pi * SHELF_POLE_HZ / MIC_RATE)
        gain = (1 + pole) / (1 + zero)
        emphasis.set_biquad(gain, -gain * zero, 0.0, -pole, 0.0)
    return emphasis


_LOG_EQ_BAND_FREQS = np.log10(
    np.array([60.0, 250.0, 1000.0, 4000.0, 12000.0], dtype=np.float64)
)


def _build_eq_curve(
    config: AudioConfig, *, spec_len: int | None = None
) -> NDArray[np.float32] | None:
    """Precompute a zero-latency FFT magnitude gain curve for the 5-band EQ."""
    if not config.eq_enabled:
        return None
    band_dbs = np.array(
        [
            config.eq_low,
            config.eq_low_mid,
            config.eq_mid,
            config.eq_high_mid,
            config.eq_high,
        ],
        dtype=np.float64,
    )
    if not np.any(band_dbs):
        return None
    if spec_len is not None and spec_len > 1:
        freqs = np.linspace(0.0, MIC_RATE * 0.5, spec_len, dtype=np.float64)
    else:
        freqs = np.fft.rfftfreq(config.fft_size, 1.0 / MIC_RATE)
    log_freqs = np.log10(np.maximum(freqs, 20.0))
    db_curve = np.interp(log_freqs, _LOG_EQ_BAND_FREQS, band_dbs)
    return np.power(10.0, db_curve / 20.0).astype(np.float32)
