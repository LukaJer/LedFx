"""Unit tests for zero-window-delay IIR kick detection, DnB drone-bass Breakdown Gate,
configurable Sputter/Sparks inhibit targets, and audio-synced virtual wakeup."""

from __future__ import annotations

import threading
import time
from collections import deque

import numpy as np

from ledfx.configuration.models import AudioConfig
from ledfx.effects.audio import MIC_RATE, AudioAnalysisSource, AudioInputSource


def _make_stub_analysis(**audio_overrides: object) -> AudioAnalysisSource:
    """Create an AudioAnalysisSource instance without opening a real audio device."""
    src = object.__new__(AudioAnalysisSource)
    src._config = AudioConfig.model_validate(audio_overrides)
    src.lock = threading.Lock()
    callbacks: list[object] = []
    src.__dict__["_callbacks"] = callbacks
    src._audio_hop_cond = threading.Condition()
    src._audio_hop_seq = 0
    src._energy_lock = threading.Lock()
    src._stable_bpm = None
    src._energy_short = 0.2
    src._energy_long = 0.2
    src._energy_state = "normal"
    src._breakdown_since = 0.0
    src._drop_until = 0.0
    src._drop_cooldown_until = 0.0
    src._energy_last_ts = time.monotonic()
    src._bass_ratio = 1.0
    src._bass_energy_raw = 0.2
    src._bass_share = 0.65
    src._quiet_since = 0.0
    src._gate_flash_scale = 0.2
    src._breakdown_glow = 0.0
    src._gate_scale_last_ts = time.monotonic()
    src._last_beat_ts = 0.0
    src._low_bass_since = 0.0
    src._gate_is_open = True
    src._gate_want_close_since = 0.0
    src._breakdown_hold = False
    src.beat_min_percent_diff = 0.5
    src.beat_min_time_since = 0.1
    src.beat_min_amplitude = 0.5
    src.beat_power_history_len = int(src._config.sample_rate * 0.2)
    src.beat_prev_time = 0.0
    src.beat_power_history = deque(maxlen=src.beat_power_history_len)
    src._iir_band_freqs = (0.0, 0.0)
    src._iir_kick_hpf = None
    src._iir_kick_lpf = None
    src._iir_bass_lpf = AudioAnalysisSource._make_lowpass_biquad(
        250.0, MIC_RATE
    )
    src._iir_kick_history_len = src.beat_power_history_len
    src._iir_kick_history = deque(maxlen=src._iir_kick_history_len)
    src._iir_kick_rms = 0.0
    src._iir_kick_peak = 0.02
    src._iir_kick_norm = 0.0
    src._iir_kick_diff = 0.0
    src._iir_last_ts = time.monotonic()
    src._bass_env_fast = 0.0
    src._bass_env_floor = 0.0
    src._bass_punch = 0.5
    src._ensure_iir_kick_filters()
    return src


def test_iir_distinguishes_flat_drone_from_kicking_groove() -> None:
    """Flat sustained sub/Reese drone collapses _bass_punch; kicking groove keeps it high."""
    hop = MIC_RATE // 60  # 500 samples = 16.67 ms
    t_all = np.arange(hop * 180, dtype=np.float32) / float(MIC_RATE)

    # 1. Flat 75 Hz drone (no rhythmic modulation)
    drone_src = _make_stub_analysis(beat_gate_delay=1.0, beat_gate_mode="hybrid")
    drone_wave = (0.35 * np.sin(2.0 * np.pi * 75.0 * t_all)).astype(np.float32)
    t_now = 100.0
    drone_src._iir_last_ts = t_now - (1.0 / 60.0)
    for i in range(180):
        drone_src._raw_audio_sample = drone_wave[i * hop : (i + 1) * hop]
        drone_src._update_iir_kick_and_bass(now=t_now)
        t_now += 1.0 / 60.0

    assert drone_src.bass_punch() < 0.15, (
        f"Flat drone should have low bass_punch, got {drone_src.bass_punch()}"
    )

    # Even with high Bass Share (0.65), Groove mode should close after Gate Delay!
    drone_src._bass_share = 0.65
    drone_src._last_beat_ts = 0.0
    with drone_src._get_energy_lock():
        drone_src._update_gate_state_locked(t_now)
        drone_src._update_gate_state_locked(t_now + 1.1)
    assert not drone_src.bass_present(), (
        "Groove gate must close on a flat drone-bass breakdown"
    )

    # Energy (Bass Share) mode should stay open on the same steady bassline
    drone_src._config = AudioConfig(
        beat_gate_delay=1.0, beat_gate_mode="energy"
    )
    drone_src._gate_is_open = True
    with drone_src._get_energy_lock():
        drone_src._update_gate_state_locked(t_now + 2.0)
        drone_src._update_gate_state_locked(t_now + 3.5)
    assert drone_src.bass_present(), (
        "Bass Share mode should stay open on steady basslines"
    )

    # 2. Rhythmic kicking groove (~150 BPM = kick every 0.40s = 24 hops)
    kick_src = _make_stub_analysis(beat_gate_delay=1.0, beat_gate_mode="hybrid")
    kick_wave = np.zeros_like(t_all)
    for beat_idx in range(7):
        start = int(beat_idx * 0.40 * MIC_RATE)
        dur = int(0.08 * MIC_RATE)
        env = np.exp(-np.linspace(0.0, 5.0, dur, dtype=np.float32))
        tt = np.arange(dur, dtype=np.float32) / float(MIC_RATE)
        end = min(len(kick_wave), start + dur)
        kick_wave[start:end] += 0.6 * env[: end - start] * np.sin(
            2.0 * np.pi * 90.0 * tt[: end - start]
        )

    t_now = 200.0
    kick_src._iir_last_ts = t_now - (1.0 / 60.0)
    peak_iir_diff = 0.0
    for i in range(180):
        kick_src._raw_audio_sample = kick_wave[i * hop : (i + 1) * hop]
        kick_src._update_iir_kick_and_bass(now=t_now)
        peak_iir_diff = max(peak_iir_diff, kick_src._iir_kick_diff)
        t_now += 1.0 / 60.0

    assert kick_src.bass_punch() >= 0.25, (
        f"Kicking groove should keep bass_punch high, got {kick_src.bass_punch()}"
    )
    assert peak_iir_diff > 1.0, (
        f"IIR kick detector should register strong onset jump, got {peak_iir_diff}"
    )


def test_gate_sputter_and_spark_inhibit_scales() -> None:
    """gate_sputter_scale and gate_spark_scale independently honor config toggles."""
    src = _make_stub_analysis(
        beat_gate_inhibit_sputter=True,
        beat_gate_inhibit_sparks=False,
    )
    src._gate_flash_scale = 0.2
    assert src.gate_sputter_scale() == 0.2
    assert src.gate_spark_scale() == 1.0

    src._config = AudioConfig(
        beat_gate_inhibit_sputter=False,
        beat_gate_inhibit_sparks=True,
    )
    assert src.gate_sputter_scale() == 1.0
    assert src.gate_spark_scale() == 0.2


def test_audio_hop_wait_wakes_immediately() -> None:
    """wait_for_audio_hop wakes waiting virtual threads immediately on fresh audio hop."""
    src = object.__new__(AudioInputSource)
    src.lock = threading.Lock()
    callbacks: list[object] = []
    src.__dict__["_callbacks"] = callbacks
    src._audio_hop_cond = threading.Condition()
    src._audio_hop_seq = 0

    woke_at: list[float] = []
    seq0 = src.current_audio_hop_seq()

    def waiter() -> None:
        new_seq = src.wait_for_audio_hop(seq0, timeout=0.5)
        woke_at.append(time.perf_counter())
        assert new_seq == seq0 + 1

    t = threading.Thread(target=waiter)
    t.start()
    time.sleep(0.015)
    t_notify = time.perf_counter()
    src._invoke_callbacks()
    t.join(timeout=0.5)

    assert woke_at, "Waiter thread should have woken up"
    assert (woke_at[0] - t_notify) < 0.05, (
        f"Audio-hop wakeup took too long: {(woke_at[0] - t_notify) * 1000:.1f} ms"
    )


def test_beat_timer_gate_does_not_double_count_delay() -> None:
    """beat_timer mode closes after 1x beat_gate_delay, not 2x."""
    src = _make_stub_analysis(
        beat_bass_gate=True,
        beat_gate_mode="beat_timer",
        beat_gate_delay=4.0,
    )
    t0 = 100.0
    src._last_beat_ts = t0
    src._gate_is_open = True
    src._gate_want_close_since = 0.0

    # At t0 + 3.5s (< 4.0s): still open
    src._update_gate_state_locked(t0 + 3.5)
    assert src._gate_is_open is True

    # At t0 + 4.1s (> 4.0s): closes immediately without waiting another 4.0s
    src._update_gate_state_locked(t0 + 4.1)
    assert src._gate_is_open is False


def test_inf_pcm_does_not_poison_iir_filters() -> None:
    """Non-finite Inf PCM samples are sanitized and do not permanently poison IIR filters."""
    from types import SimpleNamespace

    src = _make_stub_analysis()
    src._ledfx = SimpleNamespace(silence_scene=None)
    src._eq_curve = None
    null_fd = SimpleNamespace(norm=np.zeros(513, dtype=np.float32))
    src._frequency_domain_null = null_fd
    src._phase_vocoder = lambda _x: null_fd
    src.pre_emphasis = None
    t = 10.0
    hop = 500
    bad = np.zeros(hop, dtype=np.float32)
    bad[10] = np.inf
    src._raw_audio_sample = bad
    src.pre_process_audio()
    assert np.all(np.isfinite(src._raw_audio_sample))
    src._update_iir_kick_and_bass(now=t)

    # Even if Inf bypasses pre_process_audio directly into _update_iir_kick_and_bass,
    # the filter resets and recovers on the next valid kick.
    bad2 = np.zeros(hop, dtype=np.float32)
    bad2[5] = np.inf
    src._raw_audio_sample = bad2
    src._update_iir_kick_and_bass(now=t + 0.01)

    tt = np.arange(hop, dtype=np.float32) / MIC_RATE
    src._raw_audio_sample = (0.6 * np.sin(2.0 * np.pi * 80.0 * tt)).astype(
        np.float32
    )
    src._update_iir_kick_and_bass(now=t + 0.03)
    assert src._iir_kick_rms > 0.01


def test_low_energy_dnb_breakdown_closes_gate_and_resists_false_beats() -> None:
    """After a loud drop, quiet breakdown transients stay below beat_threshold and close the gate."""
    src = _make_stub_analysis(
        beat_bass_gate=True,
        beat_gate_mode="hybrid",
        beat_gate_threshold=0.65,
        beat_gate_delay=2.0,
        beat_threshold=0.55,
    )
    hop = MIC_RATE // 60
    tt = np.arange(hop, dtype=np.float32) / float(MIC_RATE)

    # Simulate loud drop kick setting _iir_kick_peak high
    t_now = 50.0
    src._iir_last_ts = t_now - (1.0 / 60.0)
    loud_kick = (0.6 * np.sin(2.0 * np.pi * 100.0 * tt)).astype(np.float32)
    for _ in range(10):
        src._raw_audio_sample = loud_kick
        src._update_iir_kick_and_bass(now=t_now)
        t_now += 1.0 / 60.0
    assert src._iir_kick_norm > 0.8

    # Now drop into a quiet 3-second low-energy breakdown (~18% kick bleed)
    quiet_bleed = (0.10 * np.sin(2.0 * np.pi * 100.0 * tt)).astype(np.float32)
    for _ in range(180):
        src._raw_audio_sample = quiet_bleed
        src._update_iir_kick_and_bass(now=t_now)
        t_now += 1.0 / 60.0
    # With 10s peak decay, quiet bleed must stay well below beat_threshold (0.55)
    assert src._iir_kick_norm < 0.45, (
        f"Quiet breakdown bleed normalized too high: {src._iir_kick_norm:.3f}"
    )

    # Even if a stray beat was recent, collapsed bass ratio (< 0.48) must close the gate
    src._energy_long = 0.25
    src._bass_ratio = 0.42
    src._bass_share = 0.55
    src._last_beat_ts = t_now - 0.5
    src._gate_is_open = True
    with src._get_energy_lock():
        src._update_gate_state_locked(t_now)
        src._update_gate_state_locked(t_now + 2.2)
    assert not src.bass_present(), (
        "Low-energy breakdown (ratio < 0.48) must close Groove gate after Gate Delay"
    )
