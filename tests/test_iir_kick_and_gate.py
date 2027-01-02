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
    src._bass_energy_full_raw = 0.2
    src._bass_share = 0.65
    src._raw_bass_share = 0.65
    src._quiet_since = 0.0
    src._quiet_groove_since = 0.0
    src._gate_flash_scale = 0.2
    src._breakdown_glow = 0.0
    src._gate_scale_last_ts = time.monotonic()
    src._last_beat_ts = 0.0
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


def test_noise_floor_does_not_open_gate_or_fire_fft_beats() -> None:
    """Tiny mel_gain-boosted room noise / hum must not fire beats or hold the gate open."""
    from types import SimpleNamespace

    from ledfx.effects.math import ExpFilter

    src = _make_stub_analysis(
        beat_bass_gate=True,
        beat_gate_mode="hybrid",
        beat_gate_threshold=0.50,
        beat_gate_delay=1.0,
        beat_threshold=0.50,
        min_volume=0.20,
    )
    # Simulate mel_gain-boosted noise floor (melbank normalized to 1.0, but tiny raw energy)
    mb_bass = np.full(16, 0.95, dtype=np.float32)
    mb_full = np.concatenate(
        [np.full(8, 0.90, dtype=np.float32), np.full(8, 0.05, dtype=np.float32)]
    )
    src.__dict__["melbanks"] = SimpleNamespace(
        melbanks=(mb_bass, mb_full),
        melbank_processors=(
            SimpleNamespace(mel_gain=SimpleNamespace(value=0.0005)),
            SimpleNamespace(mel_gain=SimpleNamespace(value=0.0001)),
        ),
    )
    src.beat_min_mel_index = 0
    src.beat_max_mel_index = 8
    src.freq_mel_indexes = [8, 10, 12, 16]
    src.__dict__["_volume"] = 0.45
    vol_filter = ExpFilter(0.45, alpha_decay=0.5, alpha_rise=0.5)
    src._volume_filter = vol_filter
    src._bass_env_fast = 0.001
    src._iir_kick_rms = 0.0008
    src._bass_energy_raw = 0.0005
    src._energy_long = 0.0005
    src._energy_short = 0.0005
    src._bass_share = 0.0
    src._gate_is_open = False
    src.beat_power_history.extend([0.05] * 5)

    # FFT beat must NOT fire on mel_gain-boosted noise floor
    assert src.volume_beat_now() is False

    # _update_energy_envelope must keep raw_share=0 and gate closed
    t0 = 300.0
    src._energy_last_ts = t0 - 0.02
    src._update_energy_envelope(now=t0)
    src._update_energy_envelope(now=t0 + 1.5)
    assert src.bass_share() < 0.05
    assert not src.bass_present()

    # Even in energy mode, noise floor must not reopen the gate
    src._config = AudioConfig(
        beat_bass_gate=True,
        beat_gate_mode="energy",
        beat_gate_threshold=0.50,
        beat_gate_delay=1.0,
        min_volume=0.20,
    )
    src._bass_share = 0.90
    with src._get_energy_lock():
        src._update_gate_state_locked(t0 + 2.0)
    assert not src.bass_present()


def test_melbank_respects_live_min_volume_and_preserves_mel_gain_on_null_frames() -> None:
    """Raising audio._config.min_volume immediately gates Melbanks and null frames preserve mel_gain."""
    from types import SimpleNamespace

    import aubio

    from ledfx.effects.melbank import Melbank, Melbanks

    cvec_ctor = aubio.cvec  # type: ignore[attr-defined]

    class StubAudio:
        def __init__(self) -> None:
            self._config = AudioConfig(fft_size=1024, min_volume=0.20)
            self._frequency_domain_null = cvec_ctor(1024)
            self._frequency_domain = self._frequency_domain_null
            self._vol = 0.35

        def volume(self, filtered: bool = True) -> float:
            return self._vol

    audio = StubAudio()
    proc = Melbank(
        audio,
        {
            "name": "m0",
            "min_frequency": 20,
            "max_frequency": 199,
            "samples": 16,
            "peak_isolation": 0.21,
            "coeffs_type": "log_bass",
        },
    )
    proc.mel_gain.update(1.5)
    fb = np.zeros(16, dtype=np.float64)
    fbf = np.zeros(16, dtype=np.float64)

    # Calling proc directly with all-zero cvec must NOT decay mel_gain
    for _ in range(30):
        proc(audio._frequency_domain_null, fb, fbf)
    assert proc.mel_gain.value is not None
    assert float(proc.mel_gain.value) == 1.5
    assert float(np.max(fb)) == 0.0

    # Melbanks.__call__ must read audio._config.min_volume live
    def _no_listeners(_event: object) -> bool:
        return False

    mbs = object.__new__(Melbanks)
    mbs._lock = threading.RLock()
    mbs._audio = audio
    mbs._ledfx = SimpleNamespace(events=SimpleNamespace(has_listeners=_no_listeners))
    mbs.dev_enabled = False
    mbs.melbank_processors = [proc]
    mbs.melbanks = (np.ones(16, dtype=np.float64),)
    mbs.melbanks_filtered = (np.ones(16, dtype=np.float64),)
    mbs._last_graph_emit = {}

    # Raise min_volume live above current volume (0.35) without rebuilding Melbanks
    audio._config = AudioConfig(fft_size=1024, min_volume=0.50)
    non_null = cvec_ctor(1024)
    non_null.norm[:] = 1.0
    audio._frequency_domain = non_null
    mbs()
    assert mbs.minimum_volume == 0.50
    assert float(np.max(mbs.melbanks[0])) == 0.0
    assert proc.mel_gain.value is not None
    assert float(proc.mel_gain.value) == 1.5


def test_first_iir_drop_kick_snaps_gate_open_before_fft_catches_up() -> None:
    """Zero-latency strong IIR drop kick fires & snaps gate open even while FFT bass_raw/share still lag."""
    from types import SimpleNamespace

    from ledfx.effects.math import ExpFilter

    src = _make_stub_analysis(
        beat_bass_gate=True,
        beat_gate_mode="hybrid",
        beat_gate_threshold=0.65,
        beat_threshold=0.60,
        min_volume=0.20,
    )
    mb_bass = np.full(16, 0.15, dtype=np.float32)
    src.__dict__["melbanks"] = SimpleNamespace(melbanks=(mb_bass,))
    src.beat_min_mel_index = 0
    src.beat_max_mel_index = 8
    src.__dict__["_volume"] = 0.6
    src._volume_filter = ExpFilter(0.6, alpha_decay=0.5, alpha_rise=0.5)
    src.beat_prev_time = 0.0

    # Gate is closed in breakdown; FFT bass_raw & smoothed bass_share haven't caught up yet
    src._gate_is_open = False
    src._energy_long = 0.30
    src._bass_energy_raw = 0.01  # lagging FFT (< 0.45 * energy_long)
    src._bass_share = 0.12  # lagging smoothed share (< gate_thresh)
    src._raw_bass_share = 0.15
    # Strong zero-latency IIR drop kick just arrived on raw PCM
    src._iir_kick_rms = 0.25
    src._iir_kick_norm = 0.92
    src._iir_kick_diff = 1.8

    assert src.volume_beat_now() is True
    assert src.bass_present() is True


def test_open_gate_closes_when_bass_share_below_threshold_despite_iir_beats() -> None:
    """An open gate whose Bass Share stays below Gate TRH must finish closing even if IIR beats hit."""
    from types import SimpleNamespace

    from ledfx.effects.math import ExpFilter

    src = _make_stub_analysis(
        beat_bass_gate=True,
        beat_gate_mode="hybrid",
        beat_gate_threshold=0.85,
        beat_gate_delay=3.5,
        beat_threshold=0.70,
        min_volume=0.20,
    )
    mb_bass = np.full(16, 0.30, dtype=np.float32)
    src.__dict__["melbanks"] = SimpleNamespace(melbanks=(mb_bass,))
    src.beat_min_mel_index = 0
    src.beat_max_mel_index = 8
    src.__dict__["_volume"] = 0.9
    src._volume_filter = ExpFilter(0.9, alpha_decay=0.5, alpha_rise=0.5)
    src.beat_prev_time = 0.0

    src._gate_is_open = True
    src._energy_long = 0.20
    src._bass_energy_raw = 0.20
    src._bass_ratio = 1.0
    src._bass_env_fast = 0.10
    src._bass_punch = 0.45
    src._bass_share = 0.42
    src._raw_bass_share = 0.42
    src._iir_kick_rms = 0.20
    src._iir_kick_norm = 0.90
    src._iir_kick_diff = 1.6

    t0 = 200.0
    with src._get_energy_lock():
        src._update_gate_state_locked(t0)
    assert src._gate_want_close_since == t0

    # A strong beat fires mid-countdown while Bass Share is still 42% (< 85%):
    # it must NOT wipe _gate_want_close_since.
    src.volume_beat_now.cache_clear()
    src.volume_beat_now()
    assert src._gate_want_close_since == t0

    # Once beat_gate_delay (3.5s) elapses, the gate closes cleanly.
    with src._get_energy_lock():
        src._update_gate_state_locked(t0 + 3.6)
    assert src.bass_present() is False


def test_energy_mode_closed_gate_ignores_iir_drop_when_share_below_threshold() -> None:
    """In Bass Share (energy) mode, an IIR hit must not reopen a closed gate below Gate TRH."""
    from types import SimpleNamespace

    from ledfx.effects.math import ExpFilter

    src = _make_stub_analysis(
        beat_bass_gate=True,
        beat_gate_mode="energy",
        beat_gate_threshold=0.80,
        beat_threshold=0.70,
        min_volume=0.20,
    )
    mb_bass = np.full(16, 0.30, dtype=np.float32)
    src.__dict__["melbanks"] = SimpleNamespace(melbanks=(mb_bass,))
    src.beat_min_mel_index = 0
    src.beat_max_mel_index = 8
    src.__dict__["_volume"] = 0.9
    src._volume_filter = ExpFilter(0.9, alpha_decay=0.5, alpha_rise=0.5)
    src.beat_prev_time = 0.0

    src._gate_is_open = False
    src._energy_long = 0.20
    src._bass_energy_raw = 0.20
    src._bass_share = 0.40
    src._raw_bass_share = 0.40
    src._iir_kick_rms = 0.25
    src._iir_kick_norm = 0.95
    src._iir_kick_diff = 2.0

    src.volume_beat_now()
    assert src.bass_present() is False


def test_hybrid_gate_hysteresis_does_not_reopen_below_keep_open() -> None:
    """Closed hybrid gate must not reopen on a weak stray beat below keep_open threshold."""
    src = _make_stub_analysis(
        beat_bass_gate=True,
        beat_gate_mode="hybrid",
        beat_gate_threshold=0.65,
        beat_gate_delay=4.0,
    )
    t0 = 100.0
    src._gate_is_open = False
    src._energy_long = 0.20
    src._bass_ratio = 0.85
    src._bass_energy_raw = 0.15
    src._bass_env_fast = 0.08
    src._bass_punch = 0.35
    src._last_beat_ts = t0 - 0.2
    # 0.48 is between 0.72*0.65 (0.468) and 0.80*0.65 (0.520): must stay closed
    src._bass_share = 0.48
    with src._get_energy_lock():
        src._update_gate_state_locked(t0)
    assert src.bass_present() is False

    # Once share rises above 0.90*0.65 (0.585) with a recent beat, it reopens cleanly
    src._bass_share = 0.60
    with src._get_energy_lock():
        src._update_gate_state_locked(t0 + 0.1)
    assert src.bass_present() is True


def test_quieter_groovy_track_exits_breakdown_without_45s_lockout() -> None:
    """Mixing from a loud track into a quieter kicking track exits breakdown in ~2.5s."""
    from types import SimpleNamespace

    from ledfx.effects.math import ExpFilter

    src = _make_stub_analysis(
        beat_bass_gate=True,
        beat_gate_mode="hybrid",
        beat_gate_threshold=0.60,
        beat_gate_delay=2.0,
        min_volume=0.20,
    )
    mb_bass = np.full(16, 0.20, dtype=np.float32)
    mb_full = np.concatenate(
        [np.full(8, 0.80, dtype=np.float32), np.full(8, 0.15, dtype=np.float32)]
    )
    src.__dict__["melbanks"] = SimpleNamespace(
        melbanks=(mb_bass, mb_full),
        melbank_processors=(
            SimpleNamespace(mel_gain=SimpleNamespace(value=1.0)),
            SimpleNamespace(mel_gain=SimpleNamespace(value=1.0)),
        ),
    )
    src.beat_min_mel_index = 0
    src.beat_max_mel_index = 8
    src.freq_mel_indexes = [8, 10, 12, 16]
    src.__dict__["_volume"] = 0.55
    src._volume_filter = ExpFilter(0.55, alpha_decay=0.5, alpha_rise=0.5)

    # Locked in breakdown from a much louder previous track (_energy_long = 0.60)
    t_now = 500.0
    src._energy_state = "breakdown"
    src._breakdown_hold = True
    src._breakdown_since = t_now - 4.0
    src._energy_long = 0.60
    src._energy_short = 0.20
    src._bass_share = 0.78
    src._bass_punch = 0.45
    src._bass_env_fast = 0.08
    src._gate_is_open = False
    src._energy_last_ts = t_now - 0.05

    # Run 3.0 seconds of steady quieter groove (60 steps of 50ms)
    for _ in range(60):
        t_now += 0.05
        src._update_energy_envelope(now=t_now)

    assert src.energy_state() == "normal"
    assert src.bass_present() is True
    assert src._energy_long < 0.30


def test_beat_timer_mode_reopens_regardless_of_bass_share_threshold() -> None:
    """beat_timer mode reopens on a valid beat even when bass_share < beat_gate_threshold."""
    from types import SimpleNamespace

    from ledfx.effects.math import ExpFilter

    src = _make_stub_analysis(
        beat_bass_gate=True,
        beat_gate_mode="beat_timer",
        beat_gate_threshold=0.70,
        beat_gate_delay=4.0,
        beat_threshold=0.50,
        min_volume=0.20,
    )
    mb_bass = np.full(16, 0.85, dtype=np.float32)
    src.__dict__["melbanks"] = SimpleNamespace(melbanks=(mb_bass,))
    src.beat_min_mel_index = 0
    src.beat_max_mel_index = 8
    src.__dict__["_volume"] = 0.6
    src._volume_filter = ExpFilter(0.6, alpha_decay=0.5, alpha_rise=0.5)
    src.beat_prev_time = 0.0
    src.beat_power_history.extend([1.0] * 5)

    src._gate_is_open = False
    src._energy_long = 0.15
    src._bass_energy_raw = 0.12
    src._bass_share = 0.35  # well below beat_gate_threshold=0.70
    src._iir_kick_rms = 0.18
    src._iir_kick_norm = 0.65
    src._iir_kick_diff = 1.2

    assert src.volume_beat_now() is True
    assert src.bass_present() is True


def test_rolling_bassline_with_kicks_keeps_high_bass_punch() -> None:
    """Continuous sub-bass with kicks on top still produces high _bass_punch."""
    hop = MIC_RATE // 60
    t_all = np.arange(hop * 180, dtype=np.float32) / float(MIC_RATE)
    # Continuous 60 Hz rolling sub (0.22) + 95 Hz kicks (+0.45) every 0.40s
    wave = (0.22 * np.sin(2.0 * np.pi * 60.0 * t_all)).astype(np.float32)
    for beat_idx in range(8):
        start = int(beat_idx * 0.40 * MIC_RATE)
        dur = int(0.08 * MIC_RATE)
        env = np.exp(-np.linspace(0.0, 5.0, dur, dtype=np.float32))
        tt = np.arange(dur, dtype=np.float32) / float(MIC_RATE)
        end = min(len(wave), start + dur)
        wave[start:end] += 0.45 * env[: end - start] * np.sin(
            2.0 * np.pi * 95.0 * tt[: end - start]
        )

    src = _make_stub_analysis(beat_gate_delay=1.0, beat_gate_mode="hybrid")
    t_now = 300.0
    src._iir_last_ts = t_now - (1.0 / 60.0)
    for i in range(180):
        src._raw_audio_sample = wave[i * hop : (i + 1) * hop]
        src._update_iir_kick_and_bass(now=t_now)
        t_now += 1.0 / 60.0

    assert src.bass_punch() >= 0.25, (
        f"Rolling sub + kicks should keep bass_punch >= 0.25, got {src.bass_punch()}"
    )


def test_energy_mode_stays_open_on_quieter_track_with_high_bass_share() -> None:
    """Bass Share (energy) mode stays open even if _bass_ratio dipped on a quieter track."""
    src = _make_stub_analysis(
        beat_bass_gate=True,
        beat_gate_mode="energy",
        beat_gate_threshold=0.55,
        beat_gate_delay=1.0,
    )
    t0 = 200.0
    src._energy_long = 0.40
    src._bass_ratio = 0.35
    src._bass_energy_raw = 0.14
    src._bass_env_fast = 0.05
    src._bass_share = 0.72
    src._gate_is_open = True
    with src._get_energy_lock():
        src._update_gate_state_locked(t0)
        src._update_gate_state_locked(t0 + 1.5)
    assert src.bass_present() is True


def test_laptop_mic_profile_rumble_hpf_strips_20hz_and_keeps_kick() -> None:
    """laptop_mic 45 Hz rumble HPF attenuates 20 Hz desk/fan rumble while passing 140 Hz kick."""
    from types import SimpleNamespace

    from ledfx.effects.audio_dsp.iir_kick import IirKickMixin

    src = _make_stub_analysis(input_profile="laptop_mic")
    src._ledfx = SimpleNamespace(silence_scene=None)
    src._eq_curve = None
    null_fd = SimpleNamespace(norm=np.zeros(513, dtype=np.float32))
    src._frequency_domain_null = null_fd
    src._phase_vocoder = lambda _x: null_fd
    src.pre_emphasis = None
    src._mic_rumble_hpf = IirKickMixin._make_highpass_biquad(45.0, MIC_RATE)

    hop = MIC_RATE // 60
    # Feed 20 Hz rumble for several hops so filter settles
    rumble_rms = 0.0
    for i in range(15):
        t_idx = np.arange(i * hop, (i + 1) * hop, dtype=np.float32) / MIC_RATE
        src._raw_audio_sample = (0.5 * np.sin(2.0 * np.pi * 20.0 * t_idx)).astype(
            np.float32
        )
        src.pre_process_audio()
        rumble_rms = float(np.sqrt(np.mean(src._raw_audio_sample**2)))
    assert rumble_rms < 0.12, f"20 Hz rumble should be heavily attenuated, got {rumble_rms}"

    # Feed 140 Hz kick body — should pass nearly untouched
    src._mic_rumble_hpf = IirKickMixin._make_highpass_biquad(45.0, MIC_RATE)
    kick_rms = 0.0
    for i in range(10):
        t_idx = np.arange(i * hop, (i + 1) * hop, dtype=np.float32) / MIC_RATE
        src._raw_audio_sample = (0.5 * np.sin(2.0 * np.pi * 140.0 * t_idx)).astype(
            np.float32
        )
        src.pre_process_audio()
        kick_rms = float(np.sqrt(np.mean(src._raw_audio_sample**2)))
    assert kick_rms > 0.30, f"140 Hz kick should pass HPF cleanly, got {kick_rms}"


def test_laptop_mic_profile_eq_lifts_iir_kick_rms_and_gate_tolerates_reverb() -> None:
    """laptop_mic mirrors low-end EQ into IIR kick RMS and tolerates reverb-smeared punch."""
    from ledfx.api.utils import PERMITTED_KEYS

    assert "input_profile" in PERMITTED_KEYS["audio"]

    hop = MIC_RATE // 60
    tt = np.arange(hop, dtype=np.float32) / float(MIC_RATE)
    kick = (0.12 * np.sin(2.0 * np.pi * 120.0 * tt)).astype(np.float32)

    booth = _make_stub_analysis(
        input_profile="booth",
        eq_enabled=True,
        eq_low=10.0,
        eq_low_mid=4.0,
        beat_min_freq=70,
        beat_max_freq=220,
    )
    laptop = _make_stub_analysis(
        input_profile="laptop_mic",
        eq_enabled=True,
        eq_low=10.0,
        eq_low_mid=4.0,
        beat_min_freq=70,
        beat_max_freq=220,
    )
    for i in range(6):
        booth._raw_audio_sample = kick.copy()
        laptop._raw_audio_sample = kick.copy()
        booth._update_iir_kick_and_bass(now=100.0 + i * (1.0 / 60.0))
        laptop._update_iir_kick_and_bass(now=100.0 + i * (1.0 / 60.0))

    assert laptop._iir_kick_rms > booth._iir_kick_rms * 1.8, (
        f"laptop_mic should lift IIR kick RMS via low EQ: "
        f"laptop={laptop._iir_kick_rms:.4f}, booth={booth._iir_kick_rms:.4f}"
    )

    # Reverb-smeared room kick: bass_punch = 0.15 closes booth gate after delay
    # but stays open in laptop_mic mode.
    for src, expected_open in ((booth, False), (laptop, True)):
        src._config = AudioConfig(
            input_profile=src._config.input_profile,
            beat_bass_gate=True,
            beat_gate_mode="hybrid",
            beat_gate_threshold=0.26,
            beat_gate_delay=1.0,
        )
        src._energy_long = 0.10
        src._bass_ratio = 0.85
        src._bass_energy_raw = 0.05
        src._bass_env_fast = 0.03
        src._bass_share = 0.40
        src._bass_punch = 0.15
        src._last_beat_ts = 0.0
        src._gate_is_open = True
        src._gate_want_close_since = 0.0
        with src._get_energy_lock():
            src._update_gate_state_locked(500.0)
            src._update_gate_state_locked(501.5)
        assert src.bass_present() is expected_open



