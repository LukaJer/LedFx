"""Unit tests for Upstream vs. Fork Reconciliation Phases 1, 2 & 3:
- PCEN x BreakdownGateMixin parity via Melbank.gain_only_bands
- Autogain + PCEN double-compression warning guardrail
- GenrePack audio_tuning defaults, validation, and non-destructive live apply
- Lazy snare / hi_hat triggers on tube_base & TubeBeatFlashEffect
"""

from __future__ import annotations

import logging
import threading
import time
import unittest
from types import SimpleNamespace

import numpy as np
from pydantic import ValidationError

from ledfx.api.genre_packs import (
    apply_genre_pack_audio_tuning,
    default_genre_packs,
)
from ledfx.configuration.models import AudioConfig, GenrePack, MelbanksConfig
from ledfx.effects.audio import AudioAnalysisSource
from ledfx.effects.melbank import Melbank, Melbanks
from ledfx.effects.tube_base import TubeBandTracker, eval_tube_trigger
from ledfx.effects.tube_beat_flash import TubeBeatFlashEffect


def _make_stub_gate_source() -> AudioAnalysisSource:
    src = object.__new__(AudioAnalysisSource)
    src._config = AudioConfig()
    src._energy_lock = threading.Lock()
    src._energy_short = 0.0
    src._energy_long = 0.0
    src._energy_state = "normal"
    src._breakdown_since = 0.0
    src._drop_until = 0.0
    src._drop_cooldown_until = 0.0
    src._energy_last_ts = 100.0
    src._bass_ratio = 1.0
    src._bass_energy_raw = 0.0
    src._bass_energy_full_raw = 0.0
    src._bass_share = 0.6
    src._raw_bass_share = 0.6
    src._quiet_since = 0.0
    src._quiet_groove_since = 0.0
    src._gate_flash_scale = 1.0
    src._breakdown_glow = 0.0
    src._gate_scale_last_ts = 100.0
    src._last_beat_ts = 0.0
    src._gate_is_open = True
    src._gate_want_close_since = 0.0
    src._breakdown_hold = False
    src._bass_env_fast = 0.0
    src._bass_punch = 0.5
    src._tempo = None
    src.beat_melbank_index = 0
    src.beat_min_mel_index = 0
    src.beat_max_mel_index = 4
    src.freq_mel_indexes = [4, 8, 12, 16]
    src.volume = lambda filtered=True: 0.8
    return src


class TestPcenBreakdownGateParity(unittest.TestCase):
    def test_melbank_exposes_gain_only_bands_only_under_pcen(self) -> None:
        audio_stub = SimpleNamespace(
            _config=SimpleNamespace(fft_size=1024, sample_rate=60)
        )
        mb_gain = Melbank(
            audio_stub,
            {
                "name": "GainTest",
                "samples": 16,
                "min_frequency": 20,
                "max_frequency": 15000,
                "peak_isolation": 0.4,
                "coeffs_type": "matt_mel",
                "normalization": "gain",
            },
        )
        self.assertIsNone(mb_gain.gain_only_bands)

        mb_pcen = Melbank(
            audio_stub,
            {
                "name": "PcenTest",
                "samples": 16,
                "min_frequency": 20,
                "max_frequency": 15000,
                "peak_isolation": 0.4,
                "coeffs_type": "matt_mel",
                "normalization": "pcen",
            },
        )
        if mb_pcen.normalization == "pcen":
            self.assertIsInstance(mb_pcen.gain_only_bands, np.ndarray)
            assert mb_pcen.gain_only_bands is not None
            self.assertEqual(len(mb_pcen.gain_only_bands), 16)
            self.assertIs(mb_pcen.gain_only_bands, mb_pcen._gain_path_buffer)

    def test_breakdown_gate_uses_gain_only_bands_under_pcen(self) -> None:
        """Under PCEN, lifted mels[] must not hide a breakdown or block a drop."""
        src = _make_stub_gate_source()
        mg = SimpleNamespace(value=1.0)

        # PCEN-lifted mels look flat/uniformly loud even during a breakdown.
        pcen_lifted = np.full(16, 0.55, dtype=np.float64)
        gain_only_beat = np.full(16, 0.40, dtype=np.float64)
        gain_only_full = np.concatenate(
            [np.full(4, 0.40), np.full(12, 0.25)]
        ).astype(np.float64)

        beat_proc = SimpleNamespace(mel_gain=mg, gain_only_bands=gain_only_beat)
        full_proc = SimpleNamespace(mel_gain=mg, gain_only_bands=gain_only_full)
        src.melbanks = SimpleNamespace(
            melbanks=(pcen_lifted.copy(), pcen_lifted.copy()),
            melbank_processors=[beat_proc, full_proc],
        )

        # 1. Establish normal drop-level baseline (12s time constant).
        src._energy_short = 0.40
        src._energy_long = 0.40
        t = 100.0
        for _ in range(40):
            t += 0.05
            src._update_energy_envelope(now=t)
        self.assertEqual(src._energy_state, "normal")
        self.assertGreater(src._energy_long, 0.35)

        # 2. Breakdown: bass drops out in gain_only_bands, while PCEN keeps
        #    mels[] artificially lifted at 0.55 across all bins.
        gain_only_beat[:] = 0.01
        gain_only_full[:4] = 0.01
        gain_only_full[4:] = 0.50
        src._bass_punch = 0.05
        for _ in range(100):  # 5.0s
            t += 0.05
            src._update_energy_envelope(now=t)
        self.assertEqual(src._energy_state, "breakdown")
        self.assertTrue(src._breakdown_hold)
        self.assertLess(src._raw_bass_share, 0.15)

        # 3. Drop returns in gain_only_bands -> must fire "drop".
        gain_only_beat[:] = 0.45
        gain_only_full[:4] = 0.45
        gain_only_full[4:] = 0.25
        src._bass_punch = 0.65
        t += 0.05
        src._update_energy_envelope(now=t)
        self.assertEqual(src._energy_state, "drop")
        self.assertFalse(src._breakdown_hold)

    def test_autogain_plus_pcen_logs_warning(self) -> None:
        audio_stub = SimpleNamespace(
            _config=SimpleNamespace(
                fft_size=1024, sample_rate=60, autogain=True
            )
        )
        ledfx_stub = SimpleNamespace(
            config=SimpleNamespace(
                melbank_collection=[],
                melbanks=MelbanksConfig(),
            ),
            dev_enabled=lambda: False,
        )
        with self.assertLogs("ledfx.effects.melbank", level=logging.WARNING) as cm:
            Melbanks(
                ledfx_stub,
                audio_stub,
                {"normalization": "pcen"},
            )
        self.assertTrue(
            any("double-compress" in msg for msg in cm.output),
            f"Expected double-compression warning, got: {cm.output}",
        )


class _SpyDrumAudio:
    def __init__(self, *, snare: bool = False, hi_hat: bool = False, gate_scale: float = 1.0) -> None:
        self._snare = snare
        self._hi_hat = hi_hat
        self._gate_scale = gate_scale
        self.snare_calls = 0
        self.hat_calls = 0

    def bass_power(self, filtered: bool = False) -> float:
        return 0.0

    def low_mids_power(self, filtered: bool = False) -> float:
        return 0.0

    def high_mids_power(self, filtered: bool = False) -> float:
        return 0.0

    def mids_power(self, filtered: bool = False) -> float:
        return 0.0

    def high_power(self, filtered: bool = False) -> float:
        return 0.0

    def onset(self) -> bool:
        return False

    def volume_beat_now(self) -> bool:
        return False

    def energy_state(self) -> str:
        return "normal"

    def gate_flash_scale(self) -> float:
        return self._gate_scale

    def gate_sputter_scale(self) -> float:
        return self._gate_scale

    def gate_spark_scale(self) -> float:
        return 1.0

    def breakdown_glow(self) -> float:
        return 0.0

    def bass_gate_active(self) -> bool:
        return self._gate_scale < 0.99

    def snare_now(self) -> bool:
        self.snare_calls += 1
        return self._snare

    def hat_now(self) -> bool:
        self.hat_calls += 1
        return self._hi_hat


class TestTubeDrumTriggers(unittest.TestCase):
    def test_eval_tube_trigger_snare_and_hi_hat(self) -> None:
        base = {
            "low": 0.0,
            "low_mid": 0.0,
            "high_mid": 0.0,
            "mid": 0.0,
            "high": 0.0,
            "prev_low_avg": 0.0,
            "prev_low_mid_avg": 0.0,
            "prev_high_mid_avg": 0.0,
            "prev_mid_avg": 0.0,
            "prev_high_avg": 0.0,
            "onset": False,
            "vol_beat": False,
            "is_drop": False,
        }
        self.assertTrue(eval_tube_trigger("snare", snare=True, **base))
        self.assertFalse(eval_tube_trigger("snare", snare=False, hi_hat=True, **base))
        self.assertTrue(eval_tube_trigger("hi_hat", hi_hat=True, **base))
        self.assertFalse(eval_tube_trigger("hi_hat", snare=True, hi_hat=False, **base))

    def test_tube_band_tracker_keeps_drums_lazy_by_default(self) -> None:
        tracker = TubeBandTracker()
        audio = _SpyDrumAudio(snare=True, hi_hat=True)
        frame = tracker.update(audio)
        self.assertEqual(audio.snare_calls, 0)
        self.assertEqual(audio.hat_calls, 0)
        self.assertFalse(frame.snare)
        self.assertFalse(frame.hi_hat)

        frame2 = tracker.update(audio, read_drums=True)
        self.assertEqual(audio.snare_calls, 1)
        self.assertEqual(audio.hat_calls, 1)
        self.assertTrue(frame2.snare)
        self.assertTrue(frame2.hi_hat)

    def test_tube_beat_flash_snare_and_hi_hat_lazy_and_gated(self) -> None:
        ledfx_stub = SimpleNamespace(audio=None)

        # 1. Default triggers ("beat" / "highs") must NOT touch aubio.drums.
        eff_default = TubeBeatFlashEffect(ledfx_stub, {"flash_2_enabled": True})
        eff_default.pixels = np.zeros((36, 3), dtype=np.float64)
        eff_default.on_activate(36)
        spy_idle = _SpyDrumAudio(snare=True, hi_hat=True)
        eff_default.audio_data_updated(spy_idle)
        self.assertEqual(spy_idle.snare_calls, 0)
        self.assertEqual(spy_idle.hat_calls, 0)

        # 2. Snare on Flash 1 and Hi-Hat on Flash 2 trigger cleanly and obey gate_flash_scale.
        eff_drums = TubeBeatFlashEffect(
            ledfx_stub,
            {
                "base_brightness": 0.0,
                "flash_color": "#ffffff",
                "flash_brightness": 1.0,
                "flash_element": "tube",
                "trigger_source": "snare",
                "flash_2_enabled": True,
                "flash_2_color": "#00ffff",
                "flash_2_brightness": 1.0,
                "flash_2_element": "tube",
                "flash_2_trigger": "hi_hat",
            },
        )
        eff_drums.pixels = np.zeros((36, 3), dtype=np.float64)
        eff_drums.on_activate(36)
        eff_drums._last_hit_time = 0.0
        eff_drums._f2_last_hit_time = 0.0

        spy_full = _SpyDrumAudio(snare=True, hi_hat=False, gate_scale=1.0)
        eff_drums.audio_data_updated(spy_full)
        self.assertEqual(spy_full.snare_calls, 1)
        self.assertTrue(eff_drums._trigger_hit)
        self.assertFalse(eff_drums._f2_trigger_hit)
        eff_drums._last_time = time.monotonic() - 0.02
        eff_drums.render()
        full_peak = float(np.max(eff_drums.pixels))
        self.assertGreater(full_peak, 200.0)

        # Now with Breakdown Gate damping to 0.25, peak brightness must scale down.
        eff_drums._f1_env[:] = 0.0
        eff_drums._f2_env[:] = 0.0
        eff_drums._last_hit_time = 0.0
        eff_drums._f2_last_hit_time = 0.0
        spy_gated = _SpyDrumAudio(snare=False, hi_hat=True, gate_scale=0.25)
        eff_drums.audio_data_updated(spy_gated)
        self.assertFalse(eff_drums._trigger_hit)
        self.assertTrue(eff_drums._f2_trigger_hit)
        eff_drums._last_time = time.monotonic() - 0.02
        eff_drums.render()
        gated_peak = float(np.max(eff_drums.pixels))
        self.assertGreater(gated_peak, 10.0)
        self.assertLess(gated_peak, 80.0)


class TestGenrePackAudioTuning(unittest.TestCase):
    def test_default_genre_packs_have_expected_tempo_ranges(self) -> None:
        packs = default_genre_packs()
        self.assertEqual(packs["dnb"].audio_tuning.get("tempo_range"), "fast")
        self.assertEqual(packs["house"].audio_tuning.get("tempo_range"), "house")
        self.assertEqual(packs["techno"].audio_tuning.get("tempo_range"), "house")
        self.assertEqual(packs["warehouse"].audio_tuning, {})

    def test_genre_pack_audio_tuning_rejects_unknown_or_invalid_values(self) -> None:
        with self.assertRaises(ValidationError):
            GenrePack(name="BadKey", audio_tuning={"fft_size": 1024})
        with self.assertRaises(ValidationError):
            GenrePack(name="BadRange", audio_tuning={"tempo_range": "hyper"})

    def test_apply_genre_pack_updates_tempo_range_without_dropping_stream_or_bpm_lock(
        self,
    ) -> None:
        """Switching packs updates tempo_range live, preserves active_bpm, and never rebuilds the stream."""
        prior_calls: list[float] = []

        class _FakeTempo:
            def __init__(self) -> None:
                self._prior = 120.0

            def get_prior(self) -> float:
                return self._prior

            def set_prior(self, bpm: float, sigma: float = 0.0) -> None:
                self._prior = bpm
                prior_calls.append(bpm)

            def set_phase_advance_ms(self, ms: int) -> None:
                pass

        src = object.__new__(AudioAnalysisSource)
        src._config = AudioConfig(tempo_range="auto", active_bpm=174.0)
        src._analysis_lock = threading.RLock()
        src._tempo = _FakeTempo()
        src._phase_oscillator = False
        src._last_phase = None
        src._phase_shown = None
        src._pipeline_rebuilt = False
        rebuilds = 0

        def _spy_init_analysis() -> None:
            nonlocal rebuilds
            rebuilds += 1

        src.initialise_analysis = _spy_init_analysis  # type: ignore[method-assign]
        # Bypass AudioInputSource stream teardown (not needed for tempo_range).
        def _update_cfg_wrapper(new_cfg: dict[str, object]) -> None:
            old_config = src._config
            src._config = AudioConfig.model_validate(new_cfg)
            self.assertFalse(
                any(
                    getattr(old_config, k) != getattr(src._config, k)
                    for k in AudioAnalysisSource._ANALYSIS_REBUILD_KEYS
                )
            )
            self.assertFalse(
                any(
                    getattr(old_config, k) != getattr(src._config, k)
                    for k in AudioAnalysisSource._PIPELINE_KEYS
                )
            )
            from ledfx.effects.audio import apply_tempo_prior

            apply_tempo_prior(src._tempo, src._config)

        src.update_config = _update_cfg_wrapper  # type: ignore[method-assign]

        fired: list[object] = []
        ledfx_stub = SimpleNamespace(
            config=SimpleNamespace(audio=src._config),
            audio=src,
            events=SimpleNamespace(fire_event=fired.append),
        )

        packs = default_genre_packs()
        applied = apply_genre_pack_audio_tuning(ledfx_stub, packs["dnb"])
        self.assertEqual(applied, {"tempo_range": "fast"})
        self.assertEqual(ledfx_stub.config.audio.tempo_range, "fast")
        # Manual BPM lock must remain intact
        self.assertEqual(ledfx_stub.config.audio.active_bpm, 174.0)
        self.assertEqual(rebuilds, 0)
        self.assertEqual(prior_calls, [170.0])
        self.assertEqual(len(fired), 1)

        # Switching to a pack without audio_tuning is a non-destructive no-op
        applied_wh = apply_genre_pack_audio_tuning(ledfx_stub, packs["warehouse"])
        self.assertEqual(applied_wh, {})
        self.assertEqual(ledfx_stub.config.audio.tempo_range, "fast")
        self.assertEqual(ledfx_stub.config.audio.active_bpm, 174.0)


if __name__ == "__main__":
    unittest.main()
