"""Unit tests for Cleanup Waves 1 (tube_base dedup) and 2 (layouts/dmx API split)."""

from __future__ import annotations

import json
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import numpy as np

from ledfx.api.dmx import DmxEndpoint, _compute_overlaps
from ledfx.api.layouts import LayoutsEndpoint
from ledfx.configuration.models import (
    DmxConfig,
    LayoutProfile,
    LayoutVirtualMapping,
    VirtualConfig,
)
from ledfx.dmx_universe import DmxUniverseManager
from ledfx.effects.tube_amp_glow import TubeAmpGlowEffect
from ledfx.effects.tube_band_play import TubeBandPlayEffect
from ledfx.effects.tube_base import (
    TubeBandTracker,
    parse_rgb,
    tube_phase_offsets,
)
from ledfx.effects.tube_beat_flash import TubeBeatFlashEffect
from ledfx.effects.tube_break_relay import TubeBreakRelayEffect
from ledfx.effects.tube_echo import TubeEchoEffect
from ledfx.effects.tube_fluorescent import TubeFluorescentEffect
from ledfx.effects.tube_halo import TubeHaloEffect
from ledfx.effects.tube_interference import TubeInterferenceEffect
from ledfx.effects.tube_monolith_shadow import TubeMonolithShadowEffect
from ledfx.effects.tube_reese_swell import TubeReeseSwellEffect
from ledfx.effects.tube_tide import TubeTideEffect
from ledfx.effects.tube_twinkle import TubeTwinkleEffect


class _StubAudioData:
    """Minimal audio-analysis stub for deterministic tube effect smoke tests."""

    def __init__(
        self,
        *,
        low: float = 0.2,
        low_mid: float = 0.15,
        high_mid: float = 0.1,
        mid: float = 0.12,
        high: float = 0.08,
        onset: bool = False,
        beat: bool = False,
        state: str = "normal",
        gate_active: bool = False,
        gate_flash: float = 1.0,
        breakdown_glow: float = 0.0,
    ) -> None:
        self._low = low
        self._low_mid = low_mid
        self._high_mid = high_mid
        self._mid = mid
        self._high = high
        self._onset = onset
        self._beat = beat
        self._state = state
        self._gate_active = gate_active
        self._gate_flash = gate_flash
        self._breakdown_glow = breakdown_glow

    def beat_power(self, filtered: bool = False) -> np.ndarray:
        return np.array([self._low], dtype=np.float64)

    def lows_power(self, filtered: bool = False) -> np.ndarray:
        return np.array([self._low], dtype=np.float64)

    def low_mids_power(self, filtered: bool = False) -> np.ndarray:
        return np.array([self._low_mid], dtype=np.float64)

    def high_mids_power(self, filtered: bool = False) -> np.ndarray:
        return np.array([self._high_mid], dtype=np.float64)

    def mids_power(self, filtered: bool = False) -> np.ndarray:
        return np.array([self._mid], dtype=np.float64)

    def high_power(self, filtered: bool = False) -> np.ndarray:
        return np.array([self._high], dtype=np.float64)

    def onset(self) -> bool:
        return self._onset

    def volume_beat_now(self) -> bool:
        return self._beat

    def energy_state(self) -> str:
        return self._state

    def bass_gate_active(self) -> bool:
        return self._gate_active

    def gate_flash_scale(self) -> float:
        return self._gate_flash

    def gate_sputter_scale(self) -> float:
        return self._gate_flash

    def gate_spark_scale(self) -> float:
        return 1.0

    def breakdown_glow(self) -> float:
        return self._breakdown_glow


class _FakeRequest:
    def __init__(self, payload: object) -> None:
        self._payload = payload

    async def json(self) -> object:
        return self._payload


class TestWave1TubeBaseDedup(unittest.TestCase):
    def test_parse_rgb_returns_float64_vector(self) -> None:
        rgb = parse_rgb("#ff8000")
        self.assertEqual(rgb.dtype, np.float64)
        np.testing.assert_allclose(rgb, np.array([255.0, 128.0, 0.0]))

    def test_tube_phase_offsets_mirror_and_scale(self) -> None:
        np.testing.assert_allclose(
            tube_phase_offsets(6, mirror=True, scale=0.5),
            np.array([0.0, 0.5, 1.0, 0.0, 0.5, 1.0]),
        )
        np.testing.assert_allclose(
            tube_phase_offsets(4, mirror=True, scale=1.0),
            np.array([1.5, 0.5, 0.5, 1.5]),
        )
        np.testing.assert_allclose(
            tube_phase_offsets(4, mirror=False, scale=0.65),
            np.array([0.0, 0.65, 1.30, 1.95]),
        )

    def test_tube_band_tracker_peak_decay_ema_and_drop_edge(self) -> None:
        tracker = TubeBandTracker(peak_decay=(0.8, 0.78, 0.78, 0.78, 0.76))
        f1 = tracker.update(
            _StubAudioData(low=0.8, high=0.5, onset=True, beat=True, state="normal")
        )
        self.assertAlmostEqual(tracker.low, 0.8)
        self.assertAlmostEqual(f1.prev_low_avg, 0.0)
        self.assertAlmostEqual(tracker.low_avg, 0.8 * 0.12)
        self.assertFalse(f1.is_drop)
        self.assertTrue(f1.eval_trigger("beat", 1.0))

        # Second hop: lower levels decay by per-band factors; drop edge fires once
        f2 = tracker.update(_StubAudioData(low=0.0, high=0.0, state="drop"))
        self.assertAlmostEqual(tracker.low, 0.8 * 0.8)
        self.assertAlmostEqual(tracker.high, 0.5 * 0.76)
        self.assertTrue(f2.is_drop)
        f3 = tracker.update(_StubAudioData(low=0.0, high=0.0, state="drop"))
        self.assertFalse(f3.is_drop)

        # EMA mode + read_events=False
        ema_tracker = TubeBandTracker(ema_alpha=0.20)
        f_ema = ema_tracker.update(
            _StubAudioData(low=1.0, beat=True, state="drop"), read_events=False
        )
        self.assertAlmostEqual(ema_tracker.low, 0.20)
        self.assertEqual(ema_tracker.energy_state, "normal")
        self.assertFalse(f_ema.vol_beat)
        self.assertFalse(f_ema.is_drop)
        self.assertAlmostEqual(ema_tracker.band_level("unknown", default=0.5), 0.5)
        self.assertAlmostEqual(ema_tracker.band_level("unknown"), 0.20)

    def test_all_refactored_tube_effects_render_cleanly(self) -> None:
        ledfx = SimpleNamespace(audio=None)
        audio_effects = [
            TubeBeatFlashEffect,
            TubeEchoEffect,
            TubeFluorescentEffect,
            TubeHaloEffect,
            TubeTideEffect,
            TubeAmpGlowEffect,
            TubeReeseSwellEffect,
            TubeBandPlayEffect,
            TubeBreakRelayEffect,
            TubeInterferenceEffect,
            TubeMonolithShadowEffect,
        ]
        frames = [
            _StubAudioData(low=0.1, mid=0.1, high=0.1, state="normal"),
            _StubAudioData(
                low=0.9, low_mid=0.7, high_mid=0.6, mid=0.65, high=0.8,
                onset=True, beat=True, state="drop",
            ),
            _StubAudioData(
                low=0.05, high_mid=0.5, high=0.5, state="breakdown",
                gate_active=True, gate_flash=0.2, breakdown_glow=0.85,
            ),
        ]
        for cls in audio_effects:
            with self.subTest(effect=cls.__name__):
                eff = cls(ledfx, {})
                eff.pixels = np.zeros((216, 3), dtype=np.float64)
                eff.on_activate(216)
                eff.config_updated(eff.config)
                for stub in frames:
                    eff.audio_data_updated(stub)
                    eff.render()
                    self.assertEqual(eff.pixels.shape, (216, 3))
                    self.assertTrue(np.all(np.isfinite(eff.pixels)))
                    self.assertGreaterEqual(float(np.min(eff.pixels)), 0.0)
                    self.assertLessEqual(float(np.max(eff.pixels)), 255.0)

        # Non-audio-reactive TubeTwinkleEffect
        twinkle = TubeTwinkleEffect(ledfx, {})
        twinkle.pixels = np.zeros((216, 3), dtype=np.float64)
        twinkle.on_activate(216)
        twinkle.config_updated(twinkle.config)
        twinkle.render()
        self.assertEqual(twinkle.pixels.shape, (216, 3))
        self.assertTrue(np.all(np.isfinite(twinkle.pixels)))


class TestWave2LayoutsAndDmxEndpoints(unittest.IsolatedAsyncioTestCase):
    def _make_layouts_ledfx(self) -> SimpleNamespace:
        v1_cfg = VirtualConfig(name="Main All", rows=1, grouping=1)
        v1 = SimpleNamespace(
            id="main-all",
            is_device=False,
            active=True,
            config=v1_cfg,
            segments=[["wledbb00", 0, 35, False]],
            entry=SimpleNamespace(active=True),
        )
        v_shared = SimpleNamespace(
            id="shared-v",
            is_device=False,
            active=True,
            config=VirtualConfig(name="Shared", rows=1, grouping=1),
            segments=[["wledbb01", 0, 35, False]],
            entry=SimpleNamespace(active=True),
        )
        virtuals_map: dict[str, SimpleNamespace] = {
            "main-all": v1,
            "shared-v": v_shared,
        }

        class _VirtualsStore:
            def __init__(self) -> None:
                self.fail_on_set_segments = False
                self.removed: list[str] = []

            def values(self) -> list[SimpleNamespace]:
                return list(virtuals_map.values())

            def get(self, vid: str) -> SimpleNamespace | None:
                return virtuals_map.get(vid)

            def add(self, cfg: VirtualConfig) -> SimpleNamespace:
                new_id = cfg.name.lower().replace(" ", "-")
                v = SimpleNamespace(
                    id=new_id,
                    is_device=False,
                    active=True,
                    config=cfg,
                    segments=[],
                    entry=SimpleNamespace(active=True),
                )
                virtuals_map[new_id] = v
                return v

            def set_config(self, vid: str, cfg: VirtualConfig) -> None:
                virtuals_map[vid].config = cfg

            def set_segments(self, vid: str, segs: list[object]) -> None:
                if self.fail_on_set_segments:
                    raise ValueError("simulated bad segment")
                virtuals_map[vid].segments = list(segs)

            def remove(self, vid: str) -> None:
                self.removed.append(vid)
                virtuals_map.pop(vid, None)

        cfg = SimpleNamespace(
            layout_profiles={},
            active_layout_id="",
            safe_mode=False,
        )
        config_store = SimpleNamespace(
            read_only=False,
            request_save=MagicMock(),
        )
        return SimpleNamespace(
            config=cfg,
            config_store=config_store,
            virtuals=_VirtualsStore(),
        )

    async def test_layouts_validation_create_disable_and_provision_rollback(self) -> None:
        ledfx = self._make_layouts_ledfx()
        ep = LayoutsEndpoint(ledfx)

        # Validation rejects wrong primitive type
        res_bad = await ep.post(_FakeRequest({"name": 123}))  # type: ignore[arg-type]
        self.assertEqual(res_bad.status, 200)
        body_bad = json.loads(res_bad.text)
        self.assertEqual(body_bad["status"], "failed")
        self.assertIn('"name" must be a string', body_bad["payload"]["reason"])

        # Create layout with automatic snapshot
        res_ok = await ep.post(
            _FakeRequest(
                {
                    "name": "Rig A",
                    "devices": ["wledbb00", "wledbb01"],
                }
            )  # type: ignore[arg-type]
        )
        body_ok = json.loads(res_ok.text)
        self.assertEqual(body_ok["status"], "success")
        self.assertEqual(ledfx.config.active_layout_id, "rig-a")
        self.assertIn("main-all", ledfx.config.layout_profiles["rig-a"].virtuals)

        # Create second enabled layout sharing only shared-v
        ledfx.config.layout_profiles["rig-other"] = LayoutProfile(
            name="Rig Other",
            enabled=True,
            virtuals={"shared-v": LayoutVirtualMapping(segments=[["wledbb01", 0, 35, False]])},
        )

        # Disabling rig-a deactivates exclusive main-all but keeps shared-v active
        res_dis = await ep.post(
            _FakeRequest({"id": "rig-a", "enabled": False})  # type: ignore[arg-type]
        )
        self.assertEqual(json.loads(res_dis.text)["status"], "success")
        self.assertFalse(ledfx.virtuals.get("main-all").active)
        self.assertFalse(ledfx.virtuals.get("main-all").entry.active)
        self.assertTrue(ledfx.virtuals.get("shared-v").active)

        # Provisioning from parent rolls back newly created virtuals if set_segments fails
        ledfx.virtuals.fail_on_set_segments = True
        with patch("ledfx.api.layouts._v1_segments", side_effect=lambda _v, raw: raw):
            res_fail = await ep.post(
                _FakeRequest(
                    {
                        "name": "Rig B",
                        "parent_layout_id": "rig-a",
                        "devices": ["wledbb02", "wledbb03"],
                        "provision_from_parent": True,
                    }
                )  # type: ignore[arg-type]
            )
        body_fail = json.loads(res_fail.text)
        self.assertEqual(body_fail["status"], "failed")
        self.assertIn("Failed provisioning layout from parent", body_fail["payload"]["reason"])
        self.assertTrue(len(ledfx.virtuals.removed) >= 1)
        self.assertNotIn("rig-b", ledfx.config.layout_profiles)

    async def test_dmx_endpoint_crud_sync_and_triggers(self) -> None:
        universe = DmxUniverseManager()
        universe.configure(transport="sim")

        created_dev = SimpleNamespace(
            id="par-1",
            pixel_count=1,
            config={"name": "Par 1", "start_address": 1, "channels": "r,g,b"},
            update_config=MagicMock(),
            deactivate=MagicMock(),
            remove_from_virtuals=MagicMock(),
        )
        devices_map: dict[str, SimpleNamespace] = {}

        async def _add_new_device(dev_type: str, cfg: dict) -> SimpleNamespace:
            self.assertEqual(dev_type, "dmx_usb")
            devices_map[created_dev.id] = created_dev
            return created_dev

        devices_store = SimpleNamespace(
            add_new_device=AsyncMock(side_effect=_add_new_device),
            get=lambda dev_id: devices_map.get(dev_id),
            destroy=MagicMock(side_effect=lambda dev_id: devices_map.pop(dev_id, None)),
        )
        ledfx = SimpleNamespace(
            config=SimpleNamespace(
                dmx=DmxConfig(),
                devices=[SimpleNamespace(id="par-1", config={})],
                safe_mode=False,
            ),
            config_store=SimpleNamespace(read_only=False, request_save=MagicMock()),
            devices=devices_store,
            virtuals=SimpleNamespace(add=MagicMock(), set_segments=MagicMock()),
        )
        ep = DmxEndpoint(ledfx)

        with patch("ledfx.api.dmx.get_dmx_universe", return_value=universe):
            # 1. Save color template
            r1 = await ep.post(
                _FakeRequest(
                    {
                        "action": "save_template",
                        "name": "RGB Par",
                        "kind": "color",
                        "channels": "r,g,b",
                        "pixel_count": 1,
                    }
                )  # type: ignore[arg-type]
            )
            b1 = json.loads(r1.text)
            self.assertEqual(b1["status"], "success")
            tpl_id = b1["data"]["template_id"]

            # 2. Save fixture -> auto-creates dmx_usb device
            r2 = await ep.post(
                _FakeRequest(
                    {
                        "action": "save_fixture",
                        "name": "Par 1",
                        "template_id": tpl_id,
                        "start_address": 5,
                    }
                )  # type: ignore[arg-type]
            )
            b2 = json.loads(r2.text)
            self.assertEqual(b2["status"], "success")
            fid = b2["data"]["fixture_id"]
            self.assertEqual(b2["data"]["device_id"], "par-1")

            # 3. Editing template syncs linked dmx_usb device
            r3 = await ep.post(
                _FakeRequest(
                    {
                        "action": "save_template",
                        "id": tpl_id,
                        "name": "RGBW Par",
                        "kind": "color",
                        "channels": ["r", "g", "b", "w"],
                        "pixel_count": 1,
                    }
                )  # type: ignore[arg-type]
            )
            self.assertEqual(json.loads(r3.text)["status"], "success")
            created_dev.update_config.assert_called()

            # 4. Template delete blocked while in use
            r4 = await ep.post(
                _FakeRequest({"action": "delete_template", "id": tpl_id})  # type: ignore[arg-type]
            )
            self.assertEqual(json.loads(r4.text)["status"], "failed")

            # 5. Trigger channel & blackout
            r5 = await ep.post(
                _FakeRequest({"action": "trigger", "address": 5, "value": 200})  # type: ignore[arg-type]
            )
            self.assertEqual(
                json.loads(r5.text)["data"]["universe"]["channels"].get("5"), 200
            )
            r6 = await ep.post(
                _FakeRequest({"action": "trigger", "blackout": True})  # type: ignore[arg-type]
            )
            self.assertEqual(
                json.loads(r6.text)["data"]["universe"]["channels"].get("5", 0), 0
            )

            # 6. Delete fixture zeroes channels & destroys linked device
            universe.set_channel(5, 180)
            r7 = await ep.post(
                _FakeRequest({"action": "delete_fixture", "id": fid})  # type: ignore[arg-type]
            )
            self.assertEqual(json.loads(r7.text)["status"], "success")
            self.assertEqual(universe.get_snapshot()["channels"].get(5, 0), 0)
            created_dev.deactivate.assert_called_once()
            devices_store.destroy.assert_called_once_with("par-1")

            # 7. Unknown action fails cleanly
            r8 = await ep.post(_FakeRequest({"action": "bogus"}))  # type: ignore[arg-type]
            self.assertEqual(json.loads(r8.text)["status"], "failed")

        # Overlap helper uses _fixture_span accurately
        overlaps = _compute_overlaps(
            {"t1": {"channels": ["r", "g", "b", "w"], "pixel_count": 1}},
            {
                "f1": {"name": "A", "template_id": "t1", "start_address": 1},
                "f2": {"name": "B", "template_id": "t1", "start_address": 4},
            },
        )
        self.assertEqual(len(overlaps), 1)
        self.assertEqual((overlaps[0]["start"], overlaps[0]["end"]), (4, 4))


if __name__ == "__main__":
    unittest.main()
