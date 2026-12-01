from types import SimpleNamespace

import numpy as np

from ledfx.configuration.models import MelbanksConfig
from ledfx.effects.melbank import Melbank, Melbanks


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
    fake_virtual = SimpleNamespace(active_effect=fake_effect)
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
    assert calls["cleared"] == 1
