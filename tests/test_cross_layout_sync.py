"""Offline unit tests for Plan A4.3 Cross-Layout Sync (Scene Link & Frame Mirror)."""

from __future__ import annotations

import asyncio
import threading
import unittest
from types import SimpleNamespace

import numpy as np

from ledfx.configuration.models import (
    LayoutProfile,
    LayoutVirtualMapping,
    LiveSettingsConfig,
    Scene,
    SceneVirtual,
    VirtualConfig,
)
from ledfx.effects.overlays import SolidHoldOverlay
from ledfx.live_state import LivePerformanceManager
from ledfx.roles import resolve_scene_for_layout
from ledfx.virtuals import Virtual, Virtuals, transform_mirrored_frame
from tests.fakes import FakeEffect, FakeVirtual, make_events


class _MirrorTestDevice:
    def __init__(self, dev_id: str, pixel_count: int = 36) -> None:
        self.id = dev_id
        self.name = dev_id
        self.pixel_count = pixel_count
        self.max_refresh_rate = 60
        self._active = False
        self._activation_requested = False
        self.segments: dict[str, list[tuple[int, int]]] = {}
        self.last_data: list[tuple[np.ndarray, int, int]] = []
        self.cleared_flushes = 0

    def is_active(self) -> bool:
        return self._active

    def is_activation_requested(self) -> bool:
        return self._activation_requested

    def activate(self) -> None:
        self._active = True
        self._activation_requested = True

    def deactivate(self) -> None:
        self._active = False
        self._activation_requested = False

    def add_segments_batch(
        self, vid: str, segs: list[tuple[int, int]], force: bool = True
    ) -> None:
        self.segments[vid] = list(segs)

    def clear_virtual_segments(self, vid: str) -> None:
        self.segments.pop(vid, None)

    def update_pixels(self, vid: str, data: list[tuple[np.ndarray, int, int]]) -> None:
        self.last_data = [(arr.copy(), s, e) for arr, s, e in data]

    def flush_cleared_frame(self) -> None:
        self.cleared_flushes += 1


class _MirrorFakeVirtual(FakeVirtual):
    """FakeVirtual extended with mirror hooks for SyncMixin unit tests."""

    def __init__(self, vid: str, effect: FakeEffect | None = None) -> None:
        super().__init__(vid, effect=effect)
        self.mirror_targets: list[tuple[_MirrorFakeVirtual, str]] = []
        self.mirror_source_id: str | None = None
        self.exited_with_black: bool | None = None

    @property
    def is_mirror_follower(self) -> bool:
        return self.mirror_source_id is not None

    def add_mirror_target(
        self, follower: _MirrorFakeVirtual, transform: str = "copy"
    ) -> None:
        self.mirror_targets = [
            (v, tr) for v, tr in self.mirror_targets if v.id != follower.id
        ]
        self.mirror_targets.append((follower, transform))

    def remove_mirror_target(self, follower_id: str) -> bool:
        before = len(self.mirror_targets)
        self.mirror_targets = [
            (v, tr) for v, tr in self.mirror_targets if v.id != follower_id
        ]
        return len(self.mirror_targets) < before

    def enter_mirror_follower(self, source_id: str) -> None:
        self.active = False
        self.mirror_source_id = source_id

    def exit_mirror_follower(self, *, flush_black: bool = True) -> None:
        self.mirror_source_id = None
        self.exited_with_black = flush_black

    def list_overlays(self) -> list[dict[str, object]]:
        return []

    def set_base_effect_config(self, _eff_type: str | None, cfg: object) -> None:
        self._base_effect_config = cfg

    @property
    def base_effect_config(self) -> object:
        raw = getattr(self, "_base_effect_config", None)
        if raw is None and self.active_effect is not None:
            raw = self.active_effect.config
        if isinstance(raw, dict):
            return SimpleNamespace(as_dict=lambda d=raw: dict(d))
        return raw

    def apply_runtime_effect_config(self, cfg: dict[str, object]) -> bool:
        if self.active_effect is None:
            return False
        self.active_effect.config = dict(cfg)
        return True


class _FakeVirtualsRegistry(dict):
    def clear_effect(self, vid: str, *, store: bool = True) -> None:
        v = self.get(str(vid))
        if v is not None:
            v.active = False
            v.active_effect = None

    def set_effect(
        self, vid: str, eff_type: str, cfg: object, *, store: bool = True
    ) -> None:
        v = self.get(str(vid))
        if v is not None:
            cfg_dict = cfg.model_dump() if hasattr(cfg, "model_dump") else dict(cfg)
            eff = FakeEffect(eff_type, cfg_dict)
            v.active_effect = eff
            v.set_base_effect_config(eff_type, eff.config)
            v.active = True


class _FakeScenesRegistry:
    def __init__(self, ledfx: SimpleNamespace, scenes: dict[str, Scene]) -> None:
        self._ledfx = ledfx
        self._scenes = scenes
        self.activated: list[tuple[str, str | None]] = []

    def get(self, sid: str) -> Scene | None:
        return self._scenes.get(sid)

    def resolve_targets(
        self, sc: Scene, *, layout_id: str | None = None, allow_inferred: bool = True
    ):
        return resolve_scene_for_layout(
            sc,
            layout_id=layout_id,
            layout_profiles=self._ledfx.config.layout_profiles,
            virtuals=self._ledfx.virtuals,
            config_virtuals={},
            devices={},
            active_layout_id="pair-i",
            allow_inferred=allow_inferred,
        )

    def activate(
        self, sid: str, *, persist: bool = True, layout_id: str | None = None
    ) -> bool:
        sc = self._scenes.get(sid)
        if sc is None:
            return False
        self.activated.append((sid, layout_id))
        targets = self.resolve_targets(sc, layout_id=layout_id)
        mgr = getattr(self._ledfx, "live_state", None)
        for t in targets:
            v = self._ledfx.virtuals.get(t.target_vid)
            if v is None or not t.entry.type:
                continue
            base_cfg = dict(t.entry.config or {})
            eff_cfg = (
                mgr.compose_effect_config(t.target_vid, t.entry.type, base_cfg)
                if mgr is not None
                else base_cfg
            )
            eff = FakeEffect(t.entry.type, eff_cfg)
            v.active_effect = eff
            v.set_base_effect_config(t.entry.type, FakeEffect(t.entry.type, base_cfg).config)
            v.active = True
        return True


def _make_sync_harness() -> tuple[SimpleNamespace, LivePerformanceManager]:
    duo = LayoutProfile(
        name="Duo",
        enabled=False,
        virtuals={
            "duo-pillars": LayoutVirtualMapping(rows=1, grouping=1, segments=[]),
            "duo-copy": LayoutVirtualMapping(rows=1, grouping=1, segments=[]),
        },
        semantic_roles={"all": "duo-pillars", "copy": "duo-copy"},
    )
    pair_i = LayoutProfile(
        name="Pair I",
        enabled=True,
        parent_layout_id="duo",
        role_map={"duo-pillars": "duo-pillars", "duo-copy": "duo-copy"},
        virtuals={
            "duo-pillars": LayoutVirtualMapping(rows=1, grouping=1, segments=[]),
            "duo-copy": LayoutVirtualMapping(rows=1, grouping=1, segments=[]),
        },
    )
    pair_ii = LayoutProfile(
        name="Pair II",
        enabled=True,
        parent_layout_id="duo",
        role_map={"duo-pillars": "pair-ii-pillars", "duo-copy": "pair-ii-copy"},
        virtuals={
            "pair-ii-pillars": LayoutVirtualMapping(rows=1, grouping=1, segments=[]),
            "pair-ii-copy": LayoutVirtualMapping(rows=1, grouping=1, segments=[]),
        },
    )
    single = LayoutProfile(
        name="Single",
        enabled=True,
        virtuals={
            "single-tube": LayoutVirtualMapping(rows=1, grouping=1, segments=[]),
        },
        semantic_roles={"all": "single-tube", "copy": "single-tube"},
    )

    virtuals = _FakeVirtualsRegistry(
        {
            "duo-pillars": _MirrorFakeVirtual("duo-pillars"),
            "duo-copy": _MirrorFakeVirtual("duo-copy"),
            "pair-ii-pillars": _MirrorFakeVirtual("pair-ii-pillars"),
            "pair-ii-copy": _MirrorFakeVirtual("pair-ii-copy"),
            "single-tube": _MirrorFakeVirtual("single-tube"),
        }
    )

    scenes_dict = {
        "beat-helix": Scene(
            name="Beat Helix",
            virtuals={
                "duo-pillars": SceneVirtual(
                    type="tube_beat_flash",
                    config={
                        "flip": False,
                        "mirror_sides": False,
                        "direction": "out",
                        "beat_offset": 0.0,
                        "brightness": 0.9,
                        "color": "#ff0000",
                    },
                )
            },
        ),
        "other-scene": Scene(
            name="Other Scene",
            roles={
                "all": SceneVirtual(
                    type="tube_beat_flash",
                    config={"flip": True, "brightness": 0.8},
                )
            },
        ),
    }

    class _FakeEffectCls:
        @staticmethod
        def schema():
            return {
                "properties": {
                    "flip": {"type": "boolean"},
                    "mirror_sides": {"type": "boolean"},
                    "direction": {"type": "string"},
                    "beat_offset": {
                        "type": "number",
                        "minimum": 0.0,
                        "maximum": 1.0,
                    },
                    "brightness": {
                        "type": "number",
                        "minimum": 0.0,
                        "maximum": 1.0,
                    },
                    "color": {"type": "string"},
                }
            }

    effects = SimpleNamespace(get_class=lambda _t: _FakeEffectCls)
    config = SimpleNamespace(
        live_settings=LiveSettingsConfig(),
        layout_profiles={
            "duo": duo,
            "pair-i": pair_i,
            "pair-ii": pair_ii,
            "single": single,
        },
        palettes=[
            {
                "name": "Acid",
                "colors": ["#00ff00", "#00ffff", "#ff00ff", "#ffff00"],
            }
        ],
        active_genre_pack_id="",
        genre_packs={},
    )
    events = make_events()
    ledfx = SimpleNamespace(
        config=config,
        virtuals=virtuals,
        effects=effects,
        events=events,
        config_store=SimpleNamespace(request_save=lambda: None),
        audio=None,
    )
    ledfx.scenes = _FakeScenesRegistry(ledfx, scenes_dict)
    mgr = LivePerformanceManager(ledfx)
    ledfx.live_state = mgr
    return ledfx, mgr


class TestMirrorTransforms(unittest.TestCase):
    def test_copy_same_length_and_interpolated(self) -> None:
        src = np.arange(72 * 3, dtype=np.float64).reshape((72, 3))
        out = transform_mirrored_frame(src, 72, "copy")
        np.testing.assert_array_equal(out, src)
        # Mutating output does not mutate source
        out[0, 0] = -1.0
        self.assertNotEqual(src[0, 0], -1.0)

        interp = transform_mirrored_frame(src, 36, "copy")
        self.assertEqual(interp.shape, (36, 3))

    def test_reverse_tubes_swaps_36px_tubes_preserving_vertical(self) -> None:
        # 2 tubes of 36 px each: tube 0 has R=10+idx, tube 1 has R=100+idx
        src = np.zeros((72, 3), dtype=np.float64)
        for i in range(36):
            src[i] = [10 + i, 0, 0]
            src[36 + i] = [100 + i, 1, 0]

        out = transform_mirrored_frame(src, 72, "reverse_tubes")
        np.testing.assert_array_equal(out[:36], src[36:])
        np.testing.assert_array_equal(out[36:], src[:36])

    def test_flip_lr_reverses_tubes_and_flips_4_sides(self) -> None:
        # Encode (tube, side, ring) directly into (R, G, B)
        src = np.zeros((72, 3), dtype=np.float64)
        for t in range(2):
            for s in range(4):
                for r in range(9):
                    src[t * 36 + s * 9 + r] = [t, s, r]

        out = transform_mirrored_frame(src, 72, "flip_lr")
        for t in range(2):
            for s in range(4):
                for r in range(9):
                    got = out[t * 36 + s * 9 + r]
                    # Tube swaps (1 - t), side flips (3 - s), ring stays r!
                    np.testing.assert_array_equal(got, [1 - t, 3 - s, r])

    def test_reverse_pixels_reverses_1d(self) -> None:
        src = np.arange(12 * 3, dtype=np.float64).reshape((12, 3))
        out = transform_mirrored_frame(src, 12, "reverse_pixels")
        np.testing.assert_array_equal(out, src[::-1])


class TestVirtualFrameMirrorPipeline(unittest.TestCase):
    def _make_real_virtual(
        self, vid: str, dev_ids: list[str], devices: dict[str, _MirrorTestDevice]
    ) -> Virtual:
        events = make_events()
        ledfx = SimpleNamespace(
            devices=devices,
            events=events,
            config=SimpleNamespace(global_brightness=1.0, global_transitions=False),
            preview_sampler=None,
            virtuals=None,
        )
        v = Virtual(ledfx, VirtualConfig(name=vid, mapping="span", grouping=1))
        v._id = vid
        v._segments = [[did, 0, devices[did].pixel_count - 1, False] for did in dev_ids]
        return v

    def test_push_mirrored_frame_and_independent_follower_overlay(self) -> None:
        dev_f0 = _MirrorTestDevice("wledbb02", 36)
        dev_f1 = _MirrorTestDevice("wledbb03", 36)
        devices = {"wledbb02": dev_f0, "wledbb03": dev_f1}

        follower = self._make_real_virtual(
            "pair-ii-pillars", ["wledbb02", "wledbb03"], devices
        )
        # Wire minimal Virtuals manager so check_and_deactivate_devices runs
        vmgr = object.__new__(Virtuals)
        vmgr._ledfx = follower._ledfx
        vmgr._virtuals = {"pair-ii-pillars": follower}
        follower._ledfx.virtuals = vmgr

        follower.enter_mirror_follower("duo-pillars")
        self.assertTrue(follower.is_mirror_follower)
        self.assertTrue(dev_f0.is_active())
        self.assertTrue(dev_f1.is_active())

        # Push frame with distinct tube 0 (red) and tube 1 (blue) using reverse_tubes
        frame = np.zeros((72, 3), dtype=np.float64)
        frame[:36] = [200.0, 0.0, 0.0]
        frame[36:] = [0.0, 0.0, 220.0]
        ok = follower.push_mirrored_frame(frame, "reverse_tubes")
        self.assertTrue(ok)
        # Tube 0 of follower (wledbb02) should receive blue; tube 1 (wledbb03) red
        np.testing.assert_allclose(dev_f0.last_data[0][0][0], [0.0, 0.0, 220.0])
        np.testing.assert_allclose(dev_f1.last_data[0][0][0], [200.0, 0.0, 0.0])

        # Independent follower blackout overlay zeroes follower without affecting leader frame
        follower.set_overlay(
            SolidHoldOverlay(
                overlay_id="live:zone_blackout:pair-ii",
                color="#000000",
                z_order=98,
                ramp_ms=0.0,
                fade_ms=0.0,
            )
        )
        ok2 = follower.push_mirrored_frame(frame, "reverse_tubes")
        self.assertTrue(ok2)
        np.testing.assert_allclose(dev_f0.last_data[0][0][0], [0.0, 0.0, 0.0])
        np.testing.assert_allclose(dev_f1.last_data[0][0][0], [0.0, 0.0, 0.0])
        # Original leader frame buffer untouched
        np.testing.assert_allclose(frame[0], [200.0, 0.0, 0.0])

        # Non-blocking lock: if follower lock is held, push returns False without blocking
        locked_res: list[bool] = []
        with follower.lock:
            t = threading.Thread(
                target=lambda: locked_res.append(
                    follower.push_mirrored_frame(frame, "copy")
                )
            )
            t.start()
            t.join(timeout=1.0)
        self.assertEqual(locked_res, [False])

        # Clean teardown deactivates follower devices when idle
        follower.exit_mirror_follower(flush_black=True)
        self.assertFalse(follower.is_mirror_follower)
        self.assertFalse(dev_f0.is_active())
        self.assertFalse(dev_f1.is_active())


class TestSyncMixin(unittest.TestCase):
    def test_scene_link_propagation_and_follower_modifiers(self) -> None:
        ledfx, mgr = _make_sync_harness()

        async def _run() -> None:
            # Link pair-ii to pair-i with invert_flip, invert_mirror_sides, phase_offset=0.25
            snap = await mgr.handle_action(
                "set_zone_sync",
                {
                    "layout_id": "pair-ii",
                    "sync_mode": "scene_link",
                    "sync_leader": "pair-i",
                    "invert_flip": True,
                    "invert_mirror_sides": True,
                    "phase_offset": 0.25,
                },
            )
            self.assertIn("pair-ii", snap["zoneSync"])
            self.assertEqual(snap["zoneSync"]["pair-ii"]["mode"], "scene_link")

            # Activate scene on leader pair-i -> automatically propagates to pair-ii
            await mgr.activate_scene_atomic("beat-helix", zone_id="pair-i")
            self.assertEqual(mgr.active_scenes.get("pair-i"), "beat-helix")
            self.assertEqual(mgr.active_scenes.get("pair-ii"), "beat-helix")

            leader_cfg = dict(ledfx.virtuals["duo-pillars"].active_effect.config)
            follower_cfg = dict(ledfx.virtuals["pair-ii-pillars"].active_effect.config)
            # Leader keeps original scene params
            self.assertFalse(leader_cfg["flip"])
            self.assertFalse(leader_cfg["mirror_sides"])
            self.assertEqual(leader_cfg["direction"], "out")
            self.assertAlmostEqual(leader_cfg["beat_offset"], 0.0)
            # Follower gets non-destructive modifiers
            self.assertTrue(follower_cfg["flip"])
            self.assertTrue(follower_cfg["mirror_sides"])
            self.assertEqual(follower_cfg["direction"], "in")
            self.assertAlmostEqual(follower_cfg["beat_offset"], 0.25)

            # Palette change on leader propagates to follower
            await mgr.handle_action(
                "set_palette", {"zone_id": "pair-i", "palette_name": "Acid"}
            )
            self.assertEqual(mgr.active_palette.get("pair-i"), "Acid")
            self.assertEqual(mgr.active_palette.get("pair-ii"), "Acid")

            # Manual scene click on follower auto-unlinks it so DJ isn't stuck
            await mgr.activate_scene_atomic("other-scene", zone_id="pair-ii")
            self.assertNotIn("pair-ii", mgr.zone_sync)

        asyncio.run(_run())

    def test_frame_mirror_pairing_and_teardown(self) -> None:
        ledfx, mgr = _make_sync_harness()

        async def _run() -> None:
            # Shared parent_layout_id ("duo") exact pairing between pair-i and pair-ii
            snap = await mgr.set_zone_sync(
                "pair-ii",
                mode="frame_mirror",
                leader="pair-i",
                transform="flip_lr",
            )
            self.assertEqual(snap["zoneSync"]["pair-ii"]["mode"], "frame_mirror")
            self.assertEqual(snap["zoneSync"]["pair-ii"]["pairedCount"], 2)
            self.assertEqual(
                ledfx.virtuals["pair-ii-pillars"].mirror_source_id, "duo-pillars"
            )
            self.assertEqual(
                ledfx.virtuals["pair-ii-copy"].mirror_source_id, "duo-copy"
            )
            self.assertEqual(
                ledfx.virtuals["duo-pillars"].mirror_targets[0][1], "flip_lr"
            )

            # Semantic-role pairing between pair-i and single (no shared parent)
            snap2 = await mgr.set_zone_sync(
                "single",
                mode="frame_mirror",
                leader="pair-i",
                transform="copy",
            )
            self.assertEqual(snap2["zoneSync"]["single"]["pairedCount"], 1)
            self.assertEqual(
                ledfx.virtuals["single-tube"].mirror_source_id, "duo-pillars"
            )

            # Disabling leader detaches all followers cleanly
            mgr.on_layout_disabled("pair-i")
            self.assertEqual(mgr.zone_sync, {})
            self.assertIsNone(ledfx.virtuals["pair-ii-pillars"].mirror_source_id)
            self.assertIsNone(ledfx.virtuals["single-tube"].mirror_source_id)
            self.assertEqual(ledfx.virtuals["duo-pillars"].mirror_targets, [])

        asyncio.run(_run())

    def test_acyclic_depth_1_validation(self) -> None:
        _ledfx, mgr = _make_sync_harness()

        async def _run() -> None:
            # Self-sync rejected
            with self.assertRaises(ValueError):
                await mgr.set_zone_sync("pair-i", mode="scene_link", leader="pair-i")

            # pair-ii follows pair-i
            await mgr.set_zone_sync("pair-ii", mode="scene_link", leader="pair-i")

            # Chaining single -> pair-ii (depth 2) rejected
            with self.assertRaises(ValueError):
                await mgr.set_zone_sync("single", mode="scene_link", leader="pair-ii")

            # Making active leader pair-i follow single rejected
            with self.assertRaises(ValueError):
                await mgr.set_zone_sync("pair-i", mode="scene_link", leader="single")

        asyncio.run(_run())


if __name__ == "__main__":
    unittest.main()
