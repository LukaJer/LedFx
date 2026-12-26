"""Unit tests for Plan A2 Waves 2 & 3 (dt-scaling, dead keys, calmer defaults, effect_feel)."""

from __future__ import annotations

import math
import unittest
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np

from ledfx.api.genre_packs import default_genre_packs
from ledfx.effects.rain import RainAudioEffect
from ledfx.effects.tube_base import TubeEffectBase
from ledfx.effects.tube_beat_pulse import TubeBeatPulseEffect
from ledfx.effects.tube_fluorescent import TubeFluorescentEffect
from ledfx.effects.tube_gate import TubeGateEffect
from ledfx.effects.tube_helix import TubeHelixEffect
from ledfx.effects.tube_piston import TubePistonEffect
from ledfx.effects.tube_reese_swell import TubeReeseSwellEffect
from ledfx.effects.tube_ring_beat import TubeRingBeatEffect
from ledfx.effects.tube_solid_beat import TubeSolidBeatEffect
from ledfx.effects.tube_split_vu import TubeSplitVUEffect
from ledfx.effects.tube_strobe_helix import TubeStrobeHelixEffect
from ledfx.effects.tube_vortex import TubeVortexEffect
from ledfx.effects.tube_wave import TubeWaveEffect
from ledfx.live_state import LivePerformanceManager


class _FakeAudio:
    def __init__(self, low: float = 0.0, onset: bool = False) -> None:
        self._low = low
        self._onset = onset

    def lows_power(self, filtered: bool = False) -> np.ndarray:
        return np.array([self._low], dtype=np.float64)

    def low_mids_power(self, filtered: bool = False) -> np.ndarray:
        return np.array([0.0], dtype=np.float64)

    def high_mids_power(self, filtered: bool = False) -> np.ndarray:
        return np.array([0.0], dtype=np.float64)

    def mids_power(self, filtered: bool = False) -> np.ndarray:
        return np.array([0.0], dtype=np.float64)

    def high_power(self, filtered: bool = False) -> np.ndarray:
        return np.array([0.0], dtype=np.float64)

    def onset(self) -> bool:
        return self._onset

    def energy_state(self) -> str:
        return "normal"


class _FakeLedFx:
    def __init__(self) -> None:
        self.config = SimpleNamespace(
            active_genre_pack_id="techno",
            genre_packs=default_genre_packs(),
            layout_profiles={},
            palettes=[],
            live_settings=SimpleNamespace(model_dump=lambda: {}),
        )
        self.config_store = SimpleNamespace(
            read_only=True, request_save=lambda: None
        )
        self.events = SimpleNamespace(
            add_listener=lambda *a, **kw: (lambda: None),
            fire_event=lambda *a, **kw: None,
        )
        self.virtuals = {}
        self.effects = SimpleNamespace(classes=lambda: {})
        self.scenes = SimpleNamespace(is_active=lambda sid: False)
        self.audio = None
        self.loop = None


class TestPlanA2Waves2And3(unittest.TestCase):
    def test_hidden_keys_on_static_tube_effects(self) -> None:
        self.assertIn("speed", TubePistonEffect.HIDDEN_KEYS)
        self.assertIn("speed", TubeRingBeatEffect.HIDDEN_KEYS)
        self.assertIn("reactivity", TubeRingBeatEffect.HIDDEN_KEYS)
        self.assertIn("speed", TubeSolidBeatEffect.HIDDEN_KEYS)
        self.assertIn("reactivity", TubeSolidBeatEffect.HIDDEN_KEYS)
        self.assertIn("speed", TubeSplitVUEffect.HIDDEN_KEYS)
        self.assertIn("reactivity", TubeGateEffect.HIDDEN_KEYS)

    def test_calmer_effect_defaults(self) -> None:
        self.assertAlmostEqual(TubeEffectBase.Config().speed, 0.8)
        self.assertAlmostEqual(TubeHelixEffect.Config().speed, 0.55)
        self.assertAlmostEqual(TubeStrobeHelixEffect.Config().speed, 0.55)
        self.assertAlmostEqual(TubeWaveEffect.Config().speed, 0.35)
        self.assertAlmostEqual(TubeVortexEffect.Config().speed, 0.55)
        self.assertAlmostEqual(TubeBeatPulseEffect.Config().speed, 0.85)
        fl = TubeFluorescentEffect.Config()
        self.assertAlmostEqual(fl.wave_speed, 0.7)
        self.assertAlmostEqual(fl.flicker_rate, 9.0)
        self.assertAlmostEqual(fl.element_2_speed, 1.0)
        self.assertAlmostEqual(fl.min_gap, 0.22)
        rs = TubeReeseSwellEffect.Config()
        self.assertAlmostEqual(rs.twist_speed, 0.55)
        self.assertAlmostEqual(rs.release_speed, 1.6)

    def test_tube_base_audio_decay_invariant_across_hop_rates(self) -> None:
        results: list[float] = []
        for hz in (30, 60, 120):
            eff = TubeHelixEffect(ledfx=_FakeLedFx(), config={"decay": 0.85})
            t_now = 100.0
            with patch("ledfx.effects.tube_base.time.monotonic", lambda: t_now):
                eff.on_activate(36)
                eff._low = 1.0
                dt = 1.0 / hz
                for _ in range(hz // 2):  # 0.5 seconds of silence
                    t_now += dt
                    eff.audio_data_updated(_FakeAudio(low=0.0))
                results.append(eff._low)
        # All three hop rates should produce identical exponential decay over 0.5s
        self.assertAlmostEqual(results[0], results[1], places=4)
        self.assertAlmostEqual(results[1], results[2], places=4)
        self.assertAlmostEqual(results[1], 0.85**30.0, places=4)

    def test_rain_drop_frames_dt_invariant_across_hop_rates(self) -> None:
        results: list[float] = []
        for hz in (30, 60, 120):
            eff = RainAudioEffect(ledfx=_FakeLedFx(), config={"speed": 0.5})
            eff.pixels = np.zeros((36, 3), dtype=np.float64)
            eff.n_frames = 100
            t_now = 200.0
            with patch("ledfx.effects.rain.time.monotonic", lambda: t_now):
                eff.on_activate(36)
                eff.new_drop(5, [255, 255, 255])
                dt = 1.0 / hz
                for _ in range(hz // 2):  # 0.5 seconds
                    t_now += dt
                    eff.update_drop_frames()
                results.append(float(eff.drop_frames[5]))
        self.assertAlmostEqual(results[0], results[1], places=4)
        self.assertAlmostEqual(results[1], results[2], places=4)
        # At speed=0.5 over 0.5s (30 nominal 60Hz ticks): 1.0 + 15.0 = 16.0
        self.assertAlmostEqual(results[1], 16.0, places=4)

    def test_tube_beat_pulse_burst_respects_decay(self) -> None:
        low_dec = TubeBeatPulseEffect(
            ledfx=_FakeLedFx(), config={"decay": 0.4, "audio_punch": 1.0}
        )
        high_dec = TubeBeatPulseEffect(
            ledfx=_FakeLedFx(), config={"decay": 0.92, "audio_punch": 1.0}
        )
        for eff in (low_dec, high_dec):
            eff.pixels = np.zeros((36, 3), dtype=np.float64)
            eff.on_activate(36)
            eff._burst_pos = 0.0
            eff._burst_amp = 1.0
            eff._dt = lambda: 0.05  # type: ignore[method-assign]
            eff._render_grid = lambda g: None  # type: ignore[method-assign]
            eff.render()
        self.assertGreater(high_dec._burst_amp, low_dec._burst_amp * 1.25)
        self.assertAlmostEqual(low_dec._burst_amp, (0.4 ** 0.45) ** (0.05 * 24.0), places=5)
        self.assertAlmostEqual(high_dec._burst_amp, (0.92 ** 0.45) ** (0.05 * 24.0), places=5)

    def test_tube_fluorescent_decouples_e2_speed_and_decay(self) -> None:
        eff_short = TubeFluorescentEffect(
            ledfx=_FakeLedFx(),
            config={
                "element_2_speed": 2.0,
                "element_2_decay": 0.5,
                "element_2_motion": "travel_up",
                "element_2_trigger": "beat",
            },
        )
        eff_long = TubeFluorescentEffect(
            ledfx=_FakeLedFx(),
            config={
                "element_2_speed": 2.0,
                "element_2_decay": 0.92,
                "element_2_motion": "travel_up",
                "element_2_trigger": "beat",
            },
        )
        for eff in (eff_short, eff_long):
            eff.on_activate(36)
            eff._spawn_element_2(10.0, 1, 4, 9)
        # Travel duration depends ONLY on element_2_speed, not element_2_decay
        self.assertAlmostEqual(
            eff_short._e2_hits[0].travel_dur,
            eff_long._e2_hits[0].travel_dur,
            places=6,
        )
        # After 0.1s, long decay retains significantly higher brightness envelope
        eff_short._render_element_2(0.1, 1, 4, 9)
        eff_long._render_element_2(0.1, 1, 4, 9)
        self.assertGreater(eff_long._e2_hits[0].env, eff_short._e2_hits[0].env * 2.0)

    def test_live_state_applies_genre_pack_effect_feel(self) -> None:
        ledfx = _FakeLedFx()
        mgr = LivePerformanceManager(ledfx)
        mgr.pack_drive_energy = True
        mgr.energy_active = False

        base = {
            "decay_curve": 1.2,
            "attack_hold": 0.0,
            "base_decay": 0.8,
            "min_beat_gap": 0.18,
        }
        # Techno pack has decay_curve=1.8, attack_hold=0.02, min_beat_gap=0.14
        eff = mgr.compose_effect_config("v1", "tube_beat_flash", base)
        self.assertAlmostEqual(float(eff["decay_curve"]), 1.8)
        self.assertAlmostEqual(float(eff["attack_hold"]), 0.02)
        self.assertAlmostEqual(float(eff["min_beat_gap"]), 0.14)
        self.assertTrue(mgr.has_active_modifiers())
        self.assertIn("Pack Feel", mgr.modifier_summary())

        # Disabling pack_drive_energy disables effect_feel overrides
        mgr.pack_drive_energy = False
        eff_off = mgr.compose_effect_config("v1", "tube_beat_flash", base)
        self.assertAlmostEqual(float(eff_off["decay_curve"]), 1.2)
        self.assertAlmostEqual(float(eff_off["min_beat_gap"]), 0.18)

    def test_wave4_unified_decay_timebase_and_migrated_configs(self) -> None:
        import json
        import re
        from pathlib import Path

        from ledfx.effects.tube_base import DECAY_TIMEBASE, decay_factor
        from ledfx.effects.tube_interference import TubeInterferenceEffect
        from ledfx.effects.tube_kick_strobe import TubeKickStrobeEffect
        from ledfx.effects.tube_monolith_shadow import TubeMonolithShadowEffect
        from ledfx.effects.tube_tiktok import TubeTikTokEffect

        self.assertEqual(DECAY_TIMEBASE, 24.0)
        self.assertAlmostEqual(decay_factor(0.75, 0.1), 0.75 ** 2.4, places=9)

        # No tube effect should retain a non-24 config decay multiplier `(dt * K)`
        root = Path(__file__).resolve().parent.parent
        bad_pattern = re.compile(r"decay\)\s*\*\*\s*\(dt\s*\*\s*(\d+(?:\.\d+)?)\)")
        for path in sorted((root / "ledfx" / "effects").glob("tube_*.py")):
            src = path.read_text()
            for match in bad_pattern.finditer(src):
                k = float(match.group(1))
                self.assertEqual(
                    k,
                    24.0,
                    f"{path.name} still has non-24 decay timebase K={k}",
                )

        # Every migrated effect config in scenes.json & virtuals.json validates cleanly
        effect_cls_map = {
            "tube_monolith_shadow": TubeMonolithShadowEffect,
            "tube_interference": TubeInterferenceEffect,
            "tube_kick_strobe": TubeKickStrobeEffect,
            "tube_piston": TubePistonEffect,
            "tube_ring_beat": TubeRingBeatEffect,
            "tube_solid_beat": TubeSolidBeatEffect,
            "tube_tiktok": TubeTikTokEffect,
        }
        scenes = json.loads((root / "config" / "scenes.json").read_text())
        for sid, sc in scenes.items():
            for vid, v in (sc.get("virtuals") or {}).items():
                et = v.get("type")
                if et in effect_cls_map and isinstance(v.get("config"), dict):
                    cfg_model = effect_cls_map[et].Config.model_validate(v["config"])
                    self.assertIsNotNone(cfg_model, f"{sid}/{vid} failed validation")

        virtuals = json.loads((root / "config" / "virtuals.json").read_text())
        for v in virtuals:
            eff = v.get("effect") or {}
            et = eff.get("type")
            if et in effect_cls_map and isinstance(eff.get("config"), dict):
                cfg_model = effect_cls_map[et].Config.model_validate(eff["config"])
                self.assertIsNotNone(cfg_model, f"virtual {v.get('id')} failed validation")


if __name__ == "__main__":
    unittest.main()
