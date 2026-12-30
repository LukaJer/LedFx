"""Offline unit tests for Plan A4.4: Named Rig Setups, Whole-Rig Virtuals & Multi-Zone Cues."""

from __future__ import annotations

import asyncio
import json
import os
import tempfile
import unittest
from collections.abc import Iterable
from types import SimpleNamespace
from typing import TYPE_CHECKING, cast

from typing_extensions import override

from ledfx.configuration.fields import VirtualIdStr
from ledfx.configuration.models import (
    ColorPalette,
    LayoutProfile,
    LayoutVirtualMapping,
    LedFxConfig,
    RigSetup,
    Scene,
    SceneVirtual,
    SetupCue,
    SetupZone,
    VirtualConfig,
    WholeRigConfig,
)
from ledfx.configuration.store import ConfigStore
from ledfx.live_state import RIG_ZONE, LivePerformanceManager
from ledfx.scenes import Scenes
from tests.fakes import FakeEffect, FakeVirtual, make_events

if TYPE_CHECKING:
    from ledfx.core import LedFxCore


def _dict_field(data: dict[str, object], key: str) -> dict[str, object]:
    val = data.get(key)
    return val if isinstance(val, dict) else {}


class _SetupFakeVirtual(FakeVirtual):
    """FakeVirtual extended with mirror hooks, segments, and auto_generated metadata."""

    def __init__(
        self,
        vid: str,
        config: VirtualConfig | None = None,
        segments: list[object] | None = None,
        *,
        auto_generated: bool = False,
    ) -> None:
        super().__init__(vid)
        self.config = config or VirtualConfig(name=vid)
        self.segments = list(segments or [])
        self.auto_generated = auto_generated
        self.base_effect_config: object = None
        self._mirror_targets: list[tuple[object, str]] = []
        self._mirror_source_id: str | None = None

    @property
    def is_mirror_follower(self) -> bool:
        return self._mirror_source_id is not None

    def list_overlays(self) -> list[dict[str, object]]:
        return []

    def add_mirror_target(self, follower: object, transform: str = "copy") -> None:
        fid = getattr(follower, "id", "")
        self._mirror_targets = [
            (f, t) for f, t in self._mirror_targets if getattr(f, "id", "") != fid
        ]
        self._mirror_targets.append((follower, transform))

    def remove_mirror_target(self, follower_id: str) -> None:
        self._mirror_targets = [
            (f, t)
            for f, t in self._mirror_targets
            if getattr(f, "id", "") != follower_id
        ]

    def enter_mirror_follower(self, source_id: str) -> None:
        self._mirror_source_id = source_id
        self.active_effect = None
        self.active = True

    def exit_mirror_follower(self, *, flush_black: bool = True) -> None:
        self._mirror_source_id = None

    @override
    def set_overlay(self, overlay_id: str | object, overlay: object | None = None) -> None:
        if overlay is None and not isinstance(overlay_id, str):
            oid = str(getattr(overlay_id, "overlay_id", ""))
            if oid:
                self.overlays[oid] = overlay_id
        elif isinstance(overlay_id, str) and overlay is not None:
            self.overlays[overlay_id] = overlay

    def release_overlay(self, overlay_id: str, *, fade_ms: float = 0.0) -> None:
        self.overlays.pop(overlay_id, None)


class _FakeVirtualsManager:
    def __init__(self, virtuals: dict[str, _SetupFakeVirtual]) -> None:
        self._virtuals = virtuals

    def get(self, vid: str) -> _SetupFakeVirtual | None:
        return self._virtuals.get(vid)

    def keys(self):
        return self._virtuals.keys()

    def items(self):
        return self._virtuals.items()

    def values(self):
        return self._virtuals.values()

    def add(
        self,
        config: VirtualConfig,
        *,
        explicit_id: str | None = None,
        auto_generated: bool = False,
    ) -> _SetupFakeVirtual:
        vid = explicit_id or config.name.lower().replace(" ", "-")
        v = _SetupFakeVirtual(vid, config=config, auto_generated=auto_generated)
        self._virtuals[vid] = v
        return v

    def set_config(self, vid: str, config: VirtualConfig) -> _SetupFakeVirtual:
        v = self._virtuals[vid]
        v.config = config
        return v

    def set_runtime_config(self, vid: str, config: VirtualConfig) -> _SetupFakeVirtual:
        v = self._virtuals[vid]
        v.config = config
        return v

    def set_segments(self, vid: str, segments: list[object]) -> _SetupFakeVirtual:
        v = self._virtuals[vid]
        v.segments = [list(s) if isinstance(s, Iterable) else [s] for s in segments]
        return v

    def set_effect(
        self, vid: str, eff_type: str, cfg: object, *, store: bool = True
    ) -> None:
        v = self._virtuals[vid]
        cfg_dict = (
            cfg.as_dict()
            if hasattr(cfg, "as_dict")
            else (cfg.model_dump() if hasattr(cfg, "model_dump") else dict(cfg))  # type: ignore[arg-type]
        )
        eff = FakeEffect(eff_type, cfg_dict)
        v.active_effect = eff
        v.base_effect_config = eff.config
        v.active = True

    def clear_effect(self, vid: str, *, store: bool = True) -> None:
        v = self._virtuals.get(vid)
        if v is not None:
            v.active_effect = None
            v.active = False

    def remove(self, vid: str) -> None:
        self._virtuals.pop(vid, None)


class _FakeEffectClass:
    @staticmethod
    def config_model():
        class _M:
            @classmethod
            def model_validate(cls, data: dict[str, object]) -> SimpleNamespace:
                return SimpleNamespace(
                    as_dict=lambda: dict(data),
                    model_dump=lambda: dict(data),
                )

        return _M


class _FakeEffectsManager:
    def get_class(self, _eff_type: str) -> type[_FakeEffectClass]:
        return _FakeEffectClass


def _build_rig_harness() -> tuple[SimpleNamespace, LivePerformanceManager]:
    cfg = LedFxConfig()
    cfg.palettes = [
        ColorPalette(
            name="Neon Acid",
            low="#00ff88",
            low_mid="#00ddff",
            high_mid="#aa44ff",
            high="#ffffff",
        )
    ]

    devices = {
        "wledbb00": SimpleNamespace(id="wledbb00", type="wled", pixel_count=36),
        "wledbb01": SimpleNamespace(id="wledbb01", type="wled", pixel_count=36),
        "wledbb02": SimpleNamespace(id="wledbb02", type="wled", pixel_count=36),
        "wledbb03": SimpleNamespace(id="wledbb03", type="wled", pixel_count=36),
        "wledbb04": SimpleNamespace(id="wledbb04", type="wled", pixel_count=36),
        "wledbb05": SimpleNamespace(id="wledbb05", type="wled", pixel_count=36),
        "wledbb06": SimpleNamespace(id="wledbb06", type="wled", pixel_count=36),
        "wledbb07": SimpleNamespace(id="wledbb07", type="wled", pixel_count=36),
        "dmx-par-1": SimpleNamespace(id="dmx-par-1", type="dmx", pixel_count=1),
    }

    cfg.layout_profiles = {
        "pair-i": LayoutProfile(
            name="Pair I",
            enabled=True,
            devices=["wledbb06", "wledbb07"],
            parent_layout_id="duo",
            role_map={"duo-pillars": "pair-i-pillars"},
            virtuals={
                "pair-i-pillars": LayoutVirtualMapping(
                    rows=1,
                    grouping=1,
                    segments=[["wledbb06", 0, 35, False], ["wledbb07", 0, 35, False]],
                )
            },
            semantic_roles={"all": "pair-i-pillars"},
        ),
        "libelle": LayoutProfile(
            name="Libelle",
            enabled=True,
            devices=["wledbb00", "wledbb01", "wledbb02", "wledbb03"],
            virtuals={
                "rotator3000": LayoutVirtualMapping(
                    rows=1,
                    grouping=1,
                    segments=[
                        ["wledbb00", 0, 35, False],
                        ["wledbb01", 0, 35, False],
                        ["wledbb02", 0, 35, False],
                        ["wledbb03", 0, 35, False],
                    ],
                )
            },
            semantic_roles={"all": "rotator3000"},
        ),
        "pair-ii": LayoutProfile(
            name="Pair II",
            enabled=True,
            devices=["wledbb04", "wledbb05"],
            parent_layout_id="duo",
            role_map={"duo-pillars": "pair-ii-pillars"},
            virtuals={
                "pair-ii-pillars": LayoutVirtualMapping(
                    rows=1,
                    grouping=1,
                    segments=[["wledbb04", 0, 35, False], ["wledbb05", 0, 35, False]],
                )
            },
            semantic_roles={"all": "pair-ii-pillars"},
        ),
        "dmx-rig": LayoutProfile(
            name="DMX Rig",
            scene_tag="dmx",
            enabled=True,
            devices=["dmx-par-1"],
            virtuals={
                "dmx-wash": LayoutVirtualMapping(
                    rows=1,
                    grouping=1,
                    segments=[["dmx-par-1", 0, 0, False]],
                )
            },
        ),
        "single": LayoutProfile(
            name="Single",
            enabled=False,
            devices=["wledbb00"],
            virtuals={
                "single-tube": LayoutVirtualMapping(
                    rows=1,
                    grouping=1,
                    segments=[["wledbb00", 0, 35, False]],
                )
            },
            semantic_roles={"all": "single-tube"},
        ),
    }

    cfg.scenes = {
        "portable-sweep": Scene(
            name="Portable Sweep",
            roles={
                "all": SceneVirtual(
                    type="tube_beat_flash",
                    config={"speed": 0.5, "gradient": "#ff0000"},
                )
            },
        ),
        "tier-depth": Scene(
            name="Tier Depth",
            roles={
                "top": SceneVirtual(type="tube_beat_flash", config={"speed": 0.4}),
                "mid": SceneVirtual(type="tube_beat_flash", config={"speed": 0.6}),
                "bottom": SceneVirtual(type="tube_beat_flash", config={"speed": 0.8}),
            },
        ),
        "dmx-pulse": Scene(
            name="DMX Pulse",
            virtuals={
                VirtualIdStr("dmx-wash"): SceneVirtual(
                    type="dmx_bass_pulse",
                    config={"speed": 0.5},
                )
            },
        ),
    }

    v_map = {
        "pair-i-pillars": _SetupFakeVirtual(
            "pair-i-pillars",
            segments=[["wledbb06", 0, 35, False], ["wledbb07", 0, 35, False]],
        ),
        "rotator3000": _SetupFakeVirtual(
            "rotator3000",
            segments=[
                ["wledbb00", 0, 35, False],
                ["wledbb01", 0, 35, False],
                ["wledbb02", 0, 35, False],
                ["wledbb03", 0, 35, False],
            ],
        ),
        "pair-ii-pillars": _SetupFakeVirtual(
            "pair-ii-pillars",
            segments=[["wledbb04", 0, 35, False], ["wledbb05", 0, 35, False]],
        ),
        "dmx-wash": _SetupFakeVirtual(
            "dmx-wash",
            segments=[["dmx-par-1", 0, 0, False]],
        ),
        "single-tube": _SetupFakeVirtual(
            "single-tube",
            segments=[["wledbb00", 0, 35, False]],
        ),
    }

    store = SimpleNamespace(read_only=False, request_save=lambda: None)
    ledfx = SimpleNamespace(
        config=cfg,
        config_store=store,
        devices=devices,
        virtuals=_FakeVirtualsManager(v_map),
        effects=_FakeEffectsManager(),
        events=make_events(),
        scenes=None,
        live_state=None,
    )
    ledfx.scenes = Scenes(ledfx)
    # Bypass real _apply effect creation to work cleanly with FakeVirtuals
    orig_activate = ledfx.scenes.activate

    def _fake_activate(
        scene_id: str,
        save_config_after: bool = True,
        persist: bool = True,
        strict: bool = False,
        layout_id: str | None = None,
        role_map: dict[str, str] | None = None,
    ) -> bool:
        sc = cfg.scenes.get(scene_id)
        if sc is None:
            return False
        targets = ledfx.scenes.resolve_targets(
            sc, layout_id=layout_id, role_map=role_map
        )
        for target in targets:
            if ledfx.virtuals.get(target.target_vid) is None:
                continue
            eff_type = target.entry.type or "tube_beat_flash"
            eff_cfg = dict(target.entry.config or {})
            ledfx.virtuals.set_effect(
                target.target_vid, eff_type, eff_cfg, store=persist
            )
        return True

    _ = orig_activate
    ledfx.scenes.activate = _fake_activate

    lpm = LivePerformanceManager(cast("LedFxCore", ledfx))
    ledfx.live_state = lpm
    return ledfx, lpm


class TestSetupsAndCues(unittest.TestCase):
    def test_setups_json_split_persistence_roundtrip(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            store = ConfigStore.load(tmpdir)
            store.data.setups["full-club"] = RigSetup(
                name="Full Club",
                description="8 tubes + DMX",
                zones=[
                    SetupZone(layout_id="pair-i", zone_role="front", order=0),
                    SetupZone(layout_id="libelle", zone_role="main", order=1),
                ],
                whole_rig=WholeRigConfig(enabled=True, include_dmx=False),
            )
            store.data.setup_cues["peak-drop"] = SetupCue(
                name="Peak Drop",
                setup_id="full-club",
                zone_scenes={"__rig__": "portable-sweep", "dmx": "dmx-pulse"},
                palette="Neon Acid",
                hue_shift=15,
            )
            store.data.active_setup_id = "full-club"
            self.assertTrue(store.save_now())

            setups_path = os.path.join(tmpdir, "setups.json")
            config_path = os.path.join(tmpdir, "config.json")
            self.assertTrue(os.path.isfile(setups_path))
            with open(setups_path, encoding="utf-8") as f:
                setups_raw = json.load(f)
            with open(config_path, encoding="utf-8") as f:
                config_raw = json.load(f)

            self.assertIn("full-club", setups_raw["setups"])
            self.assertIn("peak-drop", setups_raw["setup_cues"])
            self.assertNotIn("setups", config_raw)
            self.assertNotIn("setup_cues", config_raw)
            self.assertEqual(config_raw["active_setup_id"], "full-club")

            reloaded = ConfigStore.load(tmpdir)
            self.assertEqual(reloaded.data.active_setup_id, "full-club")
            self.assertEqual(reloaded.data.setups["full-club"].name, "Full Club")
            self.assertTrue(reloaded.data.setups["full-club"].whole_rig.enabled)
            self.assertEqual(
                reloaded.data.setup_cues["peak-drop"].palette, "Neon Acid"
            )
            self.assertEqual(reloaded.data.setup_cues["peak-drop"].hue_shift, 15)

    def test_validate_rig_setup_rejects_device_conflicts_and_cycles(self) -> None:
        _, lpm = _build_rig_harness()

        # libelle and single both own wledbb00
        bad_conflict = RigSetup(
            name="Conflict",
            zones=[
                SetupZone(layout_id="libelle", zone_role="main", order=0),
                SetupZone(layout_id="single", zone_role="accent", order=1),
            ],
        )
        errs = lpm.validate_rig_setup(bad_conflict)
        self.assertTrue(any("wledbb00" in e for e in errs))

        # Depth-2 chain: pair-ii -> libelle -> pair-i
        bad_chain = RigSetup(
            name="Chained",
            zones=[
                SetupZone(layout_id="pair-i", zone_role="front", order=0),
                SetupZone(
                    layout_id="libelle",
                    zone_role="main",
                    order=1,
                    sync_mode="scene_link",
                    sync_leader="pair-i",
                ),
                SetupZone(
                    layout_id="pair-ii",
                    zone_role="back",
                    order=2,
                    sync_mode="frame_mirror",
                    sync_leader="libelle",
                ),
            ],
        )
        errs2 = lpm.validate_rig_setup(bad_chain)
        self.assertTrue(any("depth 1" in e for e in errs2))

    def test_activate_setup_provisions_whole_rig_and_arbitrates_ddp(self) -> None:
        ledfx, lpm = _build_rig_harness()
        ledfx.config.setups["full-club"] = RigSetup(
            name="Full Club",
            zones=[
                SetupZone(layout_id="pair-i", zone_role="front", order=0),
                SetupZone(layout_id="libelle", zone_role="main", order=1),
                SetupZone(
                    layout_id="pair-ii",
                    zone_role="back",
                    order=2,
                    sync_mode="frame_mirror",
                    sync_leader="pair-i",
                    mirror_transform="flip_lr",
                ),
                SetupZone(layout_id="dmx-rig", zone_role="dmx", order=3),
            ],
            whole_rig=WholeRigConfig(enabled=True, include_dmx=False),
        )

        snap = asyncio.run(lpm.activate_setup("full-club"))
        self.assertEqual(snap["activeSetupId"], "full-club")
        self.assertTrue(_dict_field(snap, "wholeRig")["enabled"])
        self.assertFalse(ledfx.config.layout_profiles["single"].enabled)

        # Verify 4 managed rig-* virtuals created in front -> main -> back order (8 tubes, no DMX)
        rig_all = ledfx.virtuals.get("rig-full-club-all")
        rig_copy = ledfx.virtuals.get("rig-full-club-copy")
        rig_depth = ledfx.virtuals.get("rig-full-club-depth")
        rig_rings = ledfx.virtuals.get("rig-full-club-rings")
        self.assertIsNotNone(rig_all)
        self.assertIsNotNone(rig_copy)
        self.assertIsNotNone(rig_depth)
        self.assertIsNotNone(rig_rings)
        self.assertTrue(rig_all.auto_generated)
        self.assertEqual(len(rig_all.segments), 8)
        self.assertEqual(
            [seg[0] for seg in rig_all.segments],
            [
                "wledbb06",
                "wledbb07",
                "wledbb00",
                "wledbb01",
                "wledbb02",
                "wledbb03",
                "wledbb04",
                "wledbb05",
            ],
        )
        self.assertEqual(rig_copy.config.mapping, "copy")
        self.assertEqual(rig_depth.config.rows, 3)
        self.assertEqual(rig_rings.config.grouping, 4)

        # Frame mirror was attached between pair-i and pair-ii
        self.assertTrue(ledfx.virtuals.get("pair-ii-pillars").is_mirror_follower)

        # Activate scene on pair-i (member zone) + dmx-rig
        asyncio.run(lpm.activate_scene_atomic("portable-sweep", zone_id="pair-i"))
        asyncio.run(lpm.activate_scene_atomic("dmx-pulse", zone_id="dmx-rig"))
        self.assertIsNotNone(ledfx.virtuals.get("pair-i-pillars").active_effect)
        self.assertIsNotNone(ledfx.virtuals.get("dmx-wash").active_effect)

        # Rule 1: Activating __rig__ clears member tube zones & suspends frame_mirror (keeps DMX!)
        snap_rig = asyncio.run(
            lpm.activate_scene_atomic("portable-sweep", zone_id=RIG_ZONE)
        )
        self.assertTrue(_dict_field(snap_rig, "wholeRig")["active"])
        self.assertIsNotNone(rig_all.active_effect)
        self.assertIsNone(ledfx.virtuals.get("pair-i-pillars").active_effect)
        self.assertFalse(ledfx.virtuals.get("pair-ii-pillars").is_mirror_follower)
        self.assertIsNotNone(ledfx.virtuals.get("dmx-wash").active_effect)

        # Rule 2: Activating an individual member zone clears rig-* and restores frame_mirror!
        snap_member = asyncio.run(
            lpm.activate_scene_atomic("portable-sweep", zone_id="pair-i")
        )
        self.assertFalse(_dict_field(snap_member, "wholeRig")["active"])
        self.assertIsNone(rig_all.active_effect)
        self.assertIsNotNone(ledfx.virtuals.get("pair-i-pillars").active_effect)
        self.assertTrue(ledfx.virtuals.get("pair-ii-pillars").is_mirror_follower)

        # Deactivating setup cleans up rig-* virtuals
        asyncio.run(lpm.deactivate_setup())
        self.assertIsNone(ledfx.virtuals.get("rig-full-club-all"))
        self.assertEqual(ledfx.config.active_setup_id, "")

    def test_whole_rig_3tier_depth_choreography(self) -> None:
        ledfx, lpm = _build_rig_harness()
        ledfx.config.setups["full-club"] = RigSetup(
            name="Full Club",
            zones=[
                SetupZone(layout_id="pair-i", zone_role="front", order=0),
                SetupZone(layout_id="libelle", zone_role="main", order=1),
                SetupZone(layout_id="pair-ii", zone_role="back", order=2),
            ],
            whole_rig=WholeRigConfig(enabled=True),
        )
        asyncio.run(lpm.activate_setup("full-club"))
        rig_prof = lpm._get_rig_synthetic_profile()
        self.assertIsNotNone(rig_prof)
        self.assertEqual(rig_prof.semantic_roles["top"], "pair-i-pillars")
        self.assertEqual(rig_prof.semantic_roles["mid"], "rotator3000")
        self.assertEqual(rig_prof.semantic_roles["bottom"], "pair-ii-pillars")

        # Activating a 3-tier portable scene on __rig__ lights all 3 ordered zones
        asyncio.run(lpm.activate_scene_atomic("tier-depth", zone_id=RIG_ZONE))
        self.assertIsNotNone(ledfx.virtuals.get("pair-i-pillars").active_effect)
        self.assertIsNotNone(ledfx.virtuals.get("rotator3000").active_effect)
        self.assertIsNotNone(ledfx.virtuals.get("pair-ii-pillars").active_effect)

    def test_atomic_multi_zone_cue_execution(self) -> None:
        ledfx, lpm = _build_rig_harness()
        ledfx.config.setups["full-club"] = RigSetup(
            name="Full Club",
            zones=[
                SetupZone(layout_id="pair-i", zone_role="front", order=0),
                SetupZone(layout_id="libelle", zone_role="main", order=1),
                SetupZone(
                    layout_id="pair-ii",
                    zone_role="back",
                    order=2,
                    sync_mode="frame_mirror",
                    sync_leader="pair-i",
                ),
                SetupZone(layout_id="dmx-rig", zone_role="dmx", order=3),
            ],
            whole_rig=WholeRigConfig(enabled=True),
        )
        ledfx.config.setup_cues["warehouse-peak"] = SetupCue(
            name="Warehouse Peak",
            setup_id="full-club",
            zone_scenes={
                "front": "portable-sweep",
                "back": "portable-sweep",
                "dmx": "dmx-pulse",
            },
            palette="Neon Acid",
            hue_shift=20,
        )
        asyncio.run(lpm.activate_setup("full-club"))
        snap = asyncio.run(lpm.activate_cue_atomic("warehouse-peak"))

        self.assertEqual(snap["activeCueId"], "warehouse-peak")
        self.assertEqual(_dict_field(snap, "activePalette").get("pair-i"), "Neon Acid")
        self.assertEqual(_dict_field(snap, "hueShift").get("pair-i"), 20)
        self.assertIsNotNone(ledfx.virtuals.get("pair-i-pillars").active_effect)
        self.assertIsNotNone(ledfx.virtuals.get("dmx-wash").active_effect)
        # pair-ii stayed frame_mirror follower (was skipped instead of auto-unlinked!)
        self.assertTrue(ledfx.virtuals.get("pair-ii-pillars").is_mirror_follower)
        self.assertEqual(_dict_field(snap, "activeScenes").get("pair-ii"), "portable-sweep")

    def test_post_a4_bugfix_regressions(self) -> None:
        from ledfx.api.genre_packs import apply_genre_pack_audio_tuning
        from ledfx.api.scene_preview import _SyntheticAudioData
        from ledfx.configuration.models import (
            AudioConfig,
            GenrePack,
            LiveSettingsConfig,
        )
        from ledfx.live._base import GLOBAL_ZONE
        from ledfx.virtuals import MAX_ID_LENGTH

        ledfx, lpm = _build_rig_harness()
        ledfx.config.setups["full-club"] = RigSetup(
            name="Full Club",
            zones=[
                SetupZone(layout_id="pair-i", zone_role="front", order=0),
                SetupZone(layout_id="libelle", zone_role="main", order=1),
                SetupZone(
                    layout_id="pair-ii",
                    zone_role="back",
                    order=2,
                    sync_mode="scene_link",
                    sync_leader="pair-i",
                ),
            ],
            whole_rig=WholeRigConfig(enabled=True),
        )
        asyncio.run(lpm.activate_setup("full-club"))

        # H1: restore_active_setup restores _rig_virtual_ids and zone_sync after fresh manager boot
        lpm2 = LivePerformanceManager(cast("LedFxCore", ledfx))
        ledfx.live_state = lpm2
        lpm2.restore_active_setup()
        self.assertEqual(len(lpm2._rig_virtual_ids), 4)
        self.assertIn("pair-ii", lpm2.zone_sync)
        self.assertEqual(lpm2.zone_sync["pair-ii"]["mode"], "scene_link")

        # H3: Global Break trigger preserves active zone_sync links
        ledfx.config.live_settings = LiveSettingsConfig(
            sceneTriggers={GLOBAL_ZONE: {"breakScene": "portable-sweep", "hitScene": "tier-depth"}}
        )
        asyncio.run(lpm2.set_break(True))
        self.assertIn("pair-ii", lpm2.zone_sync)
        asyncio.run(lpm2.set_break(False))

        # Wave 2: Hit Scene preserves scene_link followers & manual scene clears stale Hit Scene snapshot
        asyncio.run(lpm2.set_hold("hit-scene", True, zone_id="pair-i"))
        self.assertIn("pair-ii", lpm2.zone_sync)
        self.assertTrue(lpm2.hit_scene_active.get("pair-i"))
        asyncio.run(lpm2.activate_scene_atomic("portable-sweep", zone_id="pair-i"))
        self.assertFalse(lpm2.hit_scene_active.get("pair-i", False))
        self.assertNotIn("hit:pair-i", lpm2._momentary_restores)

        # Wave 2: Cue validation rejects mismatched setup_id and __rig__ + member zone conflict
        ledfx.config.setup_cues["wrong-setup-cue"] = SetupCue(
            name="Wrong Setup",
            setup_id="other-setup",
            zone_scenes={"front": "portable-sweep"},
        )
        with self.assertRaises(ValueError):
            asyncio.run(lpm2.activate_cue_atomic("wrong-setup-cue"))

        ledfx.config.setup_cues["conflict-cue"] = SetupCue(
            name="Conflict Cue",
            setup_id="full-club",
            zone_scenes={RIG_ZONE: "portable-sweep", "front": "portable-sweep"},
        )
        with self.assertRaises(ValueError):
            asyncio.run(lpm2.activate_cue_atomic("conflict-cue"))
        self.assertIn("pair-ii", lpm2.zone_sync)

        # H4: Whole-Rig (__rig__) _virtual_zones, _is_zone_enabled, and zone_out_mode
        asyncio.run(lpm2.activate_scene_atomic("tier-depth", zone_id=RIG_ZONE))
        self.assertTrue(lpm2._rig_mode_active)
        self.assertEqual(lpm2._virtual_zones("pair-i-pillars"), [RIG_ZONE])
        self.assertTrue(lpm2._is_zone_enabled(RIG_ZONE))
        asyncio.run(
            lpm2.handle_action("set_out_mode", {"mode": "black", "zone_id": RIG_ZONE})
        )
        self.assertEqual(lpm2.zone_out_mode.get(RIG_ZONE), "black")

        # L1: GLOBAL_ZONE ("__all__") normalizes to global scope in set_out_mode
        asyncio.run(
            lpm2.handle_action(
                "set_out_mode", {"mode": "black", "zone_id": GLOBAL_ZONE}
            )
        )
        self.assertTrue(lpm2.master_blackout)
        asyncio.run(
            lpm2.handle_action(
                "set_out_mode", {"mode": "normal", "zone_id": GLOBAL_ZONE}
            )
        )
        self.assertFalse(lpm2.master_blackout)

        # L2: _rig_virtual_id respects MAX_ID_LENGTH
        long_sid = "a" * 150
        self.assertLessEqual(len(lpm2._rig_virtual_id(long_sid, "depth")), MAX_ID_LENGTH)

        # H6: apply_genre_pack_audio_tuning catches conflicting beat range ValidationError
        ledfx.config.audio = AudioConfig(beat_min_freq=40, beat_max_freq=60)
        bad_pack = GenrePack(name="Bad Range", audio_tuning={"beat_min_freq": 80})
        applied = apply_genre_pack_audio_tuning(ledfx, bad_pack)
        self.assertEqual(applied, {})
        self.assertEqual(ledfx.config.audio.beat_min_freq, 40)

        # M6: _SyntheticAudioData provides block_time() and sections() for DropPulse
        synth = _SyntheticAudioData(bpm=128.0)
        synth.step(0.5)
        self.assertAlmostEqual(synth.block_time(), 0.5)
        self.assertIsNone(synth.sections())

    def test_rest_api_registers_setups_and_cues(self):
        from ledfx.api import RestApi

        rest = RestApi(None)
        paths = {cls.ENDPOINT_PATH for cls in rest.classes().values()}
        self.assertIn("/api/setups", paths)
        self.assertIn("/api/cues", paths)


if __name__ == "__main__":
    unittest.main()
