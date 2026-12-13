from __future__ import annotations

import json
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from ledfx.api.live_settings import LiveSettingsEndpoint
from ledfx.configuration.models import LedFxConfig, LiveSettingsConfig
from ledfx.configuration.store import ConfigStore


def _make_endpoint():
    cfg = LedFxConfig()
    store = MagicMock(spec=ConfigStore)
    store.read_only = False
    ledfx = SimpleNamespace(config=cfg, config_store=store, safe_mode=False)
    return LiveSettingsEndpoint(ledfx), cfg, store


@pytest.mark.asyncio
async def test_live_settings_get_and_partial_put_merge():
    ep, cfg, store = _make_endpoint()

    resp = await ep.get()
    body = json.loads(resp.text)
    assert body["status"] == "success"
    assert body["live_settings"]["smokeInterval"] == 90.0
    assert body["live_settings"]["strobeDmx"] is True
    assert body["live_settings"]["sceneTriggers"] == {}

    # Partial update 1: Smoke/Strobe from dmx.js
    req1 = MagicMock()

    async def _json1():
        return {"smokeInterval": 45, "strobeTubes": True, "strobeRate": 180}

    req1.json = _json1
    resp1 = await ep.put(req1)
    body1 = json.loads(resp1.text)
    assert body1["status"] == "success"
    assert cfg.live_settings.smokeInterval == 45.0
    assert cfg.live_settings.strobeTubes is True
    assert cfg.live_settings.strobeRate == 180
    assert store.request_save.call_count == 1

    # Partial update 2: sceneTriggers & autoBreak from hype-drop.js must NOT clobber Smoke/Strobe
    req2 = MagicMock()

    async def _json2():
        return {
            "autoBreak": True,
            "autoDrop": True,
            "sceneTriggers": {
                "libelle": {
                    "breakScene": "chill-break",
                    "dropScene": "peak-drop",
                    "hitScene": "strobe-hit",
                }
            },
        }

    req2.json = _json2
    resp2 = await ep.put(req2)
    body2 = json.loads(resp2.text)
    assert body2["status"] == "success"
    assert isinstance(cfg.live_settings, LiveSettingsConfig)
    assert cfg.live_settings.smokeInterval == 45.0
    assert cfg.live_settings.strobeTubes is True
    assert cfg.live_settings.autoBreak is True
    assert cfg.live_settings.autoDrop is True
    assert cfg.live_settings.sceneTriggers["libelle"].breakScene == "chill-break"
    assert cfg.live_settings.sceneTriggers["libelle"].dropScene == "peak-drop"
    assert cfg.live_settings.sceneTriggers["libelle"].hitScene == "strobe-hit"
    assert store.request_save.call_count == 2
