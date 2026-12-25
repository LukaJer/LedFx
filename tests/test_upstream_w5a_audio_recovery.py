"""Unit tests for Wave 5a (P1c Audio & Melbank recovery ports).

Covers:
- Atomic melbank swap between audio blocks (a4a2a48a)
- Silence volume returning None when closed or stale (48505379)
- Stable audio input IDs across ALSA card-number changes & duplicate names (a76a5d72)
- Re-listing devices after PortAudio restart in activate() (9a6d4829)
- PipeWireWatch disconnect/reconnect detection & skip-stop close (e6475a22)
- Late plug-in after boot with active subscriber (99ea5764)
- StallWatch backoff/reset & pipewire_route heuristics (b1cd6568)
"""

import asyncio
import os
import socket
import tempfile
import threading
import time
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest

from ledfx.audio_inputs import (
    find_again,
    find_input,
    find_same_card,
    find_very_same,
    input_id,
    list_inputs,
    recognised_name,
)
from ledfx.configuration.models import AudioConfig, MelbanksConfig
from ledfx.effects.audio import (
    VOLUME_VALID_SECONDS,
    AudioAnalysisSource,
    AudioInputSource,
    AudioReactiveEffect,
)
from ledfx.events import Events
from ledfx.pipewire_route import is_stalled_when_quiet
from ledfx.pipewire_watch import PipeWireWatch
from ledfx.stall_watch import STALL_CHECKS, SeenInput, StallWatch


def _make_dummy_ledfx():
    loop = asyncio.new_event_loop()
    cfg = SimpleNamespace(
        audio=AudioConfig(),
        melbanks=MelbanksConfig(),
        melbank_collection=[],
        sendspin_always_on=False,
        instance_id="test-instance",
    )
    return SimpleNamespace(
        loop=loop,
        events=Events(loop),
        config=cfg,
        config_store=MagicMock(),
        stopping=False,
        pipewire_is_away=lambda: False,
        dev_enabled=lambda: False,
        thread_executor=None,
    )


def test_atomic_melbank_swap_between_blocks():
    """change_melbanks builds off to the side; _update_melbanks swaps atomically."""
    ledfx = _make_dummy_ledfx()
    try:
        with patch.object(AudioInputSource, "activate", lambda self, **kw: None):
            src = AudioAnalysisSource(ledfx, AudioConfig().model_dump())
        old_melbanks = src.melbanks
        assert old_melbanks.melbanks_config.samples == 24

        new_cfg = MelbanksConfig(samples=12, coeffs_type="mel")
        src.change_melbanks(new_cfg)
        # Before the next audio block, self.melbanks is still the old instance
        assert src.melbanks is old_melbanks

        # On the next block, _update_melbanks swaps it in and updates indexes
        import aubio

        src._frequency_domain = aubio.cvec(src._config.fft_size)
        src._update_melbanks()
        assert src.melbanks is not old_melbanks
        assert src.melbanks.melbanks_config.samples == 12
        assert src._band_weights.shape[1] == 12
    finally:
        ledfx.loop.close()


def test_audio_reactive_effect_clears_cache_on_melbank_swap():
    """AudioReactiveEffect clears cached melbank props when audio.melbanks changes."""
    effect = AudioReactiveEffect.__new__(AudioReactiveEffect)
    effect.lock = threading.Lock()
    effect._melbank_cache_lock = threading.Lock()
    effect._melbank_cache = {}
    effect._indexed_melbanks = None
    effect._active = True
    mb1 = object()
    mb2 = object()
    effect.audio = SimpleNamespace(melbanks=mb1, unsubscribe=lambda cb: None)
    cleared = []
    effect.clear_melbank_freq_props = lambda: cleared.append(True)
    effect.audio_data_updated = lambda data: None

    effect._audio_data_updated()
    assert len(cleared) == 1
    assert effect._indexed_melbanks is mb1

    # Same melbanks: no extra clear
    effect._audio_data_updated()
    assert len(cleared) == 1

    # Swapped melbanks: clears again
    effect.audio.melbanks = mb2
    effect._audio_data_updated()
    assert len(cleared) == 2
    assert effect._indexed_melbanks is mb2
    effect._active = False


def test_measured_volume_none_when_closed_or_stale():
    """measured_volume() returns None when closed or no block within VOLUME_VALID_SECONDS."""
    ledfx = _make_dummy_ledfx()
    try:
        with patch.object(AudioInputSource, "activate", lambda self, **kw: None):
            src = AudioInputSource(ledfx, AudioConfig().model_dump())

        assert src.measured_volume() is None

        src._volume_filter.update(0.5)
        src._volume_measured_at = time.monotonic()

        # Stream closed -> None
        with patch.object(AudioInputSource, "stream_active", return_value=False):
            assert src.measured_volume() is None

        # Stream open and fresh -> filtered value
        with patch.object(AudioInputSource, "stream_active", return_value=True):
            assert src.measured_volume() == pytest.approx(src._volume_filter.value)

        # Stream open but stale -> None
        src._volume_measured_at = time.monotonic() - (VOLUME_VALID_SECONDS + 0.5)
        with patch.object(AudioInputSource, "stream_active", return_value=True):
            assert src.measured_volume() is None
    finally:
        ledfx.loop.close()


def test_audio_inputs_stable_id_across_alsa_replug_and_duplicates():
    """ALSA card number changes preserve id; duplicate names stay distinguishable."""
    assert recognised_name("ALSA: USB Audio (hw:2,0)") == "ALSA: USB Audio (hw:,0)"
    assert (
        input_id("ALSA: USB Audio (hw:2,0)") == input_id("ALSA: USB Audio (hw:5,0)")
    )

    before = list_inputs(
        {
            0: "ALSA: USB Mic (hw:1,0)",
            1: "ALSA: USB Mic (hw:2,0)",
            2: "PulseAudio: default",
        }
    )
    second_mic = before[1]
    assert before[0].id != second_mic.id

    # After replug, indexes shifted and card numbers changed
    after = list_inputs(
        {
            3: "PulseAudio: default",
            4: "ALSA: USB Mic (hw:4,0)",
            5: "ALSA: USB Mic (hw:7,0)",
        }
    )
    found = find_input(after, second_mic.full_name, second_mic.id, second_mic.index)
    assert found is not None
    assert found.index == 5

    # Same card still plugged in when another equal card is added before it
    still_plugged = list_inputs(
        {
            0: "ALSA: USB Mic (hw:0,0)",
            1: "ALSA: USB Mic (hw:1,0)",
            2: "ALSA: USB Mic (hw:2,0)",
        }
    )
    same_card = find_same_card(still_plugged, second_mic)
    assert same_card is not None
    assert same_card.full_name == "ALSA: USB Mic (hw:2,0)"
    assert find_again(still_plugged, second_mic) == same_card

    # find_very_same returns None if fewer identical devices remain
    only_one = list_inputs({0: "PulseAudio: USB Mic"})
    two = list_inputs({0: "PulseAudio: USB Mic", 1: "PulseAudio: USB Mic"})
    assert find_very_same(only_one, two[0]) is None


def test_sendspin_exact_name_no_partial_match():
    """SENDSPIN: names never partial-match a similarly named server."""
    with patch.object(
        AudioInputSource,
        "input_devices",
        return_value={0: "SENDSPIN: one more"},
    ):
        assert AudioInputSource.get_device_index_by_name("SENDSPIN: one") == -1
        assert AudioInputSource.get_device_index_by_name("SENDSPIN: one more") == 0


def test_late_plugin_opens_default_only_when_listening():
    """handle_device_list_change opens default input when no device was tracked if listening."""
    ledfx = _make_dummy_ledfx()
    try:
        with patch.object(AudioInputSource, "activate", lambda self, **kw: None):
            src = AudioInputSource(ledfx, AudioConfig().model_dump())

        activated = []
        with (
            patch.object(AudioInputSource, "refresh_device_list", return_value=False),
            patch.object(AudioInputSource, "_last_device_name", None),
            patch.object(AudioInputSource, "_last_active", None),
            patch.object(
                src, "activate", side_effect=lambda **kw: activated.append(True)
            ),
        ):
            # No subscribers: stays closed
            src.handle_device_list_change()
            assert activated == []

            # Add subscriber: opens default on device list change
            src._callbacks.append(lambda: None)
            src.handle_device_list_change()
            assert activated == [True]
    finally:
        ledfx.loop.close()


def test_deactivate_skips_stop_when_pipewire_away():
    """When PipeWire is away, deactivate closes the stream without calling stop()."""
    ledfx = _make_dummy_ledfx()
    ledfx.pipewire_is_away = lambda: True
    try:
        with patch.object(AudioInputSource, "activate", lambda self, **kw: None):
            src = AudioInputSource(ledfx, AudioConfig().model_dump())

        fake_stream = MagicMock()
        AudioInputSource._stream = fake_stream
        AudioInputSource._audio_stream_active = True

        src.deactivate()
        fake_stream.stop.assert_not_called()
        fake_stream.close.assert_called_once()
    finally:
        AudioInputSource._stream = None
        AudioInputSource._audio_stream_active = False
        ledfx.loop.close()


def test_pipewire_route_linux_heuristics():
    """ALSA hw: cards count as stalled when quiet; PipeWire ALSA plugins do not."""
    with patch("ledfx.pipewire_route.sys.platform", "linux"):
        assert is_stalled_when_quiet("ALSA", "Scarlett 2i2 (hw:1,0)") is True
        assert is_stalled_when_quiet("ALSA", "pipewire") is False
        assert is_stalled_when_quiet("ALSA", "default") is False


def test_stall_watch_triggers_and_backs_off():
    """StallWatch triggers reopen after STALL_CHECKS quiet ticks and backs off on tried()."""
    loop = asyncio.new_event_loop()
    try:
        state = {"blocks": 10, "stream": object(), "ended": False, "should_send": True}
        reopens: list[SeenInput] = []

        def see():
            return SeenInput(
                chosen=1,
                stream=state["stream"],
                blocks=state["blocks"],
                ended=state["ended"],
                should_send=state["should_send"],
            )

        watch = StallWatch(loop, see, reopens.append)
        # First check sees blocks=10 (differs from initial 0) -> resets missed
        watch._check()
        assert reopens == []

        # STALL_CHECKS consecutive checks with no new blocks -> triggers reopen
        for _ in range(STALL_CHECKS):
            watch._check()
        assert len(reopens) == 1

        # Backoff doubles patience
        watch.tried()
        assert watch._patience == STALL_CHECKS * 2

        # New block arrives -> resets stalled state and patience
        state["blocks"] = 11
        watch._check()
        assert watch._stalled is False
        assert watch._patience == STALL_CHECKS
        watch.stop()
    finally:
        loop.close()


@pytest.mark.asyncio
async def test_pipewire_watch_detects_server_restart():
    """PipeWireWatch calls on_restart after the Unix socket drops and returns."""
    with tempfile.TemporaryDirectory() as tmpdir:
        sock_path = os.path.join(tmpdir, "pipewire-0")
        server1 = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        server1.bind(sock_path)
        server1.listen(1)
        server1.setblocking(False)

        restarted = asyncio.Event()

        with (
            patch("ledfx.pipewire_watch.RETRY_SECONDS", 0.02),
            patch("ledfx.pipewire_watch.SETTLE_SECONDS", 0.05),
            patch("ledfx.pipewire_watch.LONGEST_WAIT_SECONDS", 5.0),
        ):
            watch = PipeWireWatch(sock_path, restarted.set)
            watch.start()
            loop = asyncio.get_running_loop()
            conn1, _ = await asyncio.wait_for(loop.sock_accept(server1), timeout=2.0)
            assert watch.is_away is False

            # Simulate PipeWire dying
            conn1.close()
            server1.close()
            os.unlink(sock_path)
            await asyncio.sleep(0.05)
            assert watch.is_away is True

            # Simulate PipeWire coming back
            server2 = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            server2.bind(sock_path)
            server2.listen(1)
            server2.setblocking(False)
            conn2, _ = await asyncio.wait_for(loop.sock_accept(server2), timeout=2.0)

            await asyncio.wait_for(restarted.wait(), timeout=2.0)
            await watch.stop()
            conn2.close()
            server2.close()


def test_portaudio_restart_relists_devices_and_opens_new_index():
    """After PortAudio reinit, activate() re-reads devices and opens the moved index."""
    ledfx = _make_dummy_ledfx()
    try:
        hostapis = ({"name": "ALSA"},)
        devs_before = (
            {"hostapi": 0, "name": "Other (hw:0,0)", "max_input_channels": 1, "default_samplerate": 44100},
            {"hostapi": 0, "name": "USB Mic (hw:2,0)", "max_input_channels": 1, "default_samplerate": 44100},
        )
        devs_after = (
            {"hostapi": 0, "name": "USB Mic (hw:5,0)", "max_input_channels": 1, "default_samplerate": 44100},
            {"hostapi": 0, "name": "Other (hw:0,0)", "max_input_channels": 1, "default_samplerate": 44100},
        )
        state = {"reinited": False, "opened_devices": []}

        class FakeStream:
            def __init__(self, device, **kwargs):
                if not state["reinited"]:
                    raise OSError("initial open failed")
                state["opened_devices"].append(device)
                self.active = True

            def start(self):
                pass

            def stop(self):
                pass

            def close(self):
                pass

        fake_sd = SimpleNamespace(
            PortAudioError=OSError,
            InputStream=FakeStream,
            _terminate=lambda: None,
            _initialize=lambda: state.__setitem__("reinited", True),
            query_hostapis=lambda: hostapis,
            query_devices=lambda: devs_after if state["reinited"] else devs_before,
            default=SimpleNamespace(device={"input": 1, "output": -1}),
        )

        with patch("ledfx.effects.audio.sd", fake_sd):
            src = AudioInputSource(
                ledfx,
                {
                    **AudioConfig().model_dump(),
                    "audio_device": 1,
                    "audio_device_name": "ALSA: USB Mic (hw:2,0)",
                    "audio_device_id": input_id("ALSA: USB Mic (hw:2,0)"),
                },
            )
            src._audio = fake_sd
            src.activate()
            assert state["reinited"] is True
            # Opened the moved USB Mic at index 0, NOT stale index 1 ("Other")
            assert state["opened_devices"] == [0]
            src.deactivate()
    finally:
        AudioInputSource._stream = None
        AudioInputSource._audio_stream_active = False
        ledfx.loop.close()


@pytest.mark.asyncio
async def test_pipewire_watch_calls_on_away_on_timeout_then_on_restart():
    """PipeWireWatch fires on_away at LONGEST_WAIT_SECONDS and on_restart when back."""
    with tempfile.TemporaryDirectory() as tmpdir:
        sock_path = os.path.join(tmpdir, "pipewire-0")
        server1 = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        server1.bind(sock_path)
        server1.listen(1)
        server1.setblocking(False)

        away_event = asyncio.Event()
        restarted_event = asyncio.Event()

        with (
            patch("ledfx.pipewire_watch.RETRY_SECONDS", 0.02),
            patch("ledfx.pipewire_watch.SETTLE_SECONDS", 0.05),
            patch("ledfx.pipewire_watch.LONGEST_WAIT_SECONDS", 0.06),
        ):
            watch = PipeWireWatch(
                sock_path, restarted_event.set, on_away=away_event.set
            )
            watch.start()
            loop = asyncio.get_running_loop()
            conn1, _ = await asyncio.wait_for(loop.sock_accept(server1), timeout=2.0)

            # Drop PipeWire and wait past LONGEST_WAIT_SECONDS
            conn1.close()
            server1.close()
            os.unlink(sock_path)

            await asyncio.wait_for(away_event.wait(), timeout=2.0)
            assert not restarted_event.is_set()
            assert watch.is_away is True

            # Bring PipeWire back -> on_restart fires
            server2 = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            server2.bind(sock_path)
            server2.listen(1)
            server2.setblocking(False)
            conn2, _ = await asyncio.wait_for(loop.sock_accept(server2), timeout=2.0)

            await asyncio.wait_for(restarted_event.wait(), timeout=2.0)
            await watch.stop()
            assert watch._connection is None
            conn2.close()
            server2.close()


def test_only_chosen_verifies_device_by_name_even_without_list_again():
    """activate(only_chosen=True, list_again=False) still checks stable id/name."""
    ledfx = _make_dummy_ledfx()
    try:
        hostapis = ({"name": "ALSA"},)
        # USB Mic moved from index 1 to index 0; index 1 is now Other
        devs = (
            {"hostapi": 0, "name": "USB Mic (hw:5,0)", "max_input_channels": 1, "default_samplerate": 44100},
            {"hostapi": 0, "name": "Other (hw:0,0)", "max_input_channels": 1, "default_samplerate": 44100},
        )
        opened: list[int] = []

        class FakeStream:
            def __init__(self, device, **kwargs):
                opened.append(device)
                self.active = True

            def start(self):
                pass

            def stop(self):
                pass

            def close(self):
                pass

        fake_sd = SimpleNamespace(
            PortAudioError=OSError,
            InputStream=FakeStream,
            _terminate=lambda: None,
            _initialize=lambda: None,
            query_hostapis=lambda: hostapis,
            query_devices=lambda: devs,
            default=SimpleNamespace(device={"input": 1, "output": -1}),
        )

        with patch("ledfx.effects.audio.sd", fake_sd):
            src = AudioInputSource(
                ledfx,
                {
                    **AudioConfig().model_dump(),
                    "audio_device": 1,
                    "audio_device_name": "ALSA: USB Mic (hw:2,0)",
                    "audio_device_id": input_id("ALSA: USB Mic (hw:2,0)"),
                },
            )
            # Simulate index drift after init without list_again=True
            src._set_config(audio_device=1)
            src._audio = fake_sd
            src.activate(only_chosen=True, list_again=False)
            assert opened == [0]
            src.deactivate()
    finally:
        AudioInputSource._stream = None
        AudioInputSource._audio_stream_active = False
        ledfx.loop.close()


def test_deactivate_survives_close_error_and_clears_volume_timestamp():
    """deactivate() logs and ignores stream close errors and clears _volume_measured_at."""
    ledfx = _make_dummy_ledfx()
    try:
        src = AudioInputSource.__new__(AudioInputSource)
        src._ledfx = ledfx
        src._volume_measured_at = time.monotonic()

        broken_stream = MagicMock()
        broken_stream.stop.side_effect = OSError("PortAudio device unplugged")
        AudioInputSource._stream = broken_stream
        AudioInputSource._audio_stream_active = True

        # Must not raise
        src.deactivate()
        assert AudioInputSource._stream is None
        assert AudioInputSource._audio_stream_active is False
        assert src._volume_measured_at is None
    finally:
        AudioInputSource._stream = None
        AudioInputSource._audio_stream_active = False
        ledfx.loop.close()
