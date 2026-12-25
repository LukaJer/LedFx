"""Regression tests for Wave 2 (P1b) upstream audio & melbank fixes."""

from types import SimpleNamespace

import aubio
import numpy as np
import pytest
import samplerate

from ledfx.api.utils import PERMITTED_KEYS
from ledfx.configuration.models import AudioConfig, MelbanksConfig
from ledfx.effects.audio import (
    LOW_LATENCY_THRESHOLDS,
    SUPERFLUX_MIN_WINDOW,
    AudioAnalysisSource,
    AudioReactiveEffect,
    create_onset,
    low_latency_on_auto,
    pre_emphasis_filter,
)
from ledfx.effects.melbank import MIC_RATE, Melbank, Melbanks, fill_empty_bands


def test_sinc_medium_preserves_12_5khz_tone() -> None:
    """samplerate-ledfx 0.5.1 sinc_medium stays flat past 12.5 kHz (vs -12 dB for sinc_fastest)."""
    src_rate = 48000
    ratio = MIC_RATE / src_rate
    t = np.arange(src_rate // 2, dtype=np.float32) / src_rate
    tone_1k = np.sin(2.0 * np.pi * 1000.0 * t).astype(np.float32)
    tone_12k5 = np.sin(2.0 * np.pi * 12500.0 * t).astype(np.float32)

    r1 = samplerate.Resampler("sinc_medium", channels=1)
    r2 = samplerate.Resampler("sinc_medium", channels=1)
    out_1k = r1.process(tone_1k, ratio, end_of_input=True)
    out_12k5 = r2.process(tone_12k5, ratio, end_of_input=True)

    # Measure steady-state middle segment RMS ratio.
    mid = slice(len(out_1k) // 4, 3 * len(out_1k) // 4)
    rms_1k = float(np.sqrt(np.mean(out_1k[mid] ** 2)))
    rms_12k5 = float(np.sqrt(np.mean(out_12k5[mid] ** 2)))
    assert rms_12k5 / rms_1k > 0.85


@pytest.mark.parametrize(
    ("coeffs_type", "expected_50hz_db_min", "expected_50hz_db_max"),
    [
        ("matt_mel", -34.0, -30.0),
        ("scott_mel", -34.0, -30.0),
        ("log_bass", -34.0, -30.0),
        ("mel", -10.5, -7.5),
        ("htk", -10.5, -7.5),
        ("triangle", -10.5, -7.5),
        ("bark", -10.5, -7.5),
        ("scott", -10.5, -7.5),
    ],
)
def test_pre_emphasis_filter_curves(
    coeffs_type: str,
    expected_50hz_db_min: float,
    expected_50hz_db_max: float,
) -> None:
    """pre_emphasis_filter keeps log_bass paired with matt_mel and shelves other types at -9 dB."""
    filt = pre_emphasis_filter(coeffs_type)
    n = MIC_RATE
    t = np.arange(n, dtype=np.float32) / MIC_RATE
    tone = np.sin(2.0 * np.pi * 50.0 * t).astype(np.float32)
    out = filt(tone)
    rms_in = float(np.sqrt(np.mean(tone[n // 2 :] ** 2)))
    rms_out = float(np.sqrt(np.mean(out[n // 2 :] ** 2)))
    gain_db = 20.0 * np.log10(rms_out / rms_in)
    assert expected_50hz_db_min <= gain_db <= expected_50hz_db_max


def test_fill_empty_bands_interpolates_and_copies_edges() -> None:
    coeffs = np.array(
        [
            [0.0, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            [0.0, 0.0, 0.0],
            [0.0, 2.0, 0.0],
            [0.0, 0.0, 0.0],
        ],
        dtype=np.float32,
    )
    filled = fill_empty_bands(coeffs)
    assert filled.tolist() == [0, 2, 4]
    np.testing.assert_allclose(coeffs[0], [1.0, 0.0, 0.0])
    np.testing.assert_allclose(coeffs[2], [0.5, 1.0, 0.0])
    np.testing.assert_allclose(coeffs[4], [0.0, 2.0, 0.0])


@pytest.mark.parametrize("coeffs_type", ["mel", "scott", "matt_mel", "log_bass"])
def test_melbank_peak_isolation_099_stays_finite_on_loud_input(
    coeffs_type: str,
) -> None:
    """High peak_isolation (0.99) rescales energy unit instead of overflowing to NaN."""
    audio = SimpleNamespace(_config=AudioConfig(fft_size=4096))
    mb = Melbank(
        audio,
        {
            "samples": 24,
            "min_frequency": 20,
            "max_frequency": 15000,
            "peak_isolation": 0.99,
            "coeffs_type": coeffs_type,
        },
    )
    fd = aubio.cvec(4096)
    fd.norm[:] = 5000.0
    fb = np.zeros(24, dtype=np.float64)
    fbf = np.zeros(24, dtype=np.float64)
    for _ in range(10):
        mb(fd, fb, fbf)
    assert np.all(np.isfinite(fb))
    assert np.all(np.isfinite(fbf))
    assert float(np.max(fb)) > 0.0


def test_melbanks_minimum_volume_tracks_audio_config_live() -> None:
    audio = SimpleNamespace(_config=AudioConfig(min_volume=0.3))
    ledfx = SimpleNamespace(
        config=SimpleNamespace(
            melbank_collection=[],
            melbanks=MelbanksConfig(),
        ),
        dev_enabled=lambda: False,
    )
    mbs = Melbanks(ledfx, audio, MelbanksConfig().model_dump())
    assert mbs.minimum_volume == 0.3
    audio._config = AudioConfig(min_volume=0.1)
    assert mbs.minimum_volume == 0.1


def test_analysis_rebuild_keys_keep_beat_on_min_volume_and_rebuild_on_low_latency() -> None:
    assert "min_volume" not in AudioAnalysisSource._ANALYSIS_REBUILD_KEYS
    assert "onset_low_latency" in AudioAnalysisSource._ANALYSIS_REBUILD_KEYS
    assert "onset_low_latency" in PERMITTED_KEYS["audio"]


def test_create_onset_low_latency_auto_and_superflux() -> None:
    assert low_latency_on_auto("hfc") is True
    assert low_latency_on_auto("superflux") is True
    assert low_latency_on_auto("energy") is False
    assert low_latency_on_auto("wphase") is False

    hfc_auto = create_onset("hfc", "auto", 2048, 500, MIC_RATE)
    assert bool(hfc_auto.get_low_latency()) is True
    assert hfc_auto.get_threshold() == pytest.approx(
        LOW_LATENCY_THRESHOLDS[2048]["hfc"]
    )

    energy_auto = create_onset("energy", "auto", 2048, 500, MIC_RATE)
    assert bool(energy_auto.get_low_latency()) is False

    hfc_off = create_onset("hfc", "off", 2048, 500, MIC_RATE)
    assert bool(hfc_off.get_low_latency()) is False

    sf = create_onset("superflux", "auto", 1024, 500, MIC_RATE)
    assert bool(sf.get_low_latency()) is True
    assert sf.get_threshold() == pytest.approx(
        LOW_LATENCY_THRESHOLDS[SUPERFLUX_MIN_WINDOW]["superflux"]
    )


def test_melbank_min_idx_falls_back_to_top_band() -> None:
    effect = object.__new__(AudioReactiveEffect)
    effect._selected_melbank = 0
    effect._virtual = SimpleNamespace(
        frequency_range=SimpleNamespace(min=13500, max=15000)
    )
    effect.audio = SimpleNamespace(
        melbanks=SimpleNamespace(
            melbank_processors=[
                SimpleNamespace(
                    melbank_frequencies=np.array([64, 500, 3000, 12691])
                )
            ]
        )
    )
    assert effect._melbank_min_idx == 3
