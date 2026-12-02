import json
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from ledfx.api.layouts import LayoutsEndpoint
from ledfx.configuration.models import (
    LayoutProfile,
    LayoutVirtualMapping,
    LedFxConfig,
    Segment,
    VirtualConfig,
)


def _make_request(payload: object) -> MagicMock:
    req = MagicMock()

    async def _json() -> object:
        return payload

    req.json = _json
    return req


def test_layout_profile_model_validates() -> None:
    cfg = LedFxConfig(
        active_layout_id="pillars",
        layout_profiles={
            "pillars": LayoutProfile(
                name="10 Pillars",
                scene_tag="pillars",
                virtuals={
                    "all": LayoutVirtualMapping(
                        rows=2, segments=[["wled-1", 0, 9, False]]
                    )
                },
            )
        },
    )
    assert cfg.active_layout_id == "pillars"
    assert cfg.layout_profiles["pillars"].virtuals["all"].rows == 2


@pytest.mark.asyncio
async def test_layouts_endpoint_crud_and_apply() -> None:
    cfg = LedFxConfig()
    v_cfg = VirtualConfig(name="Matrix", rows=1)
    virtual = SimpleNamespace(
        id="matrix",
        is_device=False,
        config=v_cfg,
        segments=[Segment("wled-1", 0, 9, False)],
        validate_segment=lambda seg: tuple(seg),
    )

    set_config_calls: list[tuple[str, VirtualConfig]] = []
    set_segments_calls: list[tuple[str, list[Segment]]] = []

    def _set_config(vid: str, new_cfg: VirtualConfig) -> object:
        set_config_calls.append((vid, new_cfg))
        virtual.config = new_cfg
        return virtual

    def _set_segments(vid: str, segs: list[Segment]) -> object:
        set_segments_calls.append((vid, segs))
        virtual.segments = segs
        return virtual

    ledfx = SimpleNamespace(
        config=cfg,
        config_store=SimpleNamespace(request_save=MagicMock(), read_only=False, error=None),
        virtuals=SimpleNamespace(
            values=lambda: [virtual],
            get=lambda vid: virtual if vid == "matrix" else None,
            set_config=_set_config,
            set_segments=_set_segments,
        ),
    )
    ep = LayoutsEndpoint(ledfx)

    # POST snapshot
    resp = await ep.post(
        _make_request({"name": "2x5 Grid", "scene_tag": "grid", "snapshot": True})
    )
    body = json.loads(resp.text)
    assert body["status"] == "success"
    layout_id = body["layout"]["id"]
    assert layout_id in cfg.layout_profiles
    assert cfg.layout_profiles[layout_id].scene_tag == "grid"
    assert cfg.layout_profiles[layout_id].virtuals["matrix"].segments == [
        ["wled-1", 0, 9, False]
    ]

    # Modify stored mapping and PUT apply
    cfg.layout_profiles[layout_id].virtuals["matrix"] = LayoutVirtualMapping(
        rows=2, grouping=4, segments=[["wled-1", 0, 9, True]]
    )
    resp = await ep.put(_make_request({"id": layout_id}))
    applied_body = json.loads(resp.text)
    assert applied_body["status"] == "success"
    assert applied_body["applied"] == ["matrix"]
    assert len(set_config_calls) == 1
    assert set_config_calls[0][1].rows == 2
    assert set_config_calls[0][1].grouping == 4
    assert set_segments_calls[0][1] == [Segment("wled-1", 0, 9, True)]

    # GET
    resp = await ep.get()
    get_body = json.loads(resp.text)
    assert get_body["active_layout_id"] == layout_id
    assert layout_id in get_body["layouts"]

    # DELETE
    resp = await ep.delete(_make_request({"id": layout_id}))
    del_body = json.loads(resp.text)
    assert del_body["status"] == "success"
    assert layout_id not in cfg.layout_profiles
    assert cfg.active_layout_id == ""


@pytest.mark.asyncio
async def test_layouts_metadata_update_rollback_and_safemode() -> None:
    from ledfx.errors import Invalid, SafeMode

    cfg = LedFxConfig()
    v1 = SimpleNamespace(
        id="v1",
        is_device=False,
        config=VirtualConfig(name="V1", rows=1, grouping=1),
        segments=[Segment("wled-1", 0, 9, False)],
        validate_segment=lambda seg: tuple(seg),
    )
    v2 = SimpleNamespace(
        id="v2",
        is_device=False,
        config=VirtualConfig(name="V2", rows=1, grouping=1),
        segments=[Segment("wled-2", 0, 9, False)],
        validate_segment=lambda seg: tuple(seg),
    )
    vmap = {"v1": v1, "v2": v2}

    def _set_config(vid: str, new_cfg: VirtualConfig) -> object:
        vmap[vid].config = new_cfg
        return vmap[vid]

    def _set_segments(vid: str, segs: list[Segment]) -> object:
        if vid == "v2" and segs and segs[0][3] is True:
            raise Invalid("invalid segment on v2")
        vmap[vid].segments = segs
        return vmap[vid]

    store = SimpleNamespace(request_save=MagicMock(), read_only=False, error=None)
    ledfx = SimpleNamespace(
        config=cfg,
        config_store=store,
        virtuals=SimpleNamespace(
            values=lambda: [v1, v2],
            get=lambda vid: vmap.get(vid),
            set_config=_set_config,
            set_segments=_set_segments,
        ),
    )
    ep = LayoutsEndpoint(ledfx)

    # Create layout with snapshot
    resp = await ep.post(_make_request({"name": "Main", "snapshot": True}))
    lid = json.loads(resp.text)["layout"]["id"]
    orig_segs = dict(cfg.layout_profiles[lid].virtuals)

    # H3: metadata-only update by id without snapshot preserves stored virtuals
    v1.segments = [Segment("wled-1", 0, 4, False)]
    resp = await ep.post(_make_request({"id": lid, "scene_tag": "front"}))
    assert json.loads(resp.text)["status"] == "success"
    assert cfg.layout_profiles[lid].scene_tag == "front"
    assert cfg.layout_profiles[lid].virtuals == orig_segs

    # H2: partial PUT failure rolls back v1
    cfg.active_layout_id = ""
    v1.segments = [Segment("wled-1", 0, 4, False)]
    cfg.layout_profiles[lid].virtuals["v1"] = LayoutVirtualMapping(
        rows=2, grouping=4, segments=[["wled-1", 0, 9, True]]
    )
    cfg.layout_profiles[lid].virtuals["v2"] = LayoutVirtualMapping(
        rows=1, grouping=1, segments=[["wled-2", 0, 9, True]]
    )
    resp = await ep.put(_make_request({"id": lid}))
    assert json.loads(resp.text)["status"] == "failed"
    assert v1.config.rows == 1
    assert v1.config.grouping == 1
    assert v1.segments == [Segment("wled-1", 0, 4, False)]
    assert cfg.active_layout_id == ""

    # H4: SafeMode blocks POST/PUT/DELETE
    store.read_only = True
    with pytest.raises(SafeMode):
        await ep.post(_make_request({"id": lid, "scene_tag": "blocked"}))
    with pytest.raises(SafeMode):
        await ep.put(_make_request({"id": lid}))
    with pytest.raises(SafeMode):
        await ep.delete(_make_request({"id": lid}))


def _validate_segment(seg: object) -> tuple[object, ...]:
    return tuple(seg) if isinstance(seg, (list, tuple)) else ()


def _resp_json(resp: object) -> dict[str, object]:
    text = getattr(resp, "text", None) or "{}"
    parsed = json.loads(str(text))
    return parsed if isinstance(parsed, dict) else {}


def test_layout_profile_inheritance_fields_validation() -> None:
    from pydantic import ValidationError

    # Existing layouts without new fields keep empty defaults
    legacy = LayoutProfile(name="Legacy")
    assert legacy.parent_layout_id == ""
    assert legacy.role_map == {}
    assert legacy.orientation == ""

    # Child layout validates valid orientation & role_map
    child = LayoutProfile(
        name="Pair 2",
        parent_layout_id="front",
        role_map={"front-pillars": "pair-2-pillars"},
        orientation="horizontal",
        devices=["wledbb08", "wledbb09"],
    )
    assert child.parent_layout_id == "front"
    assert child.role_map == {"front-pillars": "pair-2-pillars"}
    assert child.orientation == "horizontal"

    with pytest.raises(ValidationError):
        LayoutProfile.model_validate({"name": "Bad", "orientation": "diagonal"})


@pytest.mark.asyncio
async def test_layouts_provision_from_parent_and_rollback() -> None:
    from ledfx.errors import Invalid
    from ledfx.utils import generate_id

    cfg = LedFxConfig(
        layout_profiles={
            "front": LayoutProfile(
                name="Front",
                scene_tag="front",
                devices=["dev-a", "dev-b"],
                virtuals={
                    "front-pillars": LayoutVirtualMapping(
                        rows=1,
                        grouping=4,
                        segments=[
                            ["dev-a", 0, 35, False],
                            ["dev-b", 0, 35, True],
                        ],
                    ),
                    "front-matrix": LayoutVirtualMapping(
                        rows=2,
                        grouping=1,
                        segments=[
                            ["dev-a", 0, 35, False],
                            ["dev-b", 0, 35, False],
                        ],
                    ),
                },
            )
        }
    )

    front_pillars = SimpleNamespace(
        id="front-pillars",
        is_device=False,
        config=VirtualConfig(name="Front Pillars", rows=1, grouping=4),
        segments=[Segment("dev-a", 0, 35, False), Segment("dev-b", 0, 35, True)],
        validate_segment=_validate_segment,
    )
    front_matrix = SimpleNamespace(
        id="front-matrix",
        is_device=False,
        config=VirtualConfig(name="Front Matrix", rows=2, grouping=1, rotate=1),
        segments=[Segment("dev-a", 0, 35, False), Segment("dev-b", 0, 35, False)],
        validate_segment=_validate_segment,
    )
    vmap: dict[str, SimpleNamespace] = {
        "front-pillars": front_pillars,
        "front-matrix": front_matrix,
    }
    fail_matrix_segments = False

    def _add(v_cfg: VirtualConfig) -> SimpleNamespace:
        vid = generate_id(v_cfg.name)
        idx = 1
        base = vid
        while vid in vmap:
            vid = f"{base}-{idx}"
            idx += 1
        obj = SimpleNamespace(
            id=vid,
            is_device=False,
            config=v_cfg,
            segments=list[Segment](),
            validate_segment=_validate_segment,
        )
        vmap[vid] = obj
        return obj

    def _remove(vid: str) -> None:
        vmap.pop(vid, None)

    def _get(vid: str) -> SimpleNamespace | None:
        return vmap.get(vid)

    def _set_config(vid: str, new_cfg: VirtualConfig) -> object:
        vmap[vid].config = new_cfg
        return vmap[vid]

    def _set_segments(vid: str, segs: list[Segment]) -> object:
        if fail_matrix_segments and vid.endswith("matrix"):
            raise Invalid("device offline")
        vmap[vid].segments = segs
        return vmap[vid]

    ledfx = SimpleNamespace(
        config=cfg,
        config_store=SimpleNamespace(request_save=MagicMock(), read_only=False, error=None),
        virtuals=SimpleNamespace(
            values=lambda: list(vmap.values()),
            get=_get,
            add=_add,
            remove=_remove,
            set_config=_set_config,
            set_segments=_set_segments,
        ),
    )
    ep = LayoutsEndpoint(ledfx)

    # Error: unknown parent_layout_id
    resp = await ep.post(
        _make_request(
            {
                "name": "Pair Bad",
                "parent_layout_id": "missing",
                "devices": ["dev-c", "dev-d"],
                "provision_from_parent": True,
            }
        )
    )
    assert _resp_json(resp)["status"] == "failed"

    # Error: wrong device count
    resp = await ep.post(
        _make_request(
            {
                "name": "Pair Bad Count",
                "parent_layout_id": "front",
                "devices": ["dev-c"],
                "provision_from_parent": True,
            }
        )
    )
    assert _resp_json(resp)["status"] == "failed"

    # Error + rollback when second child virtual fails set_segments
    fail_matrix_segments = True
    resp = await ep.post(
        _make_request(
            {
                "name": "Pair Fail",
                "parent_layout_id": "front",
                "devices": ["dev-c", "dev-d"],
                "provision_from_parent": True,
            }
        )
    )
    assert _resp_json(resp)["status"] == "failed"
    assert set(vmap.keys()) == {"front-pillars", "front-matrix"}
    assert "pair-fail" not in cfg.layout_profiles
    fail_matrix_segments = False

    # Happy path: provision Pair 2 from Front
    resp = await ep.post(
        _make_request(
            {
                "name": "Pair 2",
                "parent_layout_id": "front",
                "devices": ["dev-c", "dev-d"],
                "orientation": "horizontal",
                "provision_from_parent": True,
            }
        )
    )
    body = _resp_json(resp)
    assert body["status"] == "success"
    layout_payload = body["layout"]
    assert isinstance(layout_payload, dict)
    pair_id = str(layout_payload["id"])
    pair_profile = cfg.layout_profiles[pair_id]
    assert pair_profile.parent_layout_id == "front"
    assert pair_profile.orientation == "horizontal"
    assert pair_profile.devices == ["dev-c", "dev-d"]
    assert pair_profile.role_map == {
        "front-pillars": "pair-2-pillars",
        "front-matrix": "pair-2-matrix",
    }
    assert vmap["pair-2-pillars"].segments == [
        Segment("dev-c", 0, 35, False),
        Segment("dev-d", 0, 35, True),
    ]
    assert vmap["pair-2-pillars"].config.grouping == 4
    assert vmap["pair-2-matrix"].segments == [
        Segment("dev-c", 0, 35, False),
        Segment("dev-d", 0, 35, False),
    ]
    assert vmap["pair-2-matrix"].config.rows == 2

    # Self-parenting rejected
    resp = await ep.post(
        _make_request(
            {
                "id": pair_id,
                "parent_layout_id": pair_id,
            }
        )
    )
    assert _resp_json(resp)["status"] == "failed"

    # Re-provisioning with new devices updates existing child virtuals in place
    vmap_count_before = len(vmap)
    resp = await ep.post(
        _make_request(
            {
                "id": pair_id,
                "devices": ["dev-e", "dev-f"],
                "provision_from_parent": True,
            }
        )
    )
    assert _resp_json(resp)["status"] == "success"
    assert len(vmap) == vmap_count_before
    assert vmap["pair-2-pillars"].segments == [
        Segment("dev-e", 0, 35, False),
        Segment("dev-f", 0, 35, True),
    ]


@pytest.mark.asyncio
async def test_scene_activation_deactivation_and_is_active_with_role_map() -> None:
    from ledfx.api.scenes import ScenesEndpoint
    from ledfx.configuration.fields import VirtualIdStr
    from ledfx.configuration.models import Scene, SceneVirtual
    from ledfx.configuration.plugin import PluginConfig
    from ledfx.scenes import Scenes

    class DummyCfgModel(PluginConfig):
        color: str = "#ffffff"
        speed: float = 1.0

    class DummyEffectCls:
        @classmethod
        def config_model(cls) -> type[PluginConfig]:
            return DummyCfgModel

        @classmethod
        def get_combined_default_schema(cls) -> dict[str, object]:
            return {"color": "#ffffff", "speed": 1.0}

        @classmethod
        def schema(cls, **kwargs: object) -> dict[str, object]:
            return {}

    def _make_virtual(vid: str) -> SimpleNamespace:
        return SimpleNamespace(
            id=vid,
            config=VirtualConfig(name=vid),
            active_effect=None,
        )

    vmap = {
        "front-pillars": _make_virtual("front-pillars"),
        "front-matrix": _make_virtual("front-matrix"),
        "pair-2-pillars": _make_virtual("pair-2-pillars"),
        "pair-2-matrix": _make_virtual("pair-2-matrix"),
        "unrelated-strip": _make_virtual("unrelated-strip"),
    }

    def _get(vid: str) -> SimpleNamespace | None:
        return vmap.get(vid)

    def _get_effect_class(_t: str) -> type[DummyEffectCls]:
        return DummyEffectCls

    def _set_effect(
        vid: str,
        effect_type: str,
        config: PluginConfig,
        fallback: object = None,
        store: bool = True,
    ) -> None:
        vmap[vid].active_effect = SimpleNamespace(type=effect_type, config=config)

    def _clear_effect(vid: str, store: bool = True) -> None:
        vmap[vid].active_effect = None

    cfg = LedFxConfig(
        layout_profiles={
            "pair-2": LayoutProfile(
                name="Pair 2",
                parent_layout_id="front",
                role_map={
                    "front-pillars": "pair-2-pillars",
                    "front-matrix": "pair-2-matrix",
                },
            )
        },
        scenes={
            "pulse-blue": Scene(
                name="Pulse Blue",
                virtuals={
                    VirtualIdStr("front-pillars"): SceneVirtual(
                        action="activate",
                        type="dummyGlow",
                        config={"color": "#0000ff"},
                    ),
                    VirtualIdStr("front-matrix"): SceneVirtual(
                        action="forceblack",
                    ),
                    VirtualIdStr("unrelated-strip"): SceneVirtual(
                        action="activate",
                        type="dummyGlow",
                        config={"color": "#ff0000"},
                    ),
                },
            )
        },
    )

    ledfx = SimpleNamespace(
        config=cfg,
        config_store=SimpleNamespace(request_save=MagicMock(), read_only=False, error=None),
        events=SimpleNamespace(fire_event=MagicMock()),
        effects=SimpleNamespace(
            types=lambda: {"dummyGlow", "singleColor"},
            get_class=_get_effect_class,
        ),
        virtuals=SimpleNamespace(
            get=_get,
            set_effect=_set_effect,
            clear_effect=_clear_effect,
            set_runtime_config=MagicMock(),
        ),
    )
    scenes = Scenes(ledfx)
    ledfx.scenes = scenes
    ep = ScenesEndpoint(ledfx)

    # Activate parent scene on pair-2 via HTTP PUT
    resp = await ep.put(
        _make_request(
            {"id": "pulse-blue", "action": "activate", "layout_id": "pair-2"}
        )
    )
    assert _resp_json(resp)["status"] == "success"

    # Pair-2 virtuals received the remapped effects
    assert vmap["pair-2-pillars"].active_effect is not None
    assert vmap["pair-2-pillars"].active_effect.type == "dummyGlow"
    assert vmap["pair-2-pillars"].active_effect.config.as_dict()["color"] == "#0000ff"
    assert vmap["pair-2-matrix"].active_effect is not None
    assert vmap["pair-2-matrix"].active_effect.type == "singleColor"
    assert vmap["pair-2-matrix"].active_effect.config.as_dict()["color"] == "#000000"

    # Front virtuals and unrelated virtuals were untouched, and stored scene untouched
    assert vmap["front-pillars"].active_effect is None
    assert vmap["front-matrix"].active_effect is None
    assert vmap["unrelated-strip"].active_effect is None
    assert set(cfg.scenes["pulse-blue"].virtuals.keys()) == {
        "front-pillars",
        "front-matrix",
        "unrelated-strip",
    }

    # is_active honors layout_id remapping
    assert scenes.is_active("pulse-blue", layout_id="pair-2") is True
    assert scenes.is_active("pulse-blue") is False

    # Deactivate parent scene on pair-2 via HTTP PUT clears only pair-2
    resp = await ep.put(
        _make_request(
            {"id": "pulse-blue", "action": "deactivate", "layout_id": "pair-2"}
        )
    )
    assert _resp_json(resp)["status"] == "success"
    assert vmap["pair-2-pillars"].active_effect is None
    assert vmap["pair-2-matrix"].active_effect is None
    assert scenes.is_active("pulse-blue", layout_id="pair-2") is False

    # Validation errors on PUT /api/scenes
    resp = await ep.put(
        _make_request(
            {"id": "pulse-blue", "action": "activate", "layout_id": "missing-layout"}
        )
    )
    assert _resp_json(resp)["status"] == "failed"

    resp = await ep.put(
        _make_request(
            {"id": "pulse-blue", "action": "activate", "role_map": {"bad": 123}}
        )
    )
    assert _resp_json(resp)["status"] == "failed"
