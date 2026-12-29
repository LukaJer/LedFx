"""Regression tests for Wave 3 upstream audio/melbank ports:
- a6b854f0 + 7724cb21: tempo_range, tempo_bpm, beat_oscillator_source
- 113f23bb: beat_advance_ms
- 3bbb9d99: tempo_method (incl. beatnn)
- e5eb2e5d: 1024 onset window + ONSET_THRESHOLDS, retired pitch methods, mel/htk labels
- e6a946f2 + 06c03f19: optional PCEN melbank normalisation with max(pcen, gain_path)
"""

from types import SimpleNamespace

import aubio
import numpy as np
import pytest
from pydantic import ValidationError

from ledfx.api.utils import PERMITTED_KEYS
from ledfx.configuration.fields import get_enum_source
from ledfx.configuration.models import AudioConfig, MelbanksConfig, replace_model
from ledfx.effects.audio import (
    ONSET_THRESHOLDS,
    ONSET_WINDOW,
    AudioAnalysisSource,
    apply_tempo_prior,
    create_onset,
    onset_window,
    tempo_methods,
    tempo_prior_bpm,
)
from ledfx.effects.melbank import MIC_RATE, Melbank, Melbanks


def test_wave3_permitted_keys():
    for key in (
        "tempo_method",
        "tempo_range",
        "tempo_bpm",
        "beat_oscillator_source",
        "beat_advance_ms",
    ):
        assert key in PERMITTED_KEYS["audio"]
    for key in ("normalization", "pcen_time_constant"):
        assert key in PERMITTED_KEYS["melbanks"]


def test_tempo_config_defaults_and_validation():
    cfg = AudioConfig()
    assert cfg.tempo_method == "default"
    assert cfg.tempo_range == "auto"
    assert cfg.tempo_bpm == 120
    assert cfg.beat_oscillator_source == "beats"
    assert cfg.beat_advance_ms == 0

    assert tempo_prior_bpm(cfg) is None
    assert tempo_prior_bpm(replace_model(cfg, tempo_range="slow")) == 90.0
    assert tempo_prior_bpm(replace_model(cfg, tempo_range="house")) == 128.0
    assert tempo_prior_bpm(replace_model(cfg, tempo_range="fast")) == 170.0
    assert (
        tempo_prior_bpm(replace_model(cfg, tempo_range="custom", tempo_bpm=145))
        == 145.0
    )

    with pytest.raises(ValidationError):
        AudioConfig(tempo_bpm=30)
    with pytest.raises(ValidationError):
        AudioConfig(beat_advance_ms=250)
    with pytest.raises(ValidationError):
        AudioConfig(beat_advance_ms=-1)


def test_tempo_methods_includes_beatnn_and_enum_source():
    methods = tempo_methods()
    assert "default" in methods
    assert "beatnn" in methods
    src = get_enum_source("tempo_methods")
    assert src is not None
    assert src.options() == methods


@pytest.mark.parametrize("method", ["default", "beatnn"])
def test_apply_tempo_prior_and_beat_advance_on_real_aubio(method: str):
    tracker = aubio.tempo(method, 4096, MIC_RATE // 60, MIC_RATE)
    cfg = AudioConfig(
        tempo_method=method,
        tempo_range="fast",
        beat_advance_ms=26,
    )
    apply_tempo_prior(tracker, cfg)
    assert tracker.get_prior() == pytest.approx(170.0)
    assert tracker.get_phase_advance_ms() == pytest.approx(26.0)

    # Returning to auto restores 120 bpm and 0 ms advance.
    apply_tempo_prior(tracker, AudioConfig(tempo_range="auto", beat_advance_ms=0))
    assert tracker.get_prior() == pytest.approx(120.0)
    assert tracker.get_phase_advance_ms() == pytest.approx(0.0)


def test_live_tempo_config_change_keeps_running_tracker():
    source = object.__new__(AudioAnalysisSource)
    source._config = AudioConfig()
    source._tempo_method = "default"
    tracker = aubio.tempo("default", 4096, MIC_RATE // 60, MIC_RATE)
    source._tempo = tracker
    source._phase_oscillator = False
    source._last_phase = 0.4
    source._phase_shown = 1.4
    source._pipeline_rebuilt = False

    rebuilt = []
    source.initialise_analysis = lambda: rebuilt.append(True)  # type: ignore[method-assign]

    # Patch AudioInputSource.update_config to just swap _config (no PortAudio).
    def _fake_update(new_cfg: AudioConfig) -> None:
        old_config = source._config
        source._config = new_cfg
        if any(
            getattr(old_config, k) != getattr(source._config, k)
            for k in AudioAnalysisSource._ANALYSIS_REBUILD_KEYS
        ):
            source.initialise_analysis()
            return
        apply_tempo_prior(source._tempo, source._config)

    _fake_update(
        replace_model(
            source._config,
            tempo_range="fast",
            beat_advance_ms=24,
            beat_oscillator_source="phase",
        )
    )
    assert not rebuilt
    assert source._tempo is tracker
    assert tracker.get_prior() == pytest.approx(170.0)
    assert tracker.get_phase_advance_ms() == pytest.approx(24.0)


def test_phase_bar_oscillator_hold_wrap_and_fallback():
    class _StubTempo:
        def __init__(self) -> None:
            self.phase = 0.0
            self.pulse = 0.0
            self.period = 0.5

        def get_phase(self) -> float:
            return self.phase

        def get_pulse(self) -> float:
            return self.pulse

        def get_period_s(self) -> float:
            return self.period

    source = object.__new__(AudioAnalysisSource)
    tempo = _StubTempo()
    source._tempo = tempo
    source.beat_counter = 0
    source.beat_period = 0.5
    source.beat_timestamp = 0.0
    source._last_phase = None
    source._phase_shown = None
    source._phase_count = 0

    # No phase -> returns None for counting fallback.
    assert source._phase_bar_oscillator() is None

    # Normal forward progression + small step-back hold (< 0.15).
    tempo.pulse = 1.0
    tempo.phase = 0.30
    assert source._phase_bar_oscillator() == pytest.approx(0.30)
    tempo.phase = 0.35
    assert source._phase_bar_oscillator() == pytest.approx(0.35)
    tempo.phase = 0.31  # 0.04 step back -> held at 0.35
    assert source._phase_bar_oscillator() == pytest.approx(0.35)
    tempo.phase = 0.40
    assert source._phase_bar_oscillator() == pytest.approx(0.40)

    # Wrap across 1.0 -> increments beat count.
    tempo.phase = 0.90
    assert source._phase_bar_oscillator() == pytest.approx(0.90)
    tempo.phase = 0.05
    assert source._phase_bar_oscillator() == pytest.approx(1.05)


def test_restart_tempo_reapplies_prior_and_advance():
    from collections import deque

    source = object.__new__(AudioAnalysisSource)
    source._config = AudioConfig(tempo_range="fast", beat_advance_ms=30)
    source._tempo_method = "default"
    source._bpm_history = deque(maxlen=16)
    source.beat_counter = 0
    source.beat_timestamp = 0.0
    source.beat_period = 0.5
    source._beat_rests = False
    source._drums = None
    source._restart_tempo()
    assert source._tempo.get_prior() == pytest.approx(170.0)
    assert source._tempo.get_phase_advance_ms() == pytest.approx(30.0)
    assert source._tempo_waiting is True
    assert source._beat_rests is True


def test_retired_pitch_methods_coerce_to_yinfft():
    assert AudioConfig(pitch_method="schmitt").pitch_method == "yinfft"
    assert AudioConfig(pitch_method="specacf").pitch_method == "yinfft"
    assert AudioConfig(pitch_method="pyinfft").pitch_method == "pyinfft"


def test_onset_window_and_default_picker_thresholds():
    assert onset_window(500) == ONSET_WINDOW == 1024
    assert onset_window(1500) == 2048

    onset_off = create_onset(
        "hfc", "off", onset_window(500), 500, MIC_RATE, thresholds=ONSET_THRESHOLDS
    )
    assert onset_off.get_threshold() == pytest.approx(ONSET_THRESHOLDS["hfc"])


@pytest.mark.parametrize("coeffs_type", ["mel", "htk"])
def test_mel_and_htk_labels_match_filter_peaks(coeffs_type: str):
    audio = SimpleNamespace(_config=AudioConfig(fft_size=4096))
    mb = Melbank(
        audio,
        {
            "samples": 24,
            "min_frequency": 20,
            "max_frequency": 15000,
            "peak_isolation": 0.4,
            "coeffs_type": coeffs_type,
        },
    )
    bin_hz = MIC_RATE / 4096.0
    coeffs = mb.filterbank.get_coeffs()
    for i, label_hz in enumerate(mb.melbank_frequencies):
        peak_bin = int(np.argmax(coeffs[i]))
        peak_hz = peak_bin * bin_hz
        assert abs(float(label_hz) - peak_hz) <= bin_hz * 1.5


def test_pcen_config_and_melbank_behavior():
    cfg = MelbanksConfig()
    assert cfg.normalization == "gain"
    assert cfg.pcen_time_constant == pytest.approx(0.4)

    with pytest.raises(ValidationError):
        MelbanksConfig(pcen_time_constant=0.01)

    audio = SimpleNamespace(_config=AudioConfig(fft_size=2048, sample_rate=60))
    mb_pcen = Melbank(
        audio,
        {
            "samples": 24,
            "min_frequency": 20,
            "max_frequency": 15000,
            "peak_isolation": 0.99,
            "coeffs_type": "mel",
            "normalization": "pcen",
            "pcen_time_constant": 0.3,
        },
    )
    assert mb_pcen._pcen is not None
    assert mb_pcen._pcen.get_time_constant() == pytest.approx(0.3)

    # Silence produces finite zeros (no NaN).
    pv = aubio.pvoc(2048, 500)
    fb = np.zeros(24, dtype=np.float64)
    fb_filt = np.zeros(24, dtype=np.float64)
    zero_cvec = pv(np.zeros(500, dtype=np.float32))
    mb_pcen(zero_cvec, fb, fb_filt)
    assert np.all(np.isfinite(fb))
    assert np.all(fb == 0.0)

    # Loud tone at peak_isolation=0.99 stays finite.
    t = np.arange(500, dtype=np.float32) / MIC_RATE
    loud = (0.9 * np.sin(2.0 * np.pi * 1000.0 * t)).astype(np.float32)
    for _ in range(10):
        mb_pcen(pv(loud), fb, fb_filt)
    assert np.all(np.isfinite(fb))
    assert np.all(np.isfinite(fb_filt))
    assert float(np.max(fb)) > 0.0


def test_pcen_global_settings_stripped_from_collection():
    fake_ledfx = SimpleNamespace(
        config=SimpleNamespace(
            melbank_collection=[],
            melbanks=MelbanksConfig(),
        ),
        dev_enabled=lambda: False,
    )
    fake_audio = SimpleNamespace(_config=AudioConfig())
    mbs = Melbanks(
        fake_ledfx,
        fake_audio,
        {
            **MelbanksConfig().model_dump(),
            "normalization": "pcen",
            "pcen_time_constant": 0.25,
        },
    )
    assert mbs.melbanks_config.normalization == "pcen"
    assert all(p.normalization == "pcen" for p in mbs.melbank_processors)
    for entry in mbs.cleaned_melbank_collection:
        assert "normalization" not in entry["config"]
        assert "pcen_time_constant" not in entry["config"]
