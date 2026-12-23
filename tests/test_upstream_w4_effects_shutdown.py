"""Tests for Wave 4 upstream sync: FPS-independent effects, triggers, shutdown & event gating."""

from __future__ import annotations

import threading
from types import SimpleNamespace

import numpy as np
import pytest

from ledfx.api.websocket_stop import call_on_stop
from ledfx.configuration.models import AudioConfig
from ledfx.devices import Device
from ledfx.effects import LONGEST_STEP_SECONDS, USUAL_FRAME_RATE, Effect
from ledfx.effects.audio import AudioAnalysisSource
from ledfx.effects.math import ExpFilter
from ledfx.effects.random_flash import RandomFlashEffect
from ledfx.effects.real_strobe import TRIGGER_ACCESSORS, Strobe
from ledfx.effects.waiting import WaitingHits
from ledfx.events import Event, Events


def test_effect_steps_passed_and_pause_cap():
    eff = object.__new__(Effect)
    eff.passed = 1.0 / USUAL_FRAME_RATE
    eff._steps_due = 0.5
    assert eff.steps_passed == pytest.approx(1.0)
    assert eff.still_there(0.9) == pytest.approx(0.9)
    assert eff.whole_steps() == 1

    # At half frame rate, one frame advances ~2 steps
    eff.passed = 2.0 / USUAL_FRAME_RATE
    assert eff.steps_passed == pytest.approx(2.0)
    assert eff.still_there(0.9) == pytest.approx(0.81)

    # Pause cap in log_sec()
    eff._last_frame_time = 0.0
    eff.logsec = SimpleNamespace(log_sec=lambda now: None)
    eff.log_sec()
    assert eff.passed == pytest.approx(LONGEST_STEP_SECONDS)


def test_exp_filter_fractional_times():
    f1 = ExpFilter(val=0.0, alpha_decay=0.5, alpha_rise=0.5)
    f1.update(1.0)
    f1.update(1.0)

    f2 = ExpFilter(val=0.0, alpha_decay=0.5, alpha_rise=0.5)
    f2.update(1.0, times=2.0)

    assert f2.value == pytest.approx(f1.value)


def test_waiting_hits_drops_stale_hits_from_pause():
    hits = WaitingHits()
    hits.add(10.0)
    hits.add(10.05)
    # 5 seconds later: both hits are older than LONGEST_STEP_SECONDS
    assert hits.take(15.0) is False
    assert len(hits) == 0

    # Fresh hit within window is taken once
    hits.add(15.0)
    assert hits.take(15.05) is True
    assert hits.take(15.06) is False


def test_real_strobe_triggers_and_drums_accessor():
    assert set(TRIGGER_ACCESSORS.keys()) == {
        "volume beat",
        "tempo beat",
        "onset",
        "kick",
        "kick (filtered)",
        "snare",
        "hi-hat",
    }
    cfg = Strobe.Config(bass_strobe_trigger="kick (filtered)", strobe_trigger="hi-hat")
    assert cfg.bass_strobe_trigger == "kick (filtered)"
    assert cfg.strobe_trigger == "hi-hat"


def test_audio_analysis_drums_lazy_build_and_idle_drop():
    src = object.__new__(AudioAnalysisSource)
    src._config = AudioConfig()
    src._drums = None
    src._drums_pvoc = None
    src._drums_idle_frames = 0
    src._raw_audio_sample = np.zeros(500, dtype=np.float32)
    src.audio_sample = lambda raw=False: src._raw_audio_sample

    # Not built until first read
    src._drums_frame()
    assert src._drums is None

    # First read builds aubio.drums and returns 6 floats
    out = src.drums()
    assert out.shape == (6,)
    assert src._drums is not None
    assert isinstance(src.kick_now(), bool)
    assert isinstance(src.kick_filtered_now(), bool)
    assert isinstance(src.snare_now(), bool)
    assert isinstance(src.hat_now(), bool)
    assert isinstance(src.kick_probability(), float)

    # Idle drop after DRUMS_IDLE_S * sample_rate frames
    for _ in range(src._config.sample_rate + 2):
        src._drums_step.cache_clear()
        src._drums_frame()
    assert src._drums is None
    assert src._drums_pvoc is None


def test_random_flash_lights_at_least_one_led_on_short_strip():
    ledfx = SimpleNamespace(events=Events(SimpleNamespace(loop=None)))
    eff = RandomFlashEffect(
        ledfx,
        RandomFlashEffect.Config(
            hit_relative_size=10,
            hit_probability_per_sec=1.0,
            hit_duration=1.0,
            hit_color="#FFFFFF",
        ),
    )
    eff.pixels = np.zeros((4, 3), dtype=np.float64)
    eff.now = 10.0
    eff.last_time = 0.0
    eff.effect_loop()
    assert np.count_nonzero(eff.pixels.sum(axis=1) > 0) == 1


def test_device_flush_cleared_frame_sends_black_once():
    flushed: list[np.ndarray] = []

    class DummyDev(Device):
        def flush(self, data):
            flushed.append(data.copy())

    dev = object.__new__(DummyDev)
    dev._ledfx = SimpleNamespace(config=SimpleNamespace(flush_on_deactivate=True))
    dev._config = SimpleNamespace(name="test", pixel_count=4)
    dev._segments = [("v1", 0, 3)]
    dev._pixels = np.full((4, 3), 255.0)
    dev._active = True
    dev._blackouts = 0
    dev._blackouts_sent = 0
    dev.lock = threading.Lock()

    dev.clear_virtual_segments("v1")
    assert dev._blackouts == 1
    dev.flush_cleared_frame()
    assert len(flushed) == 1
    assert np.all(flushed[0] == 0)

    # Second call is a no-op
    dev.flush_cleared_frame()
    assert len(flushed) == 1


def test_events_may_have_listeners_filters_metadata():
    ev = Events(SimpleNamespace(loop=None))
    assert not ev.may_have_listeners(Event.GRAPH_UPDATE, {"graph_id": "melbank_0"})

    remove = ev.add_listener(
        lambda e: None, Event.GRAPH_UPDATE, {"graph_id": "melbank_3"}
    )
    assert not ev.may_have_listeners(Event.GRAPH_UPDATE, {"graph_id": "melbank_0"})
    assert ev.may_have_listeners(Event.GRAPH_UPDATE, {"graph_id": "melbank_3"})
    remove()
    assert not ev.may_have_listeners(Event.GRAPH_UPDATE, {"graph_id": "melbank_3"})


def test_call_on_stop_runs_immediately_when_stopping():
    from ledfx.events import LedFxShutdownEvent

    ev = Events(SimpleNamespace(loop=None))
    ledfx = SimpleNamespace(events=ev, stopping=True)
    called: list[bool] = []
    remove = call_on_stop(ledfx, lambda: called.append(True))
    assert called == [True]
    # Firing LEDFX_SHUTDOWN afterward must not invoke the callback a second time.
    ev.fire_event(LedFxShutdownEvent())
    assert called == [True]
    remove()


def test_config_backup_dedupe_ignores_split_domain_backups(tmp_path):
    from ledfx.configuration.store import backup_config_file

    cfg = tmp_path / "config.json"
    scenes = tmp_path / "scenes.json"
    cfg.write_text('{"a": 1}\n', encoding="utf-8")
    scenes.write_text('{"scenes": {}}\n', encoding="utf-8")

    b_cfg = backup_config_file(str(tmp_path), "DECODE")
    b_scenes = backup_config_file(
        str(tmp_path), "DECODE", source_filename="scenes.json"
    )
    assert b_cfg is not None and b_scenes is not None and b_cfg != b_scenes

    # A second backup of unchanged config.json must reuse b_cfg, not be
    # confused by config_backup_DECODE_scenes_*.json sorting higher.
    b_cfg_again = backup_config_file(str(tmp_path), "DECODE")
    assert b_cfg_again == b_cfg
