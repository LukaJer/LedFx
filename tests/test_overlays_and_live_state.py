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
)
from ledfx.configuration.plugin import PluginConfig
from ledfx.effects.oneshots.oneshot import Flash
from ledfx.effects.overlays import (
    BuildRiserOverlay,
    DimOverlay,
    SolidHoldOverlay,
    SparkleOverlay,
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
    palette_slots: dict[str, str] = Field(default_factory=dict)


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
        overlay.pixel_count = self.pixel_count
        init_fn = getattr(overlay, "init", None)
        if callable(init_fn):
            init_fn()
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

    def test_sparkle_and_build_riser_overlays_idempotency_and_geometry(self) -> None:
        base = np.full((72, 3), [80.0, 100.0, 120.0], dtype=np.float64)

        # SparkleOverlay: ring granularity on 72px (2 x 36px tubes), dark carve & idempotency
        sp = SparkleOverlay(
            overlay_id="hold:hold-sparkles:__all__",
            color="#ffffff",
            density=0.95,
            source="auto",
            granularity="ring",
            blend_mode="alpha",
            ramp_ms=0.0,
            fade_ms=200.0,
        )
        sp.pixel_count = 72
        sp.init()
        sp.update(0.05, None)
        seg_a = base.copy()
        seg_b = base.copy()
        sp.apply(seg_a[:36], 0, 36)
        sp.apply(seg_a[36:], 36, 72)
        sp.apply(seg_b, 0, 72)
        np.testing.assert_allclose(seg_a, seg_b)
        self.assertGreater(float(np.max(seg_a - base)), 0.0)
        # Ring granularity: every 4-pixel ring has identical sparkle weight
        for r in range(0, 72, 4):
            np.testing.assert_allclose(seg_a[r], seg_a[r + 3])

        # Dark-carve sparkles darken pixels without brightening
        sp_carve = create_overlay(
            "sparkle",
            "hold:carve-sp",
            {"color": "#000000", "density": 1.0, "source": "auto", "ramp_ms": 0.0},
            blend_mode="carve",
        )
        sp_carve.pixel_count = 36
        sp_carve.init()
        sp_carve.update(0.05, None)
        carved = base[:36].copy()
        sp_carve.apply(carved, 0, 36)
        self.assertLess(float(np.min(carved)), 80.0)
        self.assertLessEqual(float(np.max(carved)), 120.0)

        # BuildRiserOverlay: 2 x 36px tubes rise simultaneously from bottom to top
        riser = BuildRiserOverlay(
            overlay_id="hold:buildup:__all__",
            color="#ffffff",
            bars=1.0,
            bpm=120.0,  # 1 bar = 4 beats = 2.0s
            pulses=True,
            tube_stride=36,
            ramp_ms=0.0,
            fade_ms=100.0,
        )
        riser.pixel_count = 72
        riser.init()
        riser.update(1.0, None)  # 50% progress
        self.assertAlmostEqual(riser.progress, 0.5, places=2)
        self.assertFalse(riser.completed)
        out_split = base.copy()
        out_full = base.copy()
        riser.apply(out_split[:36], 0, 36)
        riser.apply(out_split[36:], 36, 72)
        riser.apply(out_full, 0, 72)
        np.testing.assert_allclose(out_split, out_full)
        # Both tubes have identical bottom-to-top fill
        np.testing.assert_allclose(out_full[:36], out_full[36:])
        # Bottom of tube is brighter than top at 50% progress
        self.assertGreater(float(out_full[0, 0]), float(out_full[35, 0]))
        riser.update(1.1, None)
        self.assertTrue(riser.completed)
        self.assertAlmostEqual(riser.progress, 1.0, places=2)

    def test_server_side_cyclers_and_buildup_hold(self) -> None:
        eff = _FakeEffect(_DummyEffectConfig())
        virt = _FakeVirtual("v1", eff)
        pal_a = ColorPalette(
            name="Warm A",
            kind="color",
            bg="#100500",
            low="#aa2200",
            low_mid="#dd5500",
            high_mid="#ff9900",
            high="#ffeeaa",
        )
        pal_b = ColorPalette(
            name="Cool B",
            kind="color",
            bg="#000814",
            low="#003388",
            low_mid="#0077cc",
            high_mid="#33bbff",
            high="#ccffff",
        )
        pal_param = ColorPalette(
            name="Steel",
            kind="parametric",
            default_hue=200,
            slots={
                "bg": ParametricSlot(mode="hue", dh=0, s=75, l=14),
                "low": ParametricSlot(mode="hue", dh=0, s=85, l=35),
                "low_mid": ParametricSlot(mode="hue", dh=0, s=90, l=50),
                "high_mid": ParametricSlot(mode="hue", dh=20, s=90, l=65),
                "high": ParametricSlot(mode="neutral", dh=0, s=0, l=95),
            },
        )
        events = Events(SimpleNamespace())
        oneshot_calls: list[str] = []
        activated_scenes: list[str] = []

        class _FakeVirtuals(dict):
            def oneshot(self, vid: str, _params: object) -> None:
                oneshot_calls.append(str(vid))

        class _FakeScenes:
            def __init__(self) -> None:
                self._map = {
                    "sc1": SimpleNamespace(virtuals={}, scene_tags="groove"),
                    "sc2": SimpleNamespace(virtuals={}, scene_tags="peak"),
                }

            def keys(self) -> list[str]:
                return list(self._map.keys())

            def get(self, sid: str) -> object | None:
                return self._map.get(sid)

            def _resolve_role_map(self, layout_id: str | None = None) -> None:
                return None

            def activate(
                self, sid: str, *, persist: bool = True, layout_id: str | None = None
            ) -> bool:
                activated_scenes.append(sid)
                return True

        fake_ledfx = SimpleNamespace(
            config=SimpleNamespace(
                live_settings=LiveSettingsConfig(),
                layout_profiles={},
                palettes=[pal_a, pal_b, pal_param],
                genre_packs={},
                active_genre_pack_id="",
            ),
            config_store=SimpleNamespace(request_save=lambda: None),
            virtuals=_FakeVirtuals({"v1": virt}),
            effects=SimpleNamespace(get_class=lambda _t: _FakeEffect),
            scenes=_FakeScenes(),
            events=events,
            audio=SimpleNamespace(active_bpm=lambda: 120.0),
            loop=None,
        )
        mgr = LivePerformanceManager(fake_ledfx)  # type: ignore[arg-type]

        async def _scenario() -> None:
            loop = asyncio.get_running_loop()
            fake_ledfx.loop = loop
            events._ledfx.loop = loop

            # 1. Build Up hold uses BuildRiserOverlay and fires drop flash + queued scene on release
            await mgr.handle_action("queue_scene", {"scene_id": "sc2"})
            await mgr.handle_action(
                "hold_start",
                {
                    "pad_id": "buildup",
                    "params": {"bars": 1, "bpm": 120, "drop_flash": True, "fire_queue": True},
                },
            )
            ov_list = virt.list_overlays()
            self.assertTrue(any(o.get("type") == "build_riser" for o in ov_list))
            # Advance overlay past 25% progress
            for o in virt._oneshots:
                o.update(1.0, fake_ledfx.audio)  # type: ignore[attr-defined]
            await mgr.handle_action("hold_end", {"pad_id": "buildup"})
            self.assertIn("v1", oneshot_calls)
            self.assertIn("sc2", activated_scenes)
            self.assertIsNone(mgr.queued_scene)

            # 2. Creative overlay pads (Sparkles, Carve Strobe, Tint)
            await mgr.handle_action("hold_start", {"pad_id": "hold-sparkles", "latched": True})
            await mgr.handle_action("hold_start", {"pad_id": "hold-carve-strobe", "latched": True})
            await mgr.handle_action("hold_start", {"pad_id": "hold-tint", "latched": True})
            types = {o.get("type") for o in virt.list_overlays()}
            self.assertTrue({"sparkle", "strobe", "solid_hold"}.issubset(types))

            # 3. Server-side Palette Cycler (color + smooth parametric hue drift)
            snap = await mgr.handle_action(
                "cycler_set",
                {"kind": "palette", "on": True, "mode": "bpm_pal", "div": 1, "pool": ["Warm A", "Cool B"]},
            )
            self.assertTrue(snap["paletteCyclers"]["__all__"]["on"])  # type: ignore[index]
            st = mgr.palette_cyclers["__all__"]
            self.assertTrue(mgr._step_palette_cycler_locked("__all__", st))
            first_pal = mgr.active_palette.get("__all__")
            self.assertIn(first_pal, ("Warm A", "Cool B"))
            self.assertTrue(mgr._step_palette_cycler_locked("__all__", st))
            self.assertNotEqual(mgr.active_palette.get("__all__"), first_pal)

            # Smooth parametric hue drift advances param_base_hue without touching base config
            await mgr.handle_action("set_palette", {"palette_name": "Steel", "base_hue": 200})
            await mgr.handle_action(
                "cycler_set",
                {"kind": "palette", "on": True, "mode": "param_smooth", "div": 1},
            )
            self.assertTrue(mgr._step_smooth_param_hue_locked("__all__", mgr.palette_cyclers["__all__"], 0.25))
            self.assertGreater(mgr.param_base_hue["__all__"], 200)
            self.assertEqual(virt.base_effect_config.as_dict()["flash_color"], "#ff4400")  # type: ignore[union-attr]

            # 4. Server-side Scene Cycler
            snap_sc = await mgr.handle_action(
                "cycler_set",
                {"kind": "scene", "on": True, "div": "16b", "pool": ["sc1", "sc2"]},
            )
            self.assertTrue(snap_sc["sceneCyclers"]["__all__"]["on"])  # type: ignore[index]
            self.assertTrue(mgr._step_scene_cycler_locked("__all__", mgr.scene_cyclers["__all__"]))
            self.assertGreaterEqual(len(activated_scenes), 2)

            mgr.stop()
            self.assertIsNone(mgr._cycler_task)

        asyncio.run(_scenario())

    def test_virtuals_and_scenes_expose_dict_views(self) -> None:
        from ledfx.scenes import Scenes
        from ledfx.virtuals import Virtuals

        for cls in (Virtuals, Scenes):
            for method in ("keys", "values", "items", "get"):
                self.assertTrue(
                    callable(getattr(cls, method, None)),
                    f"{cls.__name__} missing .{method}()",
                )

    def test_inverted_segment_overlays_and_input_validation(self) -> None:
        # Sparkle & BuildRiser must handle inverted first segments (stop=None)
        # and inverted middle segments (stop < start) without crashing or flipping weights.
        for ov in (
            SparkleOverlay(overlay_id="sp", color="#ffffff", source="auto", density=1.0),
            BuildRiserOverlay(overlay_id="br", color="#ffffff", bars=1.0, bpm=120.0, pulses=False),
        ):
            ov.pixel_count = 36
            ov.init()
            ov.update(0.6, None)
            ov._frame_weights = np.linspace(0.0, 1.0, 36, dtype=np.float64)

            # Inverted first segment [0..8] -> start=8, stop=None
            seg0 = np.zeros((9, 3), dtype=np.float64)
            ov.apply(seg0, 8, None)
            # Reversed: pixel 0 of seg0 gets weight[8] > pixel 8 which gets weight[0] == 0
            self.assertGreater(seg0[0, 0], seg0[8, 0])
            self.assertAlmostEqual(float(seg0[8, 0]), 0.0, places=5)

            # Inverted middle segment [9..17] -> start=17, stop=8
            seg1 = np.zeros((9, 3), dtype=np.float64)
            ov.apply(seg1, 17, 8)
            self.assertGreater(seg1[0, 0], seg1[8, 0])

        # Non-finite fade_ms must not hang release; malformed RGB raises ValueError (not TypeError)
        ov_hold = SolidHoldOverlay(overlay_id="h1", color="#ffffff", fade_ms=100.0)
        ov_hold.update(0.05, None)
        ov_hold.release(fade_ms=float("inf"))
        ov_hold.update(0.15, None)
        self.assertFalse(ov_hold.active)
        with self.assertRaises(ValueError):
            create_overlay("solid_hold", "bad", {"color": [None, 0, 0]})

    def test_live_state_global_palette_empty_pool_smooth_drift_and_keep_palette(self) -> None:
        from ledfx.effects.audio_dsp.bpm_beat import BpmBeatMixin

        # Public active_bpm() method exists on BpmBeatMixin and returns manual BPM
        self.assertTrue(callable(getattr(BpmBeatMixin, "active_bpm", None)))

        eff = _FakeEffect(_DummyEffectConfig())
        virt = _FakeVirtual("v1", eff)
        pal_a = ColorPalette(
            name="Warm A", kind="color", bg="#000000",
            low="#ff0000", low_mid="#ff6600", high_mid="#ffaa00", high="#ffffff",
        )
        pal_b = ColorPalette(
            name="Cool B", kind="color", bg="#000000",
            low="#0022ff", low_mid="#0088ff", high_mid="#00ddff", high="#ffffff",
        )
        pal_param = ColorPalette(
            name="Steel", kind="parametric", default_hue=200,
            slots={
                "bg": ParametricSlot(mode="hue", dh=0, s=75, l=14),
                "low": ParametricSlot(mode="hue", dh=0, s=85, l=35),
                "low_mid": ParametricSlot(mode="hue", dh=0, s=90, l=50),
                "high_mid": ParametricSlot(mode="hue", dh=20, s=90, l=65),
                "high": ParametricSlot(mode="neutral", dh=0, s=0, l=95),
            },
        )
        prof_z1 = SimpleNamespace(enabled=True, virtuals={"v1": {}}, scene_tag="z1", parent_layout_id="")
        prof_z2 = SimpleNamespace(enabled=False, virtuals={"v2": {}}, scene_tag="z2", parent_layout_id="")

        class _FakeScenes:
            def __init__(self) -> None:
                self._map = {
                    "s_z1": SimpleNamespace(virtuals={"v1": SimpleNamespace(action="activate", type="tube_beat_flash")}, scene_tags="z1"),
                    "s_z2": SimpleNamespace(virtuals={"v2": SimpleNamespace(action="activate", type="tube_beat_flash")}, scene_tags="z2"),
                }

            def keys(self) -> list[str]:
                return list(self._map.keys())

            def get(self, sid: str) -> object | None:
                return self._map.get(sid)

            def _resolve_role_map(self, layout_id: str | None = None) -> None:
                return None

            def activate(self, sid: str, *, persist: bool = True, layout_id: str | None = None) -> bool:
                return sid in self._map

        fake_ledfx = SimpleNamespace(
            config=SimpleNamespace(
                live_settings=LiveSettingsConfig(),
                layout_profiles={"z1": prof_z1, "z2": prof_z2},
                palettes=[pal_a, pal_b, pal_param],
                genre_packs={},
                active_genre_pack_id="",
            ),
            config_store=SimpleNamespace(request_save=lambda: None),
            virtuals={"v1": virt},
            effects=SimpleNamespace(get_class=lambda _t: _FakeEffect),
            scenes=_FakeScenes(),
            events=Events(SimpleNamespace()),
            audio=SimpleNamespace(active_bpm=lambda: 120.0),
            loop=None,
        )
        mgr = LivePerformanceManager(fake_ledfx)  # type: ignore[arg-type]

        async def _scenario() -> None:
            # 1. Global palette selection clears stale per-zone override
            await mgr.patch_state({"activePalette": {"z1": "Warm A"}})
            self.assertEqual(mgr.active_palette.get("z1"), "Warm A")
            await mgr.patch_state({"activePalette": {"__all__": "Cool B"}})
            self.assertNotIn("z1", mgr.active_palette)
            self.assertEqual(mgr._zone_value(mgr.active_palette, ["z1"]), "Cool B")

            # 2. Explicit empty pool [] pauses cycler instead of cycling everything
            await mgr.set_cycler({"kind": "palette", "on": True, "mode": "bpm_pal", "pool": []})
            self.assertFalse(mgr._step_palette_cycler_locked("__all__", mgr.palette_cyclers["__all__"]))
            await mgr.set_cycler({"kind": "scene", "on": True, "pool": []})
            self.assertEqual(mgr._scene_cycle_candidates("__all__", mgr.scene_cyclers["__all__"]), [])

            # 3. Unfiltered pool (None) filters out disabled-layout scenes
            await mgr.set_cycler({"kind": "scene", "on": True, "pool": None}, zone_id="z1")
            self.assertEqual(mgr._scene_cycle_candidates("z1", mgr.scene_cyclers["z1"]), ["s_z1"])

            # 4. param_smooth slow drift accumulates fractional degrees instead of flooring to 1°/tick
            await mgr.patch_state({"activePalette": {"__all__": ""}, "paramBaseHue": {"__all__": 200}})
            await mgr.set_cycler({"kind": "palette", "on": True, "mode": "param_smooth", "div": 16})
            st = mgr.palette_cyclers["__all__"]
            # At 120 BPM, div=16 -> 30/16 = 1.875 deg/beat = 3.75 deg/s -> 0.45 deg per 0.12s tick
            self.assertFalse(mgr._step_smooth_param_hue_locked("__all__", st, 0.12))
            self.assertEqual(mgr.active_palette.get("__all__"), "Steel")  # auto-selected
            self.assertFalse(mgr._step_smooth_param_hue_locked("__all__", st, 0.12))
            self.assertTrue(mgr._step_smooth_param_hue_locked("__all__", st, 0.12))  # 3*0.45=1.35 >= 1
            self.assertEqual(mgr.param_base_hue["__all__"], 201)

            # 5. Per-zone keepPalette=False overrides global keepPalette=True
            mgr.keep_palette = {"__all__": True, "z1": False}
            mgr.active_palette["z1"] = "Warm A"
            mgr._activate_scene_locked("s_z1", zone_id="z1", persist=False)
            self.assertNotIn("z1", mgr.active_palette)

            # 6. Non-finite patch values raise ValueError cleanly
            with self.assertRaises(ValueError):
                await mgr.patch_state({"hype": float("nan")})

            mgr.stop()

        asyncio.run(_scenario())

    def test_wave4_live_mixins_exports_action_dispatch_and_patch_precedence(self) -> None:
        from ledfx.live import (
            GLOBAL_ZONE as LIVE_GLOBAL_ZONE,
        )
        from ledfx.live import (
            ComposerMixin,
            CyclersMixin,
            HoldsMixin,
            TriggersMixin,
        )
        from ledfx.live_state import _PREF_FIELDS, GLOBAL_ZONE, _norm_zone

        self.assertEqual(GLOBAL_ZONE, LIVE_GLOBAL_ZONE)
        self.assertEqual(_norm_zone(""), GLOBAL_ZONE)
        self.assertIn("hype", _PREF_FIELDS)
        for mixin in (ComposerMixin, HoldsMixin, TriggersMixin, CyclersMixin):
            self.assertTrue(issubclass(LivePerformanceManager, mixin))

        eff = _FakeEffect(_DummyEffectConfig())
        virt = _FakeVirtual("v1", eff)
        pal_param = ColorPalette(
            name="Steel",
            kind="parametric",
            default_hue=200,
            slots={
                "bg": ParametricSlot(mode="hue", dh=0, s=75, l=14),
                "low": ParametricSlot(mode="hue", dh=0, s=85, l=35),
                "low_mid": ParametricSlot(mode="hue", dh=0, s=90, l=50),
                "high_mid": ParametricSlot(mode="hue", dh=20, s=90, l=65),
                "high": ParametricSlot(mode="neutral", dh=0, s=0, l=95),
            },
        )

        class _FakeScenes:
            def __init__(self) -> None:
                self._map = {
                    "s1": SimpleNamespace(
                        virtuals={
                            "v1": SimpleNamespace(
                                action="activate", type="tube_beat_flash"
                            )
                        },
                        scene_tags="",
                    )
                }

            def keys(self) -> list[str]:
                return list(self._map.keys())

            def get(self, sid: str) -> object | None:
                return self._map.get(sid)

            def _resolve_role_map(self, layout_id: str | None = None) -> None:
                return None

            def activate(
                self, sid: str, *, persist: bool = True, layout_id: str | None = None
            ) -> bool:
                return sid in self._map

        fake_ledfx = SimpleNamespace(
            loop=None,
            events=Events(SimpleNamespace()),
            config=SimpleNamespace(
                live_settings=LiveSettingsConfig(),
                layout_profiles={},
                palettes=[pal_param],
                genre_packs={},
                active_genre_pack_id="",
            ),
            config_store=SimpleNamespace(request_save=lambda: None),
            virtuals={"v1": virt},
            effects=SimpleNamespace(get_class=lambda _t: _FakeEffect),
            scenes=_FakeScenes(),
            audio=None,
        )
        mgr = LivePerformanceManager(fake_ledfx)  # type: ignore[arg-type]

        async def _scenario() -> None:
            # Patch precedence: energyActive=False overrides hype enabling energy_active
            snap = await mgr.patch_state({"hype": 80, "energyActive": False})
            self.assertEqual(snap["hype"], 80)
            self.assertFalse(snap["energyActive"])

            # Patch precedence: masterWhiteout runs after masterBlackout
            snap = await mgr.patch_state(
                {"masterBlackout": True, "masterWhiteout": True}
            )
            self.assertFalse(snap["masterBlackout"])
            self.assertTrue(snap["masterWhiteout"])

            # Action dispatch table coverage
            snap = await mgr.handle_action("set_out_mode", {"mode": "normal"})
            self.assertFalse(snap["masterBlackout"])
            self.assertFalse(snap["masterWhiteout"])

            snap = await mgr.handle_action(
                "set_palette", {"palette_name": "Steel", "base_hue": 370}
            )
            self.assertEqual(snap["activePalette"], {GLOBAL_ZONE: "Steel"})
            self.assertEqual(snap["paramBaseHue"], {GLOBAL_ZONE: 10})

            snap = await mgr.handle_action("clear_palette", {})
            self.assertEqual(snap["activePalette"], {})

            snap = await mgr.handle_action("queue_scene", {"scene_id": "s1"})
            self.assertEqual(snap["queuedScene"], {"scene_id": "s1", "zone_id": ""})
            snap = await mgr.handle_action("fire_queue", {})
            self.assertIsNone(snap["queuedScene"])
            self.assertEqual(snap["activeScenes"], {GLOBAL_ZONE: "s1"})

            await mgr.handle_action("queue_scene", {"scene_id": "s1"})
            snap = await mgr.handle_action("clear_queue", {})
            self.assertIsNone(snap["queuedScene"])

            snap = await mgr.handle_action("set_preview_raw_base", {"enabled": True})
            self.assertTrue(snap["previewRawBase"])
            await mgr.handle_action("set_preview_raw_base", {"enabled": False})

            snap = await mgr.handle_action("recompose", {})
            self.assertIsInstance(snap, dict)

            with self.assertRaisesRegex(
                ValueError, "Unknown live_state action: 'NoSuchAction'"
            ):
                await mgr.handle_action("NoSuchAction", {})

            mgr.stop()

        asyncio.run(_scenario())


if __name__ == "__main__":
    unittest.main()
