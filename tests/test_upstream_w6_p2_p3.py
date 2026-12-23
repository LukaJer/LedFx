"""Unit tests for Wave 6 (remaining P2/P3 upstream ports):
- psutil broadcast detection (80a3ee9b)
- gap segments & MAX_GAP_PIXELS (c3c858ef)
- PreviewSampler & binary WS vis frames (8b09ba12, 2adde129)
- Demand lazy audio analysis & Drop Pulse (1c9b5a72, 733cc043)
- Resilient melbank & malformed/missing-device segments (d80c2f89, ea3bcd55, 932781bb)
"""

from __future__ import annotations

import asyncio
import struct
from types import SimpleNamespace

import numpy as np
import pytest
from pydantic import ValidationError

from ledfx.api.websocket import (
    VIS_BINARY_HEADER,
    VIS_BINARY_MAGIC,
    VIS_BINARY_VERSION,
    binary_vis_frame,
    why_not_binary,
)
from ledfx.configuration.lenient import lenient_validate
from ledfx.configuration.models import (
    LedFxConfig,
    MelbankConfig,
    MelbanksConfig,
    VirtualEntry,
)
from ledfx.effects.demand import READ_WITHIN_BLOCKS, Demand
from ledfx.effects.drop_pulse import DropPulse
from ledfx.events import Event, Events, VisualisationUpdateEvent
from ledfx.preview import PreviewSampler
from ledfx.utils import GAP, subnet_broadcast
from ledfx.virtuals import MAX_GAP_PIXELS, is_gap


def test_subnet_broadcast_ipv4_and_edge_cases():
    assert subnet_broadcast("192.168.1.42", "255.255.255.0") == "192.168.1.255"
    assert subnet_broadcast("10.0.0.1", "255.255.0.0") == "10.0.255.255"
    assert subnet_broadcast("127.0.0.1", "255.0.0.0") is None
    assert subnet_broadcast("192.168.1.1", "255.255.255.255") is None
    assert subnet_broadcast("192.168.1.1", "255.255.255.254") is None
    assert subnet_broadcast("192.168.1.1", None) is None
    assert subnet_broadcast("not-an-ip", "255.255.255.0") is None


def test_is_gap_and_max_gap_pixels():
    devices = {}
    assert is_gap(devices, GAP) is True
    assert is_gap(devices, "gap-my-virtual") is True
    assert is_gap(devices, "real-strip") is False
    assert MAX_GAP_PIXELS == 512 * 512


def test_preview_sampler_encodes_with_rgb_bytes_and_binary_frame():
    loop = asyncio.new_event_loop()
    try:
        host = SimpleNamespace(
            loop=loop,
            config=LedFxConfig(),
        )
        events = Events(host)
        host.events = events
        received: list[VisualisationUpdateEvent] = []
        events.add_listener(received.append, Event.VISUALISATION_UPDATE)
        sampler = PreviewSampler(host)
        pixels = np.array([[255, 0, 0], [0, 255, 0], [0, 0, 255]], dtype=np.uint8)
        assert sampler.wants(False, "v1") is True
        sampler.submit(False, "v1", pixels.copy(), 1)
        loop.run_until_complete(asyncio.sleep(0.05))
        sampler.close()

        assert len(received) == 1
        evt = received[0]
        assert evt.vis_id == "v1"
        assert evt.rgb == pixels.tobytes()
        assert "rgb" not in evt.to_dict()

        # Binary frame packing
        assert why_not_binary(7, Event.VISUALISATION_UPDATE, {"vis_id": "v1"}) is None
        assert why_not_binary("bad", Event.VISUALISATION_UPDATE, {"vis_id": "v1"}) is not None
        assert why_not_binary(7, Event.GRAPH_UPDATE, {"vis_id": "v1"}) is not None

        frame = binary_vis_frame(
            {"id": 7, "is_device": False, "shape": evt.shape, "pixels": evt.rgb}
        )
        magic, ver, flags, bpp, sub_id, rows, cols = struct.unpack(
            VIS_BINARY_HEADER, frame[:12]
        )
        assert (magic, ver, flags, bpp, sub_id, rows, cols) == (
            VIS_BINARY_MAGIC,
            VIS_BINARY_VERSION,
            0,
            3,
            7,
            1,
            3,
        )
        assert frame[12:] == pixels.tobytes()
    finally:
        loop.close()


def test_demand_lapses_after_read_within_blocks():
    d = Demand()
    assert d.lapsed is True
    assert d.next_block() is False
    assert d.read() is True
    assert d.lapsed is False
    for _ in range(READ_WITHIN_BLOCKS):
        assert d.next_block() is True
    assert d.next_block() is False
    assert d.lapsed is True


def test_melbank_config_validation_and_lenient_recovery():
    with pytest.raises(ValidationError):
        MelbankConfig(min_frequency=500, max_frequency=500)
    with pytest.raises(ValidationError):
        MelbanksConfig(max_frequencies=(20, 1000, 15000))
    with pytest.raises(ValidationError):
        MelbanksConfig(max_frequencies=(250, 15000))

    # Default fork 4-band split remains valid
    default_mb = MelbanksConfig()
    assert default_mb.max_frequencies == (250, 1000, 3500, 15000)


def test_lenient_drops_only_malformed_segments():
    quarantined: list[tuple[str, object, list[str]]] = []
    data = {
        "id": "v1",
        "config": {"name": "Strip"},
        "segments": [
            ["dev1", 0, 9, False],
            ["bad", "not_int", 9, False],
            ["dev2", 0, 19, True],
            "not_a_list",
        ],
    }
    entry = lenient_validate(
        VirtualEntry,
        data,
        "virtuals.0",
        lambda p, v, r: quarantined.append((p, v, r)),
    )
    assert entry is not None
    assert entry.segments == [["dev1", 0, 9, False], ["dev2", 0, 19, True]]
    assert len(quarantined) == 2


def test_drop_pulse_effect_registered():
    assert DropPulse.NAME == "Drop Pulse"
    assert DropPulse.CATEGORY == "Classic"
