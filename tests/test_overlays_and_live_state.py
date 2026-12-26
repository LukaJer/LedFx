from __future__ import annotations

import asyncio
import json
import subprocess
import unittest
from types import SimpleNamespace

import numpy as np
from pydantic import Field

from ledfx.configuration.models import (
    ColorPalette,
    LiveSettingsConfig,
    ParametricSlot,
    VirtualConfig,
)
from ledfx.configuration.plugin import PluginConfig
from ledfx.effects.oneshots.oneshot import Flash
from ledfx.effects.overlays import (
    DimOverlay,
    SolidHoldOverlay,
    StrobeOverlay,
    create_overlay,
)
from ledfx.energy_scaling import (
    build_ambience_patch,
    build_beat_skip_patch,
    build_decay_patch,
    build_elements_patch,
    build_sens_patch,
    build_speed_patch,
    resolve_scaling_rule,
)
from ledfx.events import Event, Events
from ledfx.live_state import LivePerformanceManager
from ledfx.palettes_engine import (
    apply_hue_shift_to_config,
    build_color_patch,
    oklch_to_hex,
    resolve_parametric_palette,
)


class _DummyEffectConfig(PluginConfig):
    speed: float = Field(1.0, ge=0.05, le=10.0)
    decay: float = Field(0.8, ge=0.1, le=0.98)
    sensitivity: float = Field(1.0, ge=0.1, le=3.0)
    brightness: float = Field(0.9, ge=0.0, le=1.0)
    base_color: str = "#102030"
    flash_color: str = "#ff4400"
    flash_alt_color: str = "#00aaff"
    flash_2_color: str = "#ffffff"
    trigger_source: str = "beat"
    flash_2_trigger: str = "highs"
    palette_slots: dict[str, str] = {}


class _FakeEffect:
    type = "tube_beat_flash"
    name = "Tube Beat Flash"
    id = "eff-1"

    def __init__(self, cfg: _DummyEffectConfig) -> None:
        self.config = cfg
        self.update_calls = 0

    @classmethod
    def config_model(cls) -> type[_DummyEffectConfig]:
        return _DummyEffectConfig

    def update_config(self, patch: dict[str, object]) -> None:
        self.update_calls += 1
        self.config = self.config.with_values(**patch)


class _FakeVirtual:
    def __init__(self, vid: str, eff: _FakeEffect) -> None:
        import threading

        self.id = vid
        self.pixel_count = 36
        self.active = True
        self._active = True
        self.lock = threading.Lock()
        self._active_effect = eff
        self._base_effect_type: str | None = eff.type
        self._base_effect_config: PluginConfig | None = eff.config
        self._oneshots: list[object] = []

    @property
    def active_effect(self) -> _FakeEffect:
        return self._active_effect

    @property
    def base_effect_config(self) -> PluginConfig | None:
        return self._base_effect_config

    def apply_runtime_effect_config(self, effective_config: dict[str, object]) -> bool:
        with self.lock:
            self._active_effect.update_config(dict(effective_config))
            return True

    def set_overlay(self, overlay: object) -> bool:
        oid = getattr(overlay, "overlay_id", None)
        with self.lock:
            if oid is not None:
                for i, existing in enumerate(self._oneshots):
                    if getattr(existing, "overlay_id", None) == oid:
                        preserve = getattr(overlay, "preserve_weight_from", None)
                        if callable(preserve):
                            preserve(existing)
                        self._oneshots[i] = overlay
                        self._oneshots.sort(key=lambda o: getattr(o, "z_order", 50))
                        return True
            self._oneshots.append(overlay)
            self._oneshots.sort(key=lambda o: getattr(o, "z_order", 50))
        return True

    def release_overlay(self, overlay_id: str, fade_ms: float | None = None) -> bool:
        found = False
        with self.lock:
            kept = []
            for o in self._oneshots:
                if getattr(o, "overlay_id", None) == overlay_id:
                    found = True
                    o.release(fade_ms=fade_ms)  # type: ignore[attr-defined]
                    if getattr(o, "active", False):
                        kept.append(o)
                else:
                    kept.append(o)
            self._oneshots = kept
        return found

    def list_overlays(self) -> list[dict[str, object]]:
        out: list[dict[str, object]] = []
        with self.lock:
            for o in self._oneshots:
                if getattr(o, "overlay_id", None) is not None and hasattr(o, "to_dict"):
                    out.append(o.to_dict())  # type: ignore[attr-defined]
        return out


class TestOverlaysAndLiveState(unittest.TestCase):
    def test_overlay_idempotency_across_segments_and_sim_view(self) -> None:
        base = np.full((12, 3), [100.0, 150.0, 200.0], dtype=np.float64)
        for ov in (
            SolidHoldOverlay(overlay_id="s1", color="#ff8000", opacity=0.5),
            DimOverlay(overlay_id="d1", scale=0.25, ramp_ms=0.0),
            StrobeOverlay(overlay_id="st1", color="#ffffff", rate_hz=10.0, duty_cycle=0.5),
            StrobeOverlay(overlay_id="st2", blend_mode="carve", rate_hz=10.0, duty_cycle=0.5),
        ):
            ov.update(0.016, None)
            seg_a = base.copy()
            seg_b = base.copy()
            ov.apply(seg_a, 0, 12)
            ov.apply(seg_b, 0, 12)
            np.testing.assert_allclose(seg_a, seg_b)

    def test_overlay_layering_and_smooth_selective_release(self) -> None:
        dim = DimOverlay(overlay_id="hold:dim", scale=0.5, ramp_ms=0.0, fade_ms=200.0)
        blinder = SolidHoldOverlay(
            overlay_id="hold:blinder",
            color="#ffffff",
            z_order=90,
            ramp_ms=0.0,
            fade_ms=200.0,
        )
        strobe = StrobeOverlay(
            overlay_id="hold:strobe",
            color="#ff0000",
            z_order=80,
            rate_hz=10.0,
            duty_cycle=0.5,
        )
        transient = Flash((255, 255, 255), 0, 500, 100, 1.0)

        layers = sorted([blinder, dim, strobe, transient], key=lambda o: o.z_order)
        self.assertEqual([o.overlay_id for o in layers], [None, "hold:strobe", "hold:dim", "hold:blinder"])

        # Step once, then release ONLY blinder smoothly over 200 ms
        blinder.update(0.01, None)
        self.assertAlmostEqual(blinder.weight, 1.0)
        blinder.release(fade_ms=200.0)
        blinder.update(0.10, None)
        self.assertTrue(blinder.active)
        self.assertAlmostEqual(blinder.weight, 0.5, places=2)
        blinder.update(0.11, None)
        self.assertFalse(blinder.active)
        self.assertAlmostEqual(blinder.weight, 0.0)

        # Dim and Strobe remain completely active & persistent!
        dim.update(100.0, None)  # > 60s: never expires!
        self.assertTrue(dim.active)
        self.assertAlmostEqual(dim.weight, 1.0)
        strobe.update(100.0, None)
        self.assertTrue(strobe.active)

    def test_create_overlay_factory_validation(self) -> None:
        ov = create_overlay("strobe", "hold:strobe", {"rate_hz": 14, "blend_mode": "carve"}, blend_mode="carve")
        self.assertIsInstance(ov, StrobeOverlay)
        self.assertEqual(ov.blend_mode, "carve")
        with self.assertRaises(ValueError):
            create_overlay("nonexistent", "x", {})

    def test_non_destructive_live_state_and_preview_raw_base(self) -> None:
        eff = _FakeEffect(_DummyEffectConfig())
        virt = _FakeVirtual("v1", eff)
        save_calls = 0

        def _req_save() -> None:
            nonlocal save_calls
            save_calls += 1

        pal = ColorPalette(
            name="Steel",
            kind="parametric",
            default_hue=210,
            slots={
                "bg": ParametricSlot(mode="hue", dh=0, s=80, l=15),
                "low": ParametricSlot(mode="hue", dh=0, s=90, l=35),
                "low_mid": ParametricSlot(mode="hue", dh=0, s=95, l=50),
                "high_mid": ParametricSlot(mode="hue", dh=20, s=95, l=65),
                "high": ParametricSlot(mode="neutral", dh=0, s=0, l=96),
            },
        )
        events = Events(SimpleNamespace())
        seen_events: list[dict[str, object]] = []
        events.add_listener(lambda e: seen_events.append(e.live_state), Event.LIVE_STATE_UPDATE)

        fake_ledfx = SimpleNamespace(
            config=SimpleNamespace(
                live_settings=LiveSettingsConfig(),
                layout_profiles={},
                palettes=[pal],
                genre_packs={},
                active_genre_pack_id="",
            ),
            config_store=SimpleNamespace(request_save=_req_save),
            virtuals={"v1": virt},
            effects=SimpleNamespace(get_class=lambda _t: _FakeEffect),
            scenes=SimpleNamespace(get=lambda _sid: None),
            events=events,
            loop=None,
        )
        # Dict needs .get like Virtuals
        mgr = LivePerformanceManager(fake_ledfx)  # type: ignore[arg-type]

        # Fresh default boot: energy_active is False so stock LedFx is untouched!
        self.assertFalse(mgr.energy_active)
        self.assertEqual(
            mgr.compose_effect_config("v1", "tube_beat_flash", eff.config.as_dict())["speed"],
            1.0,
        )

        # Apply live Hype=95% + Parametric Palette + Hue Shift -> non-destructive!
        async def _scenario() -> None:
            loop = asyncio.get_running_loop()
            fake_ledfx.loop = loop
            events._ledfx.loop = loop
            await mgr.patch_state({"hype": 95})
            self.assertGreater(eff.config.speed, 1.5)
            # Base config MUST stay untouched!
            self.assertEqual(virt.base_effect_config.speed, 1.0)  # type: ignore[union-attr]

            # Applying active palette & hue shift is ephemeral (0 config_store saves!)
            saves_before_ephemeral = save_calls
            await mgr.handle_action("set_palette", {"palette_name": "Steel", "base_hue": 140})
            await mgr.patch_state({"hueShift": {"__all__": 45}})
            self.assertEqual(save_calls, saves_before_ephemeral)
            self.assertEqual(virt.base_effect_config.flash_color, "#ff4400")  # type: ignore[union-attr]
            self.assertNotEqual(eff.config.flash_color, "#ff4400")

            # Preview Raw Base temporarily bypasses all modifiers!
            snap_raw = await mgr.handle_action("set_preview_raw_base", {"enabled": True})
            self.assertTrue(snap_raw["previewRawBase"])
            self.assertEqual(eff.config.speed, 1.0)
            self.assertEqual(eff.config.flash_color, "#ff4400")

            # Resuming live modifiers restores exact composed config!
            await mgr.handle_action("set_preview_raw_base", {"enabled": False})
            self.assertGreater(eff.config.speed, 1.5)
            self.assertNotEqual(eff.config.flash_color, "#ff4400")

            # Concurrent hold + blackout + break stress test
            await asyncio.gather(
                mgr.handle_action("hold_start", {"pad_id": "hold-dim", "params": {"scale": 0.2}}),
                mgr.handle_action("hold_start", {"pad_id": "hold-strobe", "params": {"rate_hz": 12}}),
                mgr.handle_action("break_set", {"active": True}),
            )
            self.assertTrue(mgr.break_active)
            self.assertEqual(len(virt.list_overlays()), 2)

            await asyncio.gather(
                mgr.handle_action("hold_end", {"pad_id": "hold-dim", "params": {"fade_ms": 0}}),
                mgr.handle_action("hold_end", {"pad_id": "hold-strobe", "params": {"fade_ms": 0}}),
                mgr.handle_action("break_set", {"active": False}),
            )
            self.assertFalse(mgr.break_active)
            self.assertEqual(len(virt.list_overlays()), 0)
            await asyncio.sleep(0)

        asyncio.run(_scenario())
        self.assertGreaterEqual(len(seen_events), 5)

    def test_js_python_scaling_and_oklch_parity(self) -> None:
        # Compare Python energy_scaling.py directly against ledfx_control/energy-scaling.js!
        schema = {
            "speed": {"minimum": 0.05, "maximum": 10.0, "default": 1.5, "type": "number"},
            "decay": {"minimum": 0.1, "maximum": 0.98, "default": 0.8, "type": "number"},
            "strobe_decay": {"minimum": 1.0, "maximum": 10.0, "default": 1.5, "type": "number"},
            "high_sensitivity": {"minimum": 0.05, "maximum": 3.0, "default": 1.0, "type": "number"},
            "min_beat_gap": {"minimum": 0.02, "maximum": 1.0, "default": 0.12, "type": "number"},
            "multiplier": {"minimum": 0.1, "maximum": 10.0, "default": 2.0, "type": "number"},
            "trail_decay": {"minimum": 0.0, "maximum": 0.98, "default": 0.7, "type": "number"},
            "flash_count": {"minimum": 1, "maximum": 6, "default": 2, "type": "integer"},
            "beat_skip": {"minimum": 1, "maximum": 4, "default": 1, "type": "integer"},
            "base_brightness": {"minimum": 0.0, "maximum": 1.0, "default": 0.2, "type": "number"},
            "flash_brightness": {"minimum": 0.0, "maximum": 1.0, "default": 1.0, "type": "number"},
        }
        base_cfg = {
            "speed": 0.8,
            "decay": 0.82,
            "strobe_decay": 2.5,
            "high_sensitivity": 0.6,
            "min_beat_gap": 0.12,
            "multiplier": 2.0,
            "trail_decay": 0.7,
            "flash_count": 2,
            "beat_skip": 1,
            "base_brightness": 0.2,
            "flash_brightness": 1.0,
        }
        node_script = f"""
        const s = require('./ledfx_control/energy-scaling.js');
        const schema = {json.dumps(schema)};
        const base = {json.dumps(base_cfg)};
        const out = {{
          strobe_dec_hi: s.buildDecayPatch('strobe', 0.9, base, schema),
          tk_dec_hi: s.buildDecayPatch('tube_kick_strobe', 0.9, base, schema),
          sm_sens_hi: s.buildSensPatch('scan_multi', 1.0, base, schema),
          sm_dec_hi: s.buildDecayPatch('scan_multi', 0.85, base, schema),
          mono_sens_hi: s.buildSensPatch('tube_monolith_shadow', 0.9, base, schema),
          rain_sens_hi: s.buildSensPatch('rain', 0.9, base, schema),
          bf_spd_hi: s.buildSpeedPatch('tube_beat_flash', 1.0, base, schema),
          bf_elem_hi: s.buildElementsPatch('tube_beat_flash', 0.85, base, schema),
          bf_skip_lo: s.buildBeatSkipPatch('tube_beat_flash', 0.12, base, false, schema),
          bf_amb_lo: s.buildAmbiencePatch('tube_beat_flash', 0.15, base, {{}}, false, schema),
        }};
        console.log(JSON.stringify(out));
        """
        raw = subprocess.check_output(["node", "-e", node_script], text=True)
        js_out = json.loads(raw)

        py_out = {
            "strobe_dec_hi": build_decay_patch("strobe", 0.9, base_cfg, schema),
            "tk_dec_hi": build_decay_patch("tube_kick_strobe", 0.9, base_cfg, schema),
            "sm_sens_hi": build_sens_patch("scan_multi", 1.0, base_cfg, schema),
            "sm_dec_hi": build_decay_patch("scan_multi", 0.85, base_cfg, schema),
            "mono_sens_hi": build_sens_patch("tube_monolith_shadow", 0.9, base_cfg, schema),
            "rain_sens_hi": build_sens_patch("rain", 0.9, base_cfg, schema),
            "bf_spd_hi": build_speed_patch("tube_beat_flash", 1.0, base_cfg, schema),
            "bf_elem_hi": build_elements_patch("tube_beat_flash", 0.85, base_cfg, schema),
            "bf_skip_lo": build_beat_skip_patch("tube_beat_flash", 0.12, base_cfg, schema),
            "bf_amb_lo": build_ambience_patch("tube_beat_flash", 0.15, base_cfg, schema),
        }
        self.assertEqual(py_out, js_out)

        # Verify OKLCH + build_color_patch + locked palette_slots + hue shift
        hex_val = oklch_to_hex(56, 94, 25)
        self.assertRegex(hex_val, r"^#[0-9a-f]{6}$")
        resolved = resolve_parametric_palette(
            {
                "name": "Steel",
                "kind": "parametric",
                "default_hue": 215,
                "slots": {
                    "bg": {"mode": "hue", "dh": 0, "s": 65, "l": 14},
                    "low": {"mode": "hue", "dh": 0, "s": 72, "l": 34},
                    "low_mid": {"mode": "hue", "dh": 0, "s": 80, "l": 48},
                    "high_mid": {"mode": "hue", "dh": 4, "s": 78, "l": 68},
                    "high": {"mode": "hue", "dh": 6, "s": 48, "l": 88},
                },
            },
            180,
        )
        patch = build_color_patch(
            "tube_beat_flash",
            {
                "trigger_source": "beat",
                "flash_2_trigger": "highs",
                "base_color": "#000000",
                "flash_color": "#ffffff",
                "flash_alt_color": "#ffffff",
                "flash_2_color": "#ffffff",
                "palette_slots": {"flash_2_color": "fixed"},
            },
            {},
            resolved,
            apply_bg=True,
        )
        self.assertIn("base_color", patch)
        self.assertIn("flash_color", patch)
        self.assertNotIn("flash_2_color", patch)  # locked slot preserved!

        hue_patch = apply_hue_shift_to_config(
            {"flash_color": "#ff0000", "flash_2_color": "#00ff00", "palette_slots": {"flash_2_color": "fixed"}},
            120,
        )
        self.assertEqual(hue_patch.get("flash_color"), "#00ff00")
        self.assertNotIn("flash_2_color", hue_patch)
        self.assertEqual(resolve_scaling_rule("strobe", "strobe_decay").inv, False)  # type: ignore[union-attr]


if __name__ == "__main__":
    unittest.main()
