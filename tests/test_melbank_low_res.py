import threading
import time
from types import SimpleNamespace

import aubio
import numpy as np
import pytest
from pydantic import ValidationError

from ledfx.configuration.models import AudioConfig, MelbanksConfig
from ledfx.effects.audio import AudioAnalysisSource, AudioReactiveEffect
from ledfx.effects.math import ExpFilter
from ledfx.effects.melbank import FFT_SIZE, Melbank, Melbanks


def test_log_bass_melbank_resolution_and_coverage() -> None:
    cfg = MelbanksConfig(coeffs_type="log_bass", samples=48)
    assert cfg.coeffs_type == "log_bass"
    assert cfg.samples == 48

    fake_audio = SimpleNamespace()
    for fmax in (106, 350, 15000):
        mb = Melbank(
            fake_audio,
            {
                "min_frequency": 20,
                "max_frequency": fmax,
                "samples": 48,
                "peak_isolation": 0.21,
                "coeffs_type": "log_bass",
            },
        )
        assert len(mb.melbank_frequencies) == 48
        coeffs = mb.filterbank.get_coeffs()
        assert coeffs.shape[0] == 48
        assert int(np.sum(coeffs.max(axis=1) == 0.0)) == 0
        if fmax == 15000:
            low_bins = int(np.sum(mb.melbank_frequencies < 350))
            assert low_bins >= 14
            assert int(mb.melbank_frequencies[0]) <= 35


def test_melbanks_update_config_refreshes_beat_and_effect_caches() -> None:
    calls = {"mels": 0, "cleared": 0}

    def update_mels() -> None:
        calls["mels"] += 1

    def clear_props() -> None:
        calls["cleared"] += 1

    fake_effect = SimpleNamespace(clear_melbank_freq_props=clear_props)
    fake_transition = SimpleNamespace(clear_melbank_freq_props=clear_props)
    fake_virtual = SimpleNamespace(
        active_effect=fake_effect,
        _transition_effect=fake_transition,
    )
    fake_ledfx = SimpleNamespace(
        config=SimpleNamespace(melbank_collection=[], melbanks=MelbanksConfig()),
        virtuals=SimpleNamespace(values=lambda: [fake_virtual]),
        dev_enabled=lambda: False,
    )
    fake_audio = SimpleNamespace(
        _config=SimpleNamespace(min_volume=0.2),
        _update_melbank_freq_indexes=update_mels,
    )

    mbs = Melbanks(
        fake_ledfx,
        fake_audio,
        {
            "samples": 24,
            "peak_isolation": 0.21,
            "coeffs_type": "matt_mel",
            "max_frequencies": (350, 2000, 15000),
        },
    )
    assert mbs.mel_len == 24
    assert calls["mels"] == 0

    fake_audio.melbanks = mbs
    calls["cleared"] = 0

    mbs.update_config(
        {
            "samples": 48,
            "peak_isolation": 0.21,
            "coeffs_type": "log_bass",
            "max_frequencies": (106, 965, 15000),
        }
    )
    assert mbs.mel_len == 48
    assert len(mbs.melbanks[0]) == 48
    assert calls["mels"] == 1
    assert calls["cleared"] == 2


def test_melbanks_samples_bound_rejects_zero() -> None:
    with pytest.raises(ValidationError):
        MelbanksConfig.model_validate({"samples": 0})


def test_melbanks_live_max_frequencies_and_min_frequency_reconcile() -> None:
    audio_cfg = AudioConfig(min_volume=0.2)
    fake_audio = AudioAnalysisSource.__new__(AudioAnalysisSource)
    fake_audio._config = audio_cfg
    fake_audio.freq_power_raw = np.zeros(len(AudioAnalysisSource.freq_max_mels))
    fake_audio.freq_power_filter = ExpFilter(
        np.zeros(len(AudioAnalysisSource.freq_max_mels)), alpha_decay=0.2, alpha_rise=0.97
    )
    fake_ledfx = SimpleNamespace(
        config=SimpleNamespace(melbank_collection=[], melbanks=MelbanksConfig()),
        virtuals=SimpleNamespace(values=list),
        dev_enabled=lambda: False,
    )

    mbs = Melbanks(
        fake_ledfx,
        fake_audio,
        {
            "samples": 24,
            "peak_isolation": 0.4,
            "coeffs_type": "matt_mel",
            "min_frequency": 20,
            "max_frequencies": (350, 2000, 15000),
        },
    )
    fake_audio.melbanks = mbs
    fake_audio._update_melbank_freq_indexes()

    # Live update to max_frequencies + min_frequency must rebuild filterbanks
    mbs.update_config(
        {
            "samples": 32,
            "peak_isolation": 0.4,
            "coeffs_type": "log_bass",
            "min_frequency": 40,
            "max_frequencies": (120, 800, 5000),
        }
    )
    assert mbs.mel_count == 3
    assert len(mbs.melbank_processors) == 3
    assert [p._config.max_frequency for p in mbs.melbank_processors] == [120, 800, 5000]
    assert all(p._config.min_frequency == 40 for p in mbs.melbank_processors)
    assert int(mbs.melbank_processors[0].melbank_frequencies[-1]) <= 120
    # max_frequencies[-1] == 5000 < 10000 Hz must not assert/crash
    assert fake_audio.freq_mel_indexes[-1] == len(
        mbs.melbank_processors[2].melbank_frequencies
    )
    fake_audio.freq_power()

    # Single-element max_frequencies (< 3 melbanks) must also work cleanly
    mbs.update_config(
        {
            "samples": 24,
            "peak_isolation": 0.4,
            "coeffs_type": "matt_mel",
            "min_frequency": 20,
            "max_frequencies": (8000,),
        }
    )
    assert mbs.mel_count == 1
    assert len(mbs.melbank_processors) == 1
    assert len(mbs.melbanks) == 1
    assert mbs.melbank_processors[0]._config.max_frequency == 8000
    assert fake_audio.beat_min_mel_index < fake_audio.beat_max_mel_index
    assert fake_audio.beat_power_min_idx < fake_audio.beat_power_max_idx
    fake_audio.freq_power()


def test_melbanks_concurrent_update_config_and_call_stress() -> None:
    rng = np.random.default_rng(42)
    cvec = aubio.cvec(FFT_SIZE)  # pyrefly: ignore[missing-attribute]
    cvec.norm[:] = rng.random(FFT_SIZE // 2 + 1, dtype=np.float32) * 10.0

    def _noop(_ev: object) -> None:
        return None

    fake_ledfx = SimpleNamespace(
        config=SimpleNamespace(melbank_collection=[], melbanks=MelbanksConfig()),
        virtuals=SimpleNamespace(values=list),
        events=SimpleNamespace(fire_event=_noop),
        dev_enabled=lambda: False,
    )
    fake_audio = AudioAnalysisSource.__new__(AudioAnalysisSource)
    fake_audio._config = AudioConfig(min_volume=0.0, autogain=False)
    fake_audio._frequency_domain = cvec
    fake_audio._energy_lock = threading.Lock()
    fake_audio._energy_state = "normal"
    fake_audio._bass_ratio = 1.0
    fake_audio.volume = lambda filtered=True: 1.0  # type: ignore[method-assign]

    mbs = Melbanks(fake_ledfx, fake_audio, MelbanksConfig().model_dump())
    fake_audio.melbanks = mbs
    fake_audio._update_melbank_freq_indexes()

    # Exercise AudioReactiveEffect.melbank() + clear_melbank_freq_props() concurrently
    proxy = AudioReactiveEffect.__new__(AudioReactiveEffect)
    proxy._melbank_cache_lock = threading.Lock()
    proxy._melbank_cache = {}
    proxy.audio = fake_audio
    proxy._virtual = SimpleNamespace(  # pyrefly: ignore[bad-assignment]
        frequency_range=SimpleNamespace(min=20, max=15000)
    )
    fake_ledfx.virtuals = SimpleNamespace(
        values=lambda: [SimpleNamespace(active_effect=proxy)]
    )

    configs = [
        {
            "samples": 24,
            "peak_isolation": 0.4,
            "coeffs_type": "matt_mel",
            "max_frequencies": (350, 2000, 15000),
        },
        {
            "samples": 24,
            "peak_isolation": 0.4,
            "coeffs_type": "bark",
            "max_frequencies": (8000,),
        },
        {
            "samples": 48,
            "peak_isolation": 0.21,
            "coeffs_type": "log_bass",
            "max_frequencies": (106, 965, 15000),
        },
    ]

    for dev_mode in (False, True):
        mbs.dev_enabled = dev_mode
        errors: list[BaseException] = []
        stop = threading.Event()

        def audio_worker(
            stop_ev: threading.Event = stop, err_list: list[BaseException] = errors
        ) -> None:
            try:
                while not stop_ev.is_set():
                    mbs()
                    res = proxy.melbank(filtered=False, size=36)
                    assert len(res) == 36
                    time.sleep(0.0002)
            except BaseException as exc:  # noqa: BLE001
                err_list.append(exc)

        def config_worker(
            stop_ev: threading.Event = stop, err_list: list[BaseException] = errors
        ) -> None:
            try:
                for i in range(18):
                    mbs.update_config(configs[i % len(configs)])
            except BaseException as exc:  # noqa: BLE001
                err_list.append(exc)
            finally:
                stop_ev.set()

        t_audio = threading.Thread(target=audio_worker)
        t_cfg = threading.Thread(target=config_worker)
        t_audio.start()
        t_cfg.start()
        t_cfg.join(timeout=15)
        stop.set()
        t_audio.join(timeout=15)
        assert not t_cfg.is_alive()
        assert not t_audio.is_alive()
        assert not errors, f"Concurrent errors (dev_enabled={dev_mode}): {errors}"
