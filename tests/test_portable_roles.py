"""Offline unit & regression tests for Plan A4.1 — Semantic Roles & Portable Scenes."""

from __future__ import annotations

import json
import unittest
from pathlib import Path
from types import SimpleNamespace

from ledfx.api.scene_preview import _snapshot_scene_specs
from ledfx.configuration.models import (
    LayoutProfile,
    LayoutVirtualMapping,
    Scene,
    SceneVirtual,
    VirtualConfig,
)
from ledfx.roles import (
    effective_semantic_roles,
    infer_role_for_virtual,
    resolve_scene_for_layout,
)
from ledfx.scenes import Scenes
from tests.fakes import FakeEffect, FakeVirtual, make_events

REPO_ROOT = Path(__file__).resolve().parent.parent
CONFIG_DIR = REPO_ROOT / "config"


def _make_profiles() -> dict[str, LayoutProfile]:
    return {
        "libelle": LayoutProfile(
            name="Libelle",
            virtuals={
                "rotator3000": LayoutVirtualMapping(rows=1, grouping=1, segments=[]),
                "rotator6000": LayoutVirtualMapping(rows=1, grouping=1, segments=[]),
                "dragonfly": LayoutVirtualMapping(rows=1, grouping=1, segments=[]),
                "remap": LayoutVirtualMapping(rows=18, grouping=1, segments=[]),
                "leri": LayoutVirtualMapping(rows=1, grouping=1, segments=[]),
                "re": LayoutVirtualMapping(rows=1, grouping=1, segments=[]),
                "libelle-top": LayoutVirtualMapping(rows=1, grouping=1, segments=[]),
                "libelle-mid": LayoutVirtualMapping(rows=1, grouping=1, segments=[]),
                "libelle-bottom": LayoutVirtualMapping(rows=1, grouping=1, segments=[]),
            },
            semantic_roles={
                "all": "rotator3000",
                "copy": "dragonfly",
                "matrix": "remap",
                "left": "leri",
                "right": "re",
                "top": "libelle-top",
                "mid": "libelle-mid",
                "bottom": "libelle-bottom",
            },
        ),
        "duo": LayoutProfile(
            name="Pair",
            scene_tag="duo",
            enabled=False,
            virtuals={
                "duo-pillars": LayoutVirtualMapping(rows=1, grouping=1, segments=[]),
                "duo-copy": LayoutVirtualMapping(rows=1, grouping=1, segments=[]),
                "duo-matrix": LayoutVirtualMapping(rows=9, grouping=1, segments=[]),
            },
            semantic_roles={
                "all": "duo-pillars",
                "copy": "duo-copy",
                "matrix": "duo-matrix",
            },
        ),
        "pair-i": LayoutProfile(
            name="Pair I",
            parent_layout_id="duo",
            role_map={
                "duo-pillars": "duo-pillars",
                "duo-copy": "duo-copy",
                "duo-matrix": "duo-matrix",
            },
            virtuals={
                "duo-pillars": LayoutVirtualMapping(rows=1, grouping=1, segments=[]),
                "duo-copy": LayoutVirtualMapping(rows=1, grouping=1, segments=[]),
                "duo-matrix": LayoutVirtualMapping(rows=9, grouping=1, segments=[]),
            },
        ),
        "pair-ii": LayoutProfile(
            name="Pair II",
            parent_layout_id="duo",
            role_map={
                "duo-pillars": "pair-ii-pillars",
                "duo-copy": "pair-ii-copy",
                "duo-matrix": "pair-ii-matrix",
            },
            virtuals={
                "pair-ii-pillars": LayoutVirtualMapping(rows=1, grouping=1, segments=[]),
                "pair-ii-copy": LayoutVirtualMapping(rows=1, grouping=1, segments=[]),
                "pair-ii-matrix": LayoutVirtualMapping(rows=9, grouping=1, segments=[]),
            },
        ),
        "single": LayoutProfile(
            name="Single",
            virtuals={
                "single-tube": LayoutVirtualMapping(rows=1, grouping=1, segments=[]),
                "single-matrix": LayoutVirtualMapping(rows=4, grouping=1, segments=[]),
            },
            semantic_roles={
                "all": "single-tube",
                "matrix": "single-matrix",
            },
        ),
        "dmx-rig": LayoutProfile(
            name="DMX Rig",
            scene_tag="dmx",
            virtuals={
                "dmx-pars": LayoutVirtualMapping(rows=1, grouping=1, segments=[]),
                "dmx-wash": LayoutVirtualMapping(rows=1, grouping=1, segments=[]),
            },
        ),
    }


class _MiniVirtualsManager:
    """Lightweight in-memory Virtuals manager for testing Scenes.activate/deactivate/is_active."""

    def __init__(self, vids: dict[str, FakeVirtual]) -> None:
        self._vids = vids
        self.runtime_configs: dict[str, VirtualConfig] = {}

    def get(self, vid: str) -> FakeVirtual | None:
        return self._vids.get(vid)

    def values(self):
        return self._vids.values()

    def set_runtime_config(self, vid: str, cfg: VirtualConfig) -> None:
        v = self._vids[vid]
        v.config = cfg
        self.runtime_configs[vid] = cfg

    def set_effect(
        self,
        vid: str,
        effect_type: str,
        config: object,
        fallback: object = None,
        store: bool = True,
    ) -> None:
        v = self._vids[vid]
        cfg_dict = (
            config.model_dump()
            if hasattr(config, "model_dump")
            else dict(config)  # type: ignore[arg-type]
        )
        v.active_effect = FakeEffect(effect_type, cfg_dict)
        v.base_effect_config = v.active_effect.config
        v.active = True

    def clear_effect(self, vid: str, store: bool = True) -> None:
        v = self._vids[vid]
        v.active_effect = None
        v.base_effect_config = None
        v.active = False


class _MiniEffectConfigModel:
    @classmethod
    def model_validate(cls, data: object) -> SimpleNamespace:
        d = dict(data) if isinstance(data, dict) else {}
        return SimpleNamespace(model_dump=lambda: dict(d), **d)


class _MiniEffectsRegistry:
    def types(self) -> tuple[str, ...]:
        return ("bars", "scroll", "singleColor", "tube_beat_flash")

    def get_class(self, effect_type: str) -> object:
        return SimpleNamespace(
            config_model=lambda: _MiniEffectConfigModel,
            schema=lambda: {"properties": {}},
            get_combined_default_schema=dict,
        )


class TestSemanticRolesAndInheritance(unittest.TestCase):
    def test_child_layout_inherits_parent_roles_via_role_map(self) -> None:
        profiles = _make_profiles()
        self.assertEqual(
            effective_semantic_roles("pair-i", profiles),
            {"all": "duo-pillars", "copy": "duo-copy", "matrix": "duo-matrix"},
        )
        self.assertEqual(
            effective_semantic_roles("pair-ii", profiles),
            {
                "all": "pair-ii-pillars",
                "copy": "pair-ii-copy",
                "matrix": "pair-ii-matrix",
            },
        )

    def test_child_semantic_roles_override_inherited(self) -> None:
        profiles = _make_profiles()
        profiles["pair-ii"].semantic_roles = {"all": "pair-ii-copy"}
        eff = effective_semantic_roles("pair-ii", profiles)
        self.assertEqual(eff["all"], "pair-ii-copy")
        self.assertEqual(eff["matrix"], "pair-ii-matrix")

    def test_parent_cycle_guard(self) -> None:
        profiles = {
            "a": LayoutProfile(name="A", parent_layout_id="b"),
            "b": LayoutProfile(name="B", parent_layout_id="a"),
        }
        self.assertEqual(effective_semantic_roles("a", profiles), {})


class TestPortableSceneResolution(unittest.TestCase):
    def test_explicit_roles_resolve_and_deduplicate_collisions(self) -> None:
        profiles = _make_profiles()
        scene = Scene(
            name="3-Tier Portable",
            roles={
                "top": SceneVirtual(type="bars", config={"speed": 1.0}),
                "mid": SceneVirtual(type="scroll", config={"speed": 2.0}),
                "bottom": SceneVirtual(type="singleColor", config={"color": "#ff0000"}),
            },
        )
        # On libelle, all three roles exist directly
        lib_targets = resolve_scene_for_layout(
            scene, layout_id="libelle", layout_profiles=profiles
        )
        self.assertEqual(
            {t.target_vid: t.entry.type for t in lib_targets},
            {
                "libelle-top": "bars",
                "libelle-mid": "scroll",
                "libelle-bottom": "singleColor",
            },
        )
        self.assertTrue(all(t.fallback_from is None for t in lib_targets))

        # On single, top/mid/bottom all fall back to single-tube; mid has highest
        # tie-break priority among (mid > top > bottom) and smaller fallback distance (2 vs 3)!
        single_targets = resolve_scene_for_layout(
            scene, layout_id="single", layout_profiles=profiles
        )
        self.assertEqual(len(single_targets), 1)
        self.assertEqual(single_targets[0].target_vid, "single-tube")
        self.assertEqual(single_targets[0].source_key, "mid")
        self.assertEqual(single_targets[0].entry.type, "scroll")
        self.assertEqual(single_targets[0].fallback_from, "mid")

    def test_exact_role_beats_fallback_on_collision(self) -> None:
        profiles = _make_profiles()
        scene = Scene(
            name="Copy + All",
            roles={
                "copy": SceneVirtual(type="bars", config={}),
                "all": SceneVirtual(type="scroll", config={}),
            },
        )
        # On single, 'copy' falls back to 'all' (distance 1), while 'all' is exact (distance 0)
        targets = resolve_scene_for_layout(
            scene, layout_id="single", layout_profiles=profiles
        )
        self.assertEqual(len(targets), 1)
        self.assertEqual(targets[0].target_vid, "single-tube")
        self.assertEqual(targets[0].source_key, "all")
        self.assertIsNone(targets[0].fallback_from)

    def test_rings_fallback_injects_grouping_4_unless_overridden(self) -> None:
        profiles = _make_profiles()
        sc_default = Scene(
            name="Rings Default",
            roles={"rings": SceneVirtual(type="bars", config={})},
        )
        targets = resolve_scene_for_layout(
            sc_default, layout_id="pair-ii", layout_profiles=profiles
        )
        self.assertEqual(len(targets), 1)
        self.assertEqual(targets[0].target_vid, "pair-ii-pillars")
        self.assertEqual(targets[0].fallback_from, "rings")
        self.assertEqual(targets[0].extra_virtual_config, {"grouping": 4})
        self.assertEqual(targets[0].merged_virtual_config(), {"grouping": 4})

        sc_custom = Scene(
            name="Rings Explicit Grouping",
            roles={
                "rings": SceneVirtual(
                    type="bars", config={}, virtual_config={"grouping": 2}
                )
            },
        )
        targets2 = resolve_scene_for_layout(
            sc_custom, layout_id="pair-ii", layout_profiles=profiles
        )
        self.assertIsNone(targets2[0].extra_virtual_config)
        self.assertEqual(targets2[0].merged_virtual_config(), {"grouping": 2})

    def test_hybrid_scene_concrete_override_wins_and_merges(self) -> None:
        profiles = _make_profiles()
        scene = Scene(
            name="Hybrid",
            virtuals={
                "rotator3000": SceneVirtual(type="singleColor", config={"color": "#00ff00"}),
                "dmx-pars": SceneVirtual(type="bars", config={}),
            },
            roles={
                "all": SceneVirtual(type="scroll", config={}),
                "copy": SceneVirtual(type="bars", config={}),
            },
        )
        # On libelle: concrete rotator3000 wins over role 'all', while role 'copy' -> dragonfly merges
        lib_targets = resolve_scene_for_layout(
            scene, layout_id="libelle", layout_profiles=profiles
        )
        self.assertEqual(
            {t.target_vid: (t.via, t.entry.type) for t in lib_targets},
            {
                "rotator3000": ("direct", "singleColor"),
                "dragonfly": ("semantic_role", "bars"),
            },
        )
        # On dmx-rig: only concrete dmx-pars matches (roles skipped for DMX layout)
        dmx_targets = resolve_scene_for_layout(
            scene, layout_id="dmx-rig", layout_profiles=profiles
        )
        self.assertEqual([t.target_vid for t in dmx_targets], ["dmx-pars"])

    def test_dynamic_cross_layout_inference_and_dmx_isolation(self) -> None:
        profiles = _make_profiles()
        libelle_scene = Scene(
            name="Libelle Bars",
            virtuals={
                "rotator3000": SceneVirtual(type="bars", config={}),
                "dragonfly": SceneVirtual(),  # legacy empty {} ignored
            },
        )
        # Native layout -> Tier A direct
        native = resolve_scene_for_layout(
            libelle_scene, layout_id="libelle", layout_profiles=profiles
        )
        self.assertEqual(len(native), 1)
        self.assertEqual(native[0].via, "direct")
        self.assertEqual(native[0].target_vid, "rotator3000")

        # Cross-layout onto pair-ii -> Tier C inferred_role
        adapted = resolve_scene_for_layout(
            libelle_scene, layout_id="pair-ii", layout_profiles=profiles
        )
        self.assertEqual(len(adapted), 1)
        self.assertEqual(adapted[0].via, "inferred_role")
        self.assertEqual(adapted[0].target_vid, "pair-ii-pillars")

        # allow_inferred=False excludes cross-layout concrete scene
        self.assertEqual(
            resolve_scene_for_layout(
                libelle_scene,
                layout_id="pair-ii",
                layout_profiles=profiles,
                allow_inferred=False,
            ),
            [],
        )

        # Unmapped tube virtual (rotator6000) infers 'all' via geometry heuristic
        rot6k_scene = Scene(
            name="Rotator 6000",
            virtuals={"rotator6000": SceneVirtual(type="scroll", config={})},
        )
        on_single = resolve_scene_for_layout(
            rot6k_scene, layout_id="single", layout_profiles=profiles
        )
        self.assertEqual([t.target_vid for t in on_single], ["single-tube"])
        self.assertEqual(on_single[0].via, "inferred_role")

        # DMX isolation: tube scene never resolves onto dmx-rig
        self.assertEqual(
            resolve_scene_for_layout(
                libelle_scene, layout_id="dmx-rig", layout_profiles=profiles
            ),
            [],
        )

        # DMX isolation: DMX scene never infers onto tube layouts
        dmx_scene = Scene(
            name="DMX Wash",
            virtuals={"dmx-pars": SceneVirtual(type="bars", config={})},
        )
        self.assertEqual(
            resolve_scene_for_layout(
                dmx_scene, layout_id="libelle", layout_profiles=profiles
            ),
            [],
        )
        self.assertEqual(
            resolve_scene_for_layout(
                dmx_scene, layout_id="pair-ii", layout_profiles=profiles
            ),
            [],
        )
        self.assertIsNone(infer_role_for_virtual("dmx-pars", profiles))


class TestScenesManagerAndPreviewIntegration(unittest.TestCase):
    def _make_ledfx(self) -> SimpleNamespace:
        profiles = _make_profiles()
        v_map: dict[str, FakeVirtual] = {}
        for vid, px in (
            ("rotator3000", 216),
            ("duo-pillars", 72),
            ("pair-ii-pillars", 72),
            ("single-tube", 36),
        ):
            fv = FakeVirtual(vid, active=False)
            fv.pixel_count = px
            fv.config = VirtualConfig(name=vid)
            fv.entry = SimpleNamespace(config=VirtualConfig(name=vid))
            v_map[vid] = fv

        config = SimpleNamespace(
            scenes={},
            layout_profiles=profiles,
            active_layout_id="libelle",
            virtuals=[],
            user_presets={},
        )
        ledfx = SimpleNamespace(
            config=config,
            config_store=SimpleNamespace(
                request_save=lambda: None, read_only=False, safe_mode=False
            ),
            virtuals=_MiniVirtualsManager(v_map),
            effects=_MiniEffectsRegistry(),
            devices={},
            events=make_events(),
            loop=None,
            safe_mode=False,
        )
        ledfx.scenes = Scenes(ledfx)
        return ledfx

    def test_activate_rings_fallback_sets_and_restores_grouping(self) -> None:
        ledfx = self._make_ledfx()
        ledfx.config.scenes["ring-pulse"] = Scene(
            name="Ring Pulse",
            roles={"rings": SceneVirtual(type="bars", config={})},
        )

        ok = ledfx.scenes.activate("ring-pulse", layout_id="single", persist=False)
        self.assertTrue(ok)
        single_v = ledfx.virtuals.get("single-tube")
        self.assertIsNotNone(single_v.active_effect)
        self.assertEqual(single_v.active_effect.type, "bars")
        self.assertEqual(single_v.config.grouping, 4)
        self.assertTrue(ledfx.scenes.is_active("ring-pulse", layout_id="single"))

        ledfx.scenes.deactivate("ring-pulse", layout_id="single")
        self.assertIsNone(single_v.active_effect)
        self.assertEqual(single_v.config.grouping, 1)
        self.assertFalse(ledfx.scenes.is_active("ring-pulse", layout_id="single"))

    def test_scene_preview_specs_resolve_for_target_layout(self) -> None:
        ledfx = self._make_ledfx()
        ledfx.config.scenes["portable-rings"] = Scene(
            name="Portable Rings",
            roles={"rings": SceneVirtual(type="bars", config={"speed": 1.5})},
        )
        specs = _snapshot_scene_specs(
            ledfx,
            "portable-rings",
            config_overrides={"rings": {"speed": 2.5}},
            layout_id="pair-ii",
        )
        self.assertIsNotNone(specs)
        assert specs is not None
        self.assertEqual(len(specs), 1)
        vid, eff_type, eff_cfg, raw_px, eff_px, v_cfg, _dev = specs[0]
        self.assertEqual(vid, "pair-ii-pillars")
        self.assertEqual(eff_type, "bars")
        self.assertEqual(eff_cfg["speed"], 2.5)
        self.assertEqual(raw_px, 72)
        self.assertEqual(v_cfg["grouping"], 4)
        self.assertEqual(eff_px, 18)


class TestExistingConfigRegression(unittest.TestCase):
    """Verify all 192 existing scenes and 6 layouts in config/ are 100% unbroken."""

    def test_all_192_scenes_zero_diff_and_exact_native_resolution(self) -> None:
        layouts_raw = json.loads((CONFIG_DIR / "layouts.json").read_text("utf-8"))
        scenes_raw = json.loads((CONFIG_DIR / "scenes.json").read_text("utf-8"))
        virtuals_raw = json.loads((CONFIG_DIR / "virtuals.json").read_text("utf-8"))

        profiles = {
            lid: LayoutProfile.model_validate(pdata)
            for lid, pdata in layouts_raw.items()
        }
        scenes = {
            sid: Scene.model_validate(sdata) for sid, sdata in scenes_raw.items()
        }
        self.assertGreaterEqual(len(scenes), 192)
        self.assertEqual(
            set(profiles.keys()),
            {"dmx-rig", "duo", "libelle", "pair-i", "pair-ii", "single"},
        )

        # 1. Zero-diff serialization: no existing scene gains a 'roles' key
        for sid, sc in scenes.items():
            dumped = sc.model_dump()
            self.assertNotIn("roles", dumped, f"Scene {sid} unexpectedly serialized 'roles'")

        # 2. Every existing scene resolves identically on its native layout(s) and pair-i/pair-ii
        for sid, sc in scenes.items():
            actionable_vids = {
                vid
                for vid, vc in sc.virtuals.items()
                if vc.model_dump()
                and (vc.action or ("activate" if vc.type else "ignore")) != "ignore"
            }
            if not actionable_vids:
                continue

            for lid, prof in profiles.items():
                if prof.role_map:
                    expected = {
                        prof.role_map[v]
                        for v in actionable_vids
                        if v in prof.role_map
                    } | (actionable_vids & set(prof.virtuals.keys()))
                else:
                    expected = actionable_vids & set(prof.virtuals.keys())

                if not expected:
                    continue

                targets = resolve_scene_for_layout(
                    sc, layout_id=lid, layout_profiles=profiles
                )
                self.assertEqual(
                    {t.target_vid for t in targets},
                    expected,
                    f"Scene {sid} native resolution changed on layout {lid}",
                )
                self.assertTrue(
                    all(t.via in ("direct", "role_map") for t in targets),
                    f"Scene {sid} unexpectedly used fallback on native layout {lid}",
                )

        # 3. Spot-check cross-layout dynamic playback on real config
        cfg_virts = [
            SimpleNamespace(
                id=v["id"],
                config=SimpleNamespace(**v["config"]),
                segments=v.get("segments", []),
            )
            for v in virtuals_raw
        ]
        # Pick any libelle rotator3000 scene and play it on single and pair-ii
        lib_sid = next(
            sid
            for sid, sc in scenes.items()
            if "rotator3000" in sc.virtuals
            and sc.virtuals["rotator3000"].type
            and not (set(sc.virtuals.keys()) & {"single-tube", "duo-pillars"})
        )
        t_single = resolve_scene_for_layout(
            scenes[lib_sid],
            layout_id="single",
            layout_profiles=profiles,
            config_virtuals=cfg_virts,
        )
        self.assertEqual([t.target_vid for t in t_single], ["single-tube"])
        self.assertEqual(t_single[0].via, "inferred_role")

        t_pair2 = resolve_scene_for_layout(
            scenes[lib_sid],
            layout_id="pair-ii",
            layout_profiles=profiles,
            config_virtuals=cfg_virts,
        )
        self.assertEqual([t.target_vid for t in t_pair2], ["pair-ii-pillars"])
        self.assertEqual(t_pair2[0].via, "inferred_role")


if __name__ == "__main__":
    unittest.main()
