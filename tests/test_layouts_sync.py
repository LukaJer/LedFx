"""Unit tests for POST /api/layouts action='sync_children' and LayoutProfile.is_template."""

import json
from types import SimpleNamespace
from typing import Literal
from unittest.mock import MagicMock

import pytest

from ledfx.api.layouts import LayoutsEndpoint
from ledfx.configuration.fields import VirtualIdStr
from ledfx.configuration.models import (
    LayoutProfile,
    LayoutVirtualMapping,
    LedFxConfig,
    RigSetup,
    Scene,
    SceneVirtual,
    Segment,
    SetupZone,
    VirtualConfig,
)
from ledfx.errors import Invalid
from ledfx.utils import generate_id


def _make_request(payload: object) -> MagicMock:
    req = MagicMock()

    async def _json() -> object:
        return payload

    req.json = _json
    return req


def _resp_json(resp: object) -> dict[str, object]:
    text = getattr(resp, "text", None) or "{}"
    parsed = json.loads(str(text))
    return parsed if isinstance(parsed, dict) else {}


def _list_field(body: dict[str, object], key: str) -> list[object]:
    val = body.get(key)
    return val if isinstance(val, list) else []


def _validate_segment(seg: object) -> tuple[object, ...]:
    return tuple(seg) if isinstance(seg, (list, tuple)) else ()


class _FakeVirtuals:
    def __init__(
        self,
        initial: dict[str, SimpleNamespace],
        *,
        fail_on_vid: str | None = None,
    ) -> None:
        self._items: dict[str, SimpleNamespace] = dict(initial)
        self._fail_on_vid = fail_on_vid
        self.set_segments_calls: list[tuple[str, list[object]]] = []
        self.removed: list[str] = []

    def values(self) -> list[SimpleNamespace]:
        return list(self._items.values())

    def get(self, vid: str) -> SimpleNamespace | None:
        return self._items.get(vid)

    def add(self, cfg: VirtualConfig) -> SimpleNamespace:
        base = generate_id(cfg.name)
        vid = base
        idx = 1
        while vid in self._items:
            vid = f"{base}-{idx}"
            idx += 1
        virt = SimpleNamespace(
            id=vid,
            is_device=False,
            config=cfg,
            segments=[],
            validate_segment=_validate_segment,
        )
        self._items[vid] = virt
        return virt

    def set_config(self, vid: str, new_cfg: VirtualConfig) -> SimpleNamespace:
        self._items[vid].config = new_cfg
        return self._items[vid]

    def set_segments(self, vid: str, segs: list[object]) -> SimpleNamespace:
        if self._fail_on_vid and vid == self._fail_on_vid:
            raise Invalid(f"simulated segment error on {vid}")
        self.set_segments_calls.append((vid, list(segs)))
        self._items[vid].segments = list(segs)
        return self._items[vid]

    def remove(self, vid: str) -> None:
        self.removed.append(vid)
        self._items.pop(vid, None)


def _make_virt(
    vid: str,
    name: str,
    segments: list[Segment],
    *,
    rows: int = 1,
    grouping: int = 4,
    mapping: Literal["copy", "span"] = "span",
) -> SimpleNamespace:
    return SimpleNamespace(
        id=vid,
        is_device=False,
        config=VirtualConfig(name=name, rows=rows, grouping=grouping, mapping=mapping),
        segments=list(segments),
        validate_segment=_validate_segment,
    )


def _build_env(
    *,
    pair_i_devices: list[str] | None = None,
    fail_on_vid: str | None = None,
) -> tuple[LayoutsEndpoint, LedFxConfig, _FakeVirtuals]:
    duo_pillars = _make_virt(
        "duo-pillars",
        "Duo Pillars",
        [Segment("dev-6", 0, 35, False), Segment("dev-7", 0, 35, False)],
        rows=2,
        grouping=4,
        mapping="copy",
    )
    duo_copy = _make_virt(
        "duo-copy",
        "Duo Copy",
        [
            Segment("dev-6", 0, 8, False),
            Segment("dev-6", 9, 17, False),
            Segment("dev-7", 0, 35, True),
        ],
        rows=1,
        grouping=1,
        mapping="span",
    )
    pair_ii_pillars = _make_virt(
        "pair-ii-pillars",
        "Custom Pair II Pillars",
        [Segment("dev-8", 0, 35, False)],
        rows=1,
        grouping=1,
        mapping="span",
    )
    extra_child_v = _make_virt(
        "pair-ii-extra",
        "Pair II Extra",
        [Segment("dev-8", 0, 17, False)],
        rows=1,
        grouping=4,
    )
    virtuals = _FakeVirtuals(
        {
            "duo-pillars": duo_pillars,
            "duo-copy": duo_copy,
            "pair-ii-pillars": pair_ii_pillars,
            "pair-ii-extra": extra_child_v,
        },
        fail_on_vid=fail_on_vid,
    )

    cfg = LedFxConfig(
        layout_profiles={
            "duo": LayoutProfile(
                name="Pair",
                enabled=False,
                is_template=True,
                devices=["dev-6", "dev-7"],
                virtuals={
                    # Deliberately stale snapshot vs live duo-pillars / duo-copy
                    "duo-pillars": LayoutVirtualMapping(
                        rows=1, grouping=1, segments=[["dev-6", 0, 35, False]]
                    ),
                    "duo-copy": LayoutVirtualMapping(
                        rows=1, grouping=4, segments=[["dev-6", 0, 35, False]]
                    ),
                },
            ),
            "pair-i": LayoutProfile(
                name="Pair I",
                enabled=True,
                parent_layout_id="duo",
                devices=pair_i_devices if pair_i_devices is not None else ["dev-6", "dev-7"],
                role_map={"duo-pillars": "duo-pillars", "duo-copy": "duo-copy"},
                virtuals={
                    "duo-pillars": LayoutVirtualMapping(
                        rows=1, grouping=1, segments=[["dev-6", 0, 35, False]]
                    ),
                    "duo-copy": LayoutVirtualMapping(
                        rows=1, grouping=4, segments=[["dev-6", 0, 35, False]]
                    ),
                },
            ),
            "pair-ii": LayoutProfile(
                name="Pair II",
                enabled=False,
                parent_layout_id="duo",
                devices=["dev-8", "dev-9"],
                role_map={"duo-pillars": "pair-ii-pillars"},
                virtuals={
                    "pair-ii-pillars": LayoutVirtualMapping(
                        rows=1, grouping=1, segments=[["dev-8", 0, 35, False]]
                    ),
                    "pair-ii-extra": LayoutVirtualMapping(
                        rows=1, grouping=4, segments=[["dev-8", 0, 17, False]]
                    ),
                },
            ),
        },
        scenes={
            "duo-glow": Scene(
                name="Duo Glow",
                virtuals={
                    VirtualIdStr("duo-pillars"): SceneVirtual(
                        type="bars", config={}
                    )
                },
            )
        },
    )

    ledfx = SimpleNamespace(
        config=cfg,
        config_store=SimpleNamespace(request_save=MagicMock(), read_only=False, error=None),
        virtuals=virtuals,
    )
    return LayoutsEndpoint(ledfx), cfg, virtuals


@pytest.mark.asyncio
async def test_sync_children_snapshots_parent_and_updates_derived_and_shared() -> None:
    ep, cfg, virtuals = _build_env()

    resp = await ep.post(
        _make_request(
            {
                "action": "sync_children",
                "id": "duo",
                "snapshot_parent": True,
                "isolate_shared": False,
            }
        )
    )
    body = _resp_json(resp)
    assert body["status"] == "success"
    assert set(_list_field(body, "updated_layouts")) == {"pair-i", "pair-ii"}

    # Parent snapshot was refreshed from live virtuals
    assert cfg.layout_profiles["duo"].virtuals["duo-pillars"].rows == 2
    assert len(cfg.layout_profiles["duo"].virtuals["duo-pillars"].segments) == 2
    assert len(cfg.layout_profiles["duo"].virtuals["duo-copy"].segments) == 3

    # Shared-ID child (pair-i) refreshed snapshot metadata without mutating live parent virtuals
    mutated_vids = {vid for vid, _ in virtuals.set_segments_calls}
    assert "duo-pillars" not in mutated_vids
    assert "duo-copy" not in mutated_vids
    assert cfg.layout_profiles["pair-i"].role_map["duo-pillars"] == "duo-pillars"
    assert cfg.layout_profiles["pair-i"].virtuals["duo-pillars"].rows == 2
    assert len(cfg.layout_profiles["pair-i"].virtuals["duo-pillars"].segments) == 2

    # Derived child (pair-ii) updated existing virtual preserving display name and created missing copy virtual
    p2_pillars = virtuals.get("pair-ii-pillars")
    assert p2_pillars is not None
    assert p2_pillars.config.name == "Custom Pair II Pillars"
    assert p2_pillars.config.rows == 2
    assert p2_pillars.config.grouping == 4
    assert p2_pillars.config.mapping == "copy"
    assert p2_pillars.segments == [
        ("dev-8", 0, 35, False),
        ("dev-9", 0, 35, False),
    ]

    p2_copy_vid = cfg.layout_profiles["pair-ii"].role_map["duo-copy"]
    assert p2_copy_vid != "duo-copy"
    assert p2_copy_vid in _list_field(body, "created_virtuals")
    p2_copy = virtuals.get(p2_copy_vid)
    assert p2_copy is not None
    assert p2_copy.segments == [
        ("dev-8", 0, 8, False),
        ("dev-8", 9, 17, False),
        ("dev-9", 0, 35, True),
    ]

    # Extra child virtual is preserved and reported in warnings
    assert virtuals.get("pair-ii-extra") is not None
    assert "pair-ii-extra" in cfg.layout_profiles["pair-ii"].virtuals
    assert any("pair-ii-extra" in str(w) for w in _list_field(body, "warnings"))

    # Existing scenes remain untouched
    assert "duo-glow" in cfg.scenes
    assert "duo-pillars" in cfg.scenes["duo-glow"].virtuals


@pytest.mark.asyncio
async def test_sync_children_shared_guard_warns_when_devices_differ() -> None:
    ep, _cfg, virtuals = _build_env(pair_i_devices=["dev-0", "dev-1"])

    resp = await ep.post(
        _make_request(
            {
                "action": "sync_children",
                "id": "duo",
                "snapshot_parent": True,
                "isolate_shared": False,
            }
        )
    )
    body = _resp_json(resp)
    assert body["status"] == "success"

    # Parent virtuals were NOT overwritten with pair-i's dev-0/dev-1
    duo_pillars = virtuals.get("duo-pillars")
    assert duo_pillars is not None
    assert duo_pillars.segments[0][0] == "dev-6"
    assert any("isolate_shared=true" in str(w) for w in _list_field(body, "warnings"))


@pytest.mark.asyncio
async def test_sync_children_isolate_shared_creates_dedicated_virtuals() -> None:
    ep, cfg, virtuals = _build_env(pair_i_devices=["dev-0", "dev-1"])

    resp = await ep.post(
        _make_request(
            {
                "action": "sync_children",
                "id": "duo",
                "snapshot_parent": True,
                "isolate_shared": True,
            }
        )
    )
    body = _resp_json(resp)
    assert body["status"] == "success"

    # pair-i now has dedicated virtuals remapped to dev-0/dev-1
    p1_pillars_vid = cfg.layout_profiles["pair-i"].role_map["duo-pillars"]
    assert p1_pillars_vid != "duo-pillars"
    p1_pillars = virtuals.get(p1_pillars_vid)
    assert p1_pillars is not None
    assert p1_pillars.segments == [
        ("dev-0", 0, 35, False),
        ("dev-1", 0, 35, False),
    ]
    # Parent virtual stayed on dev-6/dev-7
    duo_pillars = virtuals.get("duo-pillars")
    assert duo_pillars is not None
    assert duo_pillars.segments[0][0] == "dev-6"
    # Existing scene still references duo-pillars (resolved through pair-i.role_map)
    assert "duo-pillars" in cfg.scenes["duo-glow"].virtuals


@pytest.mark.asyncio
async def test_sync_children_per_child_isolation_and_rollback() -> None:
    ep, cfg, virtuals = _build_env(fail_on_vid="pair-ii-pillars")
    # Add a third child with wrong device count
    cfg.layout_profiles["pair-bad"] = LayoutProfile(
        name="Pair Bad",
        enabled=False,
        parent_layout_id="duo",
        devices=["dev-only-one"],
        role_map={},
        virtuals={},
    )

    resp = await ep.post(
        _make_request({"action": "sync_children", "id": "duo"})
    )
    body = _resp_json(resp)
    assert body["status"] == "success"

    # pair-i still succeeded even though pair-ii failed and pair-bad was skipped
    assert body["updated_layouts"] == ["pair-i"]
    assert any("Pair Bad" in str(w) for w in _list_field(body, "warnings"))
    assert any("Pair II" in str(w) for w in _list_field(body, "warnings"))

    # pair-ii-pillars was rolled back to its original config/segments
    p2_pillars = virtuals.get("pair-ii-pillars")
    assert p2_pillars is not None
    assert p2_pillars.config.rows == 1
    assert p2_pillars.config.grouping == 1
    assert p2_pillars.segments == [Segment("dev-8", 0, 35, False)]


@pytest.mark.asyncio
async def test_sync_children_validation_and_is_template_flag() -> None:
    ep, cfg, _ = _build_env()

    bad_action = _resp_json(await ep.post(_make_request({"action": "unknown"})))
    assert bad_action["status"] == "failed"

    missing_id = _resp_json(await ep.post(_make_request({"action": "sync_children"})))
    assert missing_id["status"] == "failed"

    bad_tpl = _resp_json(
        await ep.post(_make_request({"id": "duo", "is_template": "yes"}))
    )
    assert bad_tpl["status"] == "failed"

    ok_tpl = _resp_json(
        await ep.post(_make_request({"id": "duo", "is_template": True, "snapshot": False}))
    )
    assert ok_tpl["status"] == "success"
    assert cfg.layout_profiles["duo"].is_template is True


@pytest.mark.asyncio
async def test_virtual_sets_validation_sanitization_and_sync_remap() -> None:
    ep, cfg, _ = _build_env()

    bad_sets = _resp_json(
        await ep.post(_make_request({"id": "duo", "virtual_sets": ["not-a-dict"]}))
    )
    assert bad_sets["status"] == "failed"

    ok_sets = _resp_json(
        await ep.post(
            _make_request(
                {
                    "id": "duo",
                    "snapshot": False,
                    "virtual_sets": {
                        "  Both Duo  ": ["duo-pillars", "duo-copy", "duo-pillars", "ghost-vid"],
                        "   ": ["duo-pillars"],
                    },
                }
            )
        )
    )
    assert ok_sets["status"] == "success"
    assert cfg.layout_profiles["duo"].virtual_sets == {
        "Both Duo": ["duo-pillars", "duo-copy"]
    }

    sync_resp = _resp_json(
        await ep.post(
            _make_request(
                {
                    "action": "sync_children",
                    "id": "duo",
                    "snapshot_parent": False,
                }
            )
        )
    )
    assert sync_resp["status"] == "success"
    p2_role_map = cfg.layout_profiles["pair-ii"].role_map
    assert cfg.layout_profiles["pair-ii"].virtual_sets == {
        "Both Duo": [p2_role_map["duo-pillars"], p2_role_map["duo-copy"]]
    }

    # Deleting/renaming parent set removes stale parent-managed set from child
    cfg.layout_profiles["duo"].virtual_sets = {}
    sync_resp2 = _resp_json(
        await ep.post(
            _make_request(
                {
                    "action": "sync_children",
                    "id": "duo",
                    "snapshot_parent": False,
                }
            )
        )
    )
    assert sync_resp2["status"] == "success"
    assert cfg.layout_profiles["pair-ii"].virtual_sets == {}


@pytest.mark.asyncio
async def test_provision_from_parent_shared_id_guard_and_semantic_roles_remap() -> None:
    ep, cfg, virtuals = _build_env(pair_i_devices=["dev-0", "dev-1"])
    cfg.layout_profiles["duo"].semantic_roles = {
        "primary": "duo-pillars",
        "accent": "duo-copy",
    }
    cfg.layout_profiles["duo"].virtual_sets = {
        "Both Duo": ["duo-pillars", "duo-copy"]
    }

    # Re-provisioning shared-ID child (pair-i) with new devices must NOT mutate parent duo-*
    resp = _resp_json(
        await ep.post(
            _make_request(
                {
                    "id": "pair-i",
                    "name": "Pair I",
                    "parent_layout_id": "duo",
                    "devices": ["dev-0", "dev-1"],
                    "provision_from_parent": True,
                    "semantic_roles": {},
                    "virtual_sets": {},
                }
            )
        )
    )
    assert resp["status"] == "success"

    # Parent virtuals remained untouched on dev-6/dev-7
    duo_pillars = virtuals.get("duo-pillars")
    assert duo_pillars is not None
    assert duo_pillars.segments[0][0] == "dev-6"

    # Child received dedicated virtuals and remapped semantic_roles + virtual_sets
    p1 = cfg.layout_profiles["pair-i"]
    assert p1.role_map["duo-pillars"] != "duo-pillars"
    assert p1.role_map["duo-copy"] != "duo-copy"
    assert p1.semantic_roles == {
        "primary": p1.role_map["duo-pillars"],
        "accent": p1.role_map["duo-copy"],
    }
    assert p1.virtual_sets == {
        "Both Duo": [p1.role_map["duo-pillars"], p1.role_map["duo-copy"]]
    }


@pytest.mark.asyncio
async def test_layout_validation_cycles_empty_virtuals_and_active_setup_delete_guard() -> None:
    ep, cfg, _ = _build_env()

    # Multi-hop parent_layout_id cycle rejected (duo -> pair-i -> duo)
    cyc = _resp_json(
        await ep.post(
            _make_request({"id": "duo", "parent_layout_id": "pair-i", "snapshot": False})
        )
    )
    assert cyc["status"] == "failed"

    # 1-member virtual set dropped, empty virtuals prunes virtual_sets & semantic_roles
    cfg.layout_profiles["pair-ii"].semantic_roles = {"primary": "pair-ii-pillars"}
    cfg.layout_profiles["pair-ii"].virtual_sets = {
        "Pair": ["pair-ii-pillars", "pair-ii-extra"]
    }
    emptied = _resp_json(
        await ep.post(
            _make_request(
                {
                    "id": "pair-ii",
                    "virtuals": {},
                    "virtual_sets": {"Single": ["pair-ii-pillars"]},
                    "snapshot": False,
                }
            )
        )
    )
    assert emptied["status"] == "success"
    assert cfg.layout_profiles["pair-ii"].virtual_sets == {}
    assert cfg.layout_profiles["pair-ii"].semantic_roles == {}

    # DELETE /api/layouts rejects deleting layout in active_setup_id
    cfg.setups["club"] = RigSetup(
        name="Club",
        zones=[SetupZone(layout_id="pair-i", zone_role="front", order=0)],
    )
    cfg.active_setup_id = "club"
    del_resp = _resp_json(await ep.delete(_make_request({"id": "pair-i"})))
    assert del_resp["status"] == "failed"
    assert "pair-i" in cfg.layout_profiles
