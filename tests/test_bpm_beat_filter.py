import threading
from collections import deque
from types import SimpleNamespace

import numpy as np

from ledfx.configuration.models import AudioConfig
from ledfx.effects.audio import AudioAnalysisSource


def _make_stub_audio(
    *,
    active_bpm: float = 120.0,
    beat_lockout_pct: float = 65.0,
    beat_threshold: float = 0.5,
) -> AudioAnalysisSource:
    """Create a minimal AudioAnalysisSource instance without opening a sound device."""
    obj = object.__new__(AudioAnalysisSource)
    obj._config = AudioConfig(
        active_bpm=active_bpm,
        beat_lockout_pct=beat_lockout_pct,
        beat_threshold=beat_threshold,
        beat_bass_gate=False,
    )
    obj._energy_lock = threading.Lock()
    obj._bass_energy_raw = 0.5
    obj._last_beat_ts = 0.0
    obj._breakdown_hold = False
    obj._bpm_history = deque(maxlen=24)
    obj._stable_bpm = None
    obj._bpm_last_sample_ts = 0.0
    obj._bpm_outlier_count = 0
    obj.beat_min_mel_index = 0
    obj.beat_max_mel_index = 4
    obj.beat_min_percent_diff = 0.5
    obj.beat_min_time_since = 0.1
    obj.beat_min_amplitude = 0.5
    obj.beat_power_history_len = int(obj._config.sample_rate * 0.2)
    obj.beat_power_history = deque([0.1] * obj.beat_power_history_len, maxlen=obj.beat_power_history_len)
    obj.beat_prev_time = 0.0
    obj.melbanks = SimpleNamespace(melbanks=[np.array([0.8, 0.8, 0.8, 0.8], dtype=np.float32)])
    obj.volume = lambda filtered=True: 0.8
    obj.bass_present = lambda: True
    return obj


def test_bpm_lockout_blocks_double_triggers(monkeypatch) -> None:
    src = _make_stub_audio(active_bpm=120.0, beat_lockout_pct=65.0)
    # At 120 BPM, 1 beat = 0.5s, 65% lockout = 0.325s
    now = [10.0]
    monkeypatch.setattr("ledfx.effects.audio.time.time", lambda: now[0])

    src.volume_beat_now.cache_clear()
    assert src.volume_beat_now() is True
    # Rolling window should scale to ~1 beat (0.5s * 60Hz = 30 samples)
    assert src.beat_power_history_len == 30

    # Refill low baseline so spike passes difference check, but 0.20s < 0.325s lockout
    src.beat_power_history = deque([0.1] * src.beat_power_history_len, maxlen=src.beat_power_history_len)
    now[0] = 10.20
    src.volume_beat_now.cache_clear()
    assert src.volume_beat_now() is False

    # After lockout expires (0.35s > 0.325s), beat fires again
    src.beat_power_history = deque([0.1] * src.beat_power_history_len, maxlen=src.beat_power_history_len)
    now[0] = 10.35
    src.volume_beat_now.cache_clear()
    assert src.volume_beat_now() is True


def test_detected_bpm_rejects_transient_outliers_and_freezes_on_breakdown(monkeypatch) -> None:
    src = _make_stub_audio(active_bpm=0.0)
    t_now = [100.0]
    raw_bpm = [128.0]
    monkeypatch.setattr("ledfx.effects.audio.time.monotonic", lambda: t_now[0])
    src._tempo = SimpleNamespace(
        get_bpm=lambda: raw_bpm[0],
        get_confidence=lambda: 0.8,
    )

    # Acquire initial stable BPM (3 readings at 128)
    for _ in range(3):
        t_now[0] += 0.3
        res = src.detected_bpm()
    assert res == 128.0

    # Single sudden jump to 170 BPM (>10% away) is rejected
    raw_bpm[0] = 170.0
    for _ in range(3):
        t_now[0] += 0.3
        assert src.detected_bpm() == 128.0

    # Breakdown hold freezes BPM even if tempo shifts
    src._breakdown_hold = True
    raw_bpm[0] = 132.0
    t_now[0] += 0.3
    assert src.detected_bpm() == 128.0
