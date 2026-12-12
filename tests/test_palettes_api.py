import json
from types import SimpleNamespace

import pytest

from ledfx.api.palettes import (
    PalettesEndpoint,
    _normalize_palette,
    default_palettes,
    ensure_palettes,
)
from ledfx.configuration.models import ColorPalette, LedFxConfig


class _FakeConfigStore:
    def __init__(self) -> None:
        self.read_only = False
        self.save_count = 0

    def request_save(self) -> None:
        self.save_count += 1


class _FakeRequest:
    def __init__(self, payload: object) -> None:
        self._payload = payload

    async def json(self) -> object:
        return self._payload


def _make_endpoint() -> tuple[PalettesEndpoint, SimpleNamespace]:
    config_model = LedFxConfig()
    store = _FakeConfigStore()
    fake_ledfx = SimpleNamespace(
        config=config_model,
        config_store=store,
        safe_mode=False,
    )
    ep = PalettesEndpoint(fake_ledfx)
    return ep, fake_ledfx


def test_default_palettes_and_normalization() -> None:
    defaults = default_palettes()
    assert len(defaults) >= 40
    names = [p.name for p in defaults]
    assert names == sorted(names, key=str.casefold)
    for p in defaults:
        assert p.bg.startswith("#") and len(p.bg) == 7
        assert p.low.startswith("#") and p.high.startswith("#")

    # Legacy colors fallback + alt validation (invalid alt keys dropped)
    legacy = _normalize_palette(
        {
            "name": "Legacy Test",
            "colors": ["#112233", "#445566", "#778899", "#aabbcc"],
            "alt": {"low": "#ff0000", "bogus": "#00ff00", "high": "not-a-hex"},
            "group": "Cold Steel",
            "variant_label": "II",
        }
    )
    assert isinstance(legacy, ColorPalette)
    assert legacy.bg == "#112233"
    assert legacy.low == "#112233"
    assert legacy.low_mid == "#445566"
    assert legacy.high_mid == "#778899"
    assert legacy.high == "#aabbcc"
    assert legacy.alt == {"low": "#ff0000"}
    assert legacy.group == "Cold Steel"
    assert legacy.variant_label == "II"


@pytest.mark.asyncio
async def test_palettes_endpoint_crud() -> None:
    ep, fake_ledfx = _make_endpoint()

    # GET seeds defaults
    resp = await ep.get()
    body = json.loads(resp.text or "{}")
    assert body["status"] == "success"
    initial_count = len(body["palettes"])
    assert initial_count >= 40
    assert fake_ledfx.config_store.save_count == 1

    # Upsert new grouped variant with diagonal-split alt color
    upsert_req = _FakeRequest(
        {
            "action": "upsert",
            "palette": {
                "name": "Cold Steel Amber",
                "bg": "#06101f",
                "low": "#143866",
                "low_mid": "#1d4e89",
                "high_mid": "#5aa9e6",
                "high": "#ff9f1c",
                "alt": {"low_mid": "#ffe08a"},
                "group": "Cold Steel",
                "variant_label": "II",
            },
        }
    )
    resp = await ep.post(upsert_req)  # type: ignore[arg-type]
    body = json.loads(resp.text or "{}")
    assert body["status"] == "success"
    assert len(body["palettes"]) == initial_count + 1
    saved = next(p for p in body["palettes"] if p["name"] == "Cold Steel Amber")
    assert saved["group"] == "Cold Steel"
    assert saved["alt"] == {"low_mid": "#ffe08a"}

    # Delete a built-in palette then restore defaults
    del_resp = await ep.post(
        _FakeRequest({"action": "delete", "name": "Warm Amber"})  # type: ignore[arg-type]
    )
    del_body = json.loads(del_resp.text or "{}")
    assert del_body["status"] == "success"
    assert not any(p["name"] == "Warm Amber" for p in del_body["palettes"])

    restore_resp = await ep.post(
        _FakeRequest({"action": "restore_defaults"})  # type: ignore[arg-type]
    )
    restore_body = json.loads(restore_resp.text or "{}")
    assert restore_body["status"] == "success"
    assert restore_body["added"] == 1
    assert any(p["name"] == "Warm Amber" for p in restore_body["palettes"])
    # User's custom variant is preserved
    assert any(p["name"] == "Cold Steel Amber" for p in restore_body["palettes"])
    assert len(ensure_palettes(fake_ledfx)) == initial_count + 1  # type: ignore[arg-type]
