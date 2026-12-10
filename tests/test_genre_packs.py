import json
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from pydantic import ValidationError

from ledfx.api.genre_packs import GenrePacksEndpoint
from ledfx.configuration.models import EnergyRange, GenrePack, LedFxConfig


def _make_request(payload: object) -> MagicMock:
    req = MagicMock()

    async def _json() -> object:
        return payload

    req.json = _json
    return req


def _make_endpoint() -> tuple[GenrePacksEndpoint, LedFxConfig, list[bool]]:
    cfg = LedFxConfig()
    saves: list[bool] = []
    config_store = SimpleNamespace(
        read_only=False,
        request_save=lambda: saves.append(True),
    )
    ledfx = SimpleNamespace(config=cfg, config_store=config_store)
    return GenrePacksEndpoint(ledfx), cfg, saves


def test_energy_range_validation() -> None:
    er = EnergyRange(speed_min=0.1, speed_mid=0.4, speed_max=0.9)
    assert er.speed_min == 0.1
    assert er.speed_mid == 0.4
    assert er.speed_max == 0.9

    with pytest.raises(ValidationError):
        EnergyRange(speed_min=0.8, speed_max=0.2)

    with pytest.raises(ValidationError):
        EnergyRange(speed_min=0.2, speed_mid=0.9, speed_max=0.7)

    with pytest.raises(ValidationError):
        EnergyRange(decay_min=0.3, decay_mid=0.1, decay_max=0.8)


@pytest.mark.asyncio
async def test_genre_packs_crud_and_reset() -> None:
    ep, cfg, saves = _make_endpoint()

    # GET seeds the 4 built-in packs
    resp = await ep.get()
    body = json.loads(resp.text)
    assert body["status"] == "success"
    assert set(body["packs"].keys()) == {"house", "dnb", "techno", "warehouse"}
    assert body["active_genre_pack_id"] == ""
    assert len(saves) == 1

    # POST creates and activates a custom pack
    resp = await ep.post(
        _make_request(
            {
                "name": "Acid Peak",
                "color": "#10b981",
                "energy_range": {
                    "speed_min": 0.3,
                    "speed_mid": 0.65,
                    "speed_max": 0.95,
                },
                "palettes": ["Aqua Acid", "Acid 303"],
                "activate": True,
            }
        )
    )
    body = json.loads(resp.text)
    assert body["status"] == "success"
    assert body["id"] == "acid-peak"
    assert cfg.active_genre_pack_id == "acid-peak"
    assert cfg.genre_packs["acid-peak"].energy_range.speed_mid == 0.65

    # POST rejects inverted range
    bad = await ep.post(
        _make_request(
            {
                "name": "Bad Pack",
                "energy_range": {"speed_min": 0.9, "speed_max": 0.2},
            }
        )
    )
    assert json.loads(bad.text)["status"] == "failed"

    # PUT switches active pack
    resp = await ep.put(_make_request({"id": "house"}))
    assert json.loads(resp.text)["active_genre_pack_id"] == "house"
    assert cfg.active_genre_pack_id == "house"

    # Modify built-in house pack, then reset defaults
    await ep.post(
        _make_request(
            {
                "id": "house",
                "name": "House Edited",
                "energy_range": {"speed_min": 0.5, "speed_max": 0.9},
            }
        )
    )
    assert cfg.genre_packs["house"].name == "House Edited"

    resp = await ep.put(_make_request({"action": "reset_defaults"}))
    assert json.loads(resp.text)["status"] == "success"
    assert cfg.genre_packs["house"].name == "House"
    # Custom pack is preserved
    assert "acid-peak" in cfg.genre_packs

    # DELETE custom pack
    resp = await ep.delete(_make_request({"id": "acid-peak"}))
    assert json.loads(resp.text)["status"] == "success"
    assert "acid-peak" not in cfg.genre_packs

    # Verify GenrePack round-trip serialization
    p = GenrePack.model_validate(cfg.genre_packs["house"].model_dump(mode="json"))
    assert p.name == "House"
