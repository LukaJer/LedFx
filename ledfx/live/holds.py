"""Persistent output overlays (blackout/whiteout) and Hold-to-FX pads."""

from __future__ import annotations

import math
import time
from collections.abc import Mapping

from ledfx.effects.overlays import SolidHoldOverlay, create_overlay
from ledfx.live._base import GLOBAL_ZONE, RIG_ZONE, _MixinBase, _norm_zone
from ledfx.utils import generate_id


class HoldsMixin(_MixinBase):
    """Master/zone blackout & whiteout overlays and Hold-to-FX pad lifecycle."""

    def _sync_output_overlays(self) -> None:
        all_vids = list(self._ledfx.virtuals.keys())
        for vid in all_vids:
            v = self._ledfx.virtuals.get(vid)
            if v is None:
                continue
            if self.master_blackout:
                v.set_overlay(
                    SolidHoldOverlay(
                        overlay_id="live:master_blackout",
                        color="#000000",
                        z_order=100,
                        ramp_ms=0.0,
                        fade_ms=0.0,
                    )
                )
            else:
                v.release_overlay("live:master_blackout", fade_ms=0.0)

            if self.master_whiteout:
                v.set_overlay(
                    SolidHoldOverlay(
                        overlay_id="live:master_whiteout",
                        color="#ffffff",
                        z_order=92,
                        ramp_ms=0.0,
                        fade_ms=60.0,
                    )
                )
            else:
                v.release_overlay("live:master_whiteout", fade_ms=60.0)

        # Zone-level output modes
        profiles = getattr(self._ledfx.config, "layout_profiles", None) or {}
        for lid, prof in profiles.items():
            mode = (
                self.zone_out_mode.get(lid)
                or self.zone_out_mode.get(generate_id(lid))
                or "normal"
            )
            vids = list((getattr(prof, "virtuals", None) or {}).keys())
            oid_black = f"live:zone_blackout:{lid}"
            oid_white = f"live:zone_whiteout:{lid}"
            for vid in vids:
                v = self._ledfx.virtuals.get(vid)
                if v is None:
                    continue
                if mode == "black":
                    v.set_overlay(
                        SolidHoldOverlay(
                            overlay_id=oid_black,
                            color="#000000",
                            z_order=98,
                            ramp_ms=0.0,
                            fade_ms=0.0,
                        )
                    )
                else:
                    v.release_overlay(oid_black, fade_ms=0.0)
                if mode == "white":
                    v.set_overlay(
                        SolidHoldOverlay(
                            overlay_id=oid_white,
                            color="#ffffff",
                            z_order=91,
                            ramp_ms=0.0,
                            fade_ms=60.0,
                        )
                    )
                else:
                    v.release_overlay(oid_white, fade_ms=60.0)

        # Synthetic Whole-Rig (__rig__) output mode
        rig_mode = self.zone_out_mode.get(RIG_ZONE) or "normal"
        rig_prof = self._get_rig_synthetic_profile()
        rig_vids: list[str] = (
            list(rig_prof.virtuals.keys())
            if rig_prof is not None
            else list(getattr(self, "_rig_virtual_ids", ()))
        )
        oid_rig_black = f"live:zone_blackout:{RIG_ZONE}"
        oid_rig_white = f"live:zone_whiteout:{RIG_ZONE}"
        for vid in rig_vids:
            v = self._ledfx.virtuals.get(vid)
            if v is None:
                continue
            if rig_mode == "black":
                v.set_overlay(
                    SolidHoldOverlay(
                        overlay_id=oid_rig_black,
                        color="#000000",
                        z_order=98,
                        ramp_ms=0.0,
                        fade_ms=0.0,
                    )
                )
            else:
                v.release_overlay(oid_rig_black, fade_ms=0.0)
            if rig_mode == "white":
                v.set_overlay(
                    SolidHoldOverlay(
                        overlay_id=oid_rig_white,
                        color="#ffffff",
                        z_order=91,
                        ramp_ms=0.0,
                        fade_ms=60.0,
                    )
                )
            else:
                v.release_overlay(oid_rig_white, fade_ms=60.0)

    async def set_hold(
        self,
        pad_id: str,
        active: bool,
        *,
        zone_id: str | None = None,
        latched: bool = False,
        params: Mapping[str, object] | None = None,
        toggle: bool = False,
    ) -> dict[str, object]:
        async with self._lock:
            z = _norm_zone(zone_id)
            key = f"{pad_id}:{z}"
            if toggle:
                active = key not in self.active_holds
            oid = f"hold:{pad_id}:{z}"
            p = dict(params) if isinstance(params, Mapping) else {}
            vids = self._resolve_scope_virtual_ids(
                None if z == GLOBAL_ZONE else z, include_inactive=True
            )

            if pad_id == "hit-scene":
                activated = await self._set_hit_scene_locked(
                    active, zone_id=None if z == GLOBAL_ZONE else z
                )
                if active:
                    if activated:
                        self.active_holds[key] = {
                            "pad_id": pad_id,
                            "zone_id": z,
                            "latched": bool(latched),
                            "started_at": time.time(),
                        }
                else:
                    self.active_holds.pop(key, None)
                self.broadcast()
                return self.snapshot()

            if active:
                layer_spec = self._build_hold_overlay_spec(pad_id, p)
                for vid in vids:
                    v = self._ledfx.virtuals.get(vid)
                    if v is None:
                        continue
                    v.set_overlay(
                        create_overlay(
                            layer_spec["type"],  # type: ignore[arg-type]
                            oid,
                            layer_spec["params"],  # type: ignore[arg-type]
                            z_order=layer_spec["z_order"],  # type: ignore[arg-type]
                            blend_mode=layer_spec["blend_mode"],  # type: ignore[arg-type]
                        )
                    )
                hold_info: dict[str, object] = {
                    "pad_id": pad_id,
                    "zone_id": z,
                    "latched": bool(latched),
                    "started_at": time.time(),
                }
                if pad_id == "buildup":
                    spec_params = layer_spec.get("params")
                    bars_val = (
                        float(spec_params.get("bars", 4.0))
                        if isinstance(spec_params, dict)
                        and isinstance(spec_params.get("bars"), (int, float))
                        else 4.0
                    )
                    bpm_val = (
                        float(spec_params.get("bpm", 128.0))
                        if isinstance(spec_params, dict)
                        and isinstance(spec_params.get("bpm"), (int, float))
                        else self._get_effective_bpm(default=128.0)
                    )
                    hold_info["bars"] = bars_val
                    hold_info["bpm"] = bpm_val
                    hold_info["drop_flash"] = bool(p.get("drop_flash", True))
                    hold_info["fire_queue"] = bool(p.get("fire_queue", False))
                self.active_holds[key] = hold_info
            else:
                prev_hold = self.active_holds.get(key)
                buildup_progress = 0.0
                if pad_id == "buildup":
                    for vid in vids:
                        v = self._ledfx.virtuals.get(vid)
                        if v is None:
                            continue
                        for ov in v.list_overlays():
                            if ov.get("overlay_id") == oid:
                                prog = ov.get("progress")
                                if isinstance(prog, (int, float)):
                                    buildup_progress = max(buildup_progress, float(prog))
                    if buildup_progress <= 0.0 and isinstance(prev_hold, dict):
                        started = prev_hold.get("started_at")
                        bars_v = prev_hold.get("bars", 4.0)
                        bpm_v = prev_hold.get("bpm", 128.0)
                        if (
                            isinstance(started, (int, float))
                            and isinstance(bars_v, (int, float))
                            and isinstance(bpm_v, (int, float))
                            and bpm_v > 20.0
                        ):
                            total_s = max(
                                0.25, (60.0 / float(bpm_v)) * (float(bars_v) * 4.0)
                            )
                            buildup_progress = min(
                                1.0, max(0.0, (time.time() - float(started)) / total_s)
                            )
                raw_fade = p.get("fade_ms")
                fade_ms: float | None = None
                if (
                    isinstance(raw_fade, (int, float))
                    and not isinstance(raw_fade, bool)
                    and math.isfinite(float(raw_fade))
                ):
                    fade_ms = max(0.0, float(raw_fade))
                # Release across all virtuals so newly disabled layouts don't retain stale overlays
                for v in self._ledfx.virtuals.values():
                    if v is not None:
                        v.release_overlay(oid, fade_ms=fade_ms)
                self.active_holds.pop(key, None)

                cancelled = bool(p.get("cancel", False))
                if (
                    pad_id == "buildup"
                    and not cancelled
                    and buildup_progress >= 0.25
                    and isinstance(prev_hold, dict)
                ):
                    scope_z = None if z == GLOBAL_ZONE else z
                    if bool(prev_hold.get("drop_flash", True)):
                        self._trigger_drop_flash_locked(zone_id=scope_z)
                    if (
                        bool(prev_hold.get("fire_queue", False))
                        and self.queued_scene is not None
                    ):
                        q = self.queued_scene
                        self.queued_scene = None
                        self._sync_audio_listener()
                        qz = (
                            None
                            if q.get("zone_id") in (None, "", GLOBAL_ZONE)
                            else q["zone_id"]
                        )
                        self._activate_scene_locked(
                            q["scene_id"], zone_id=qz, persist=True
                        )

            self.broadcast()
            return self.snapshot()

    def _build_hold_overlay_spec(
        self, pad_id: str, params: dict[str, object]
    ) -> dict[str, object]:
        if pad_id == "hold-blackout":
            return {
                "type": "solid_hold",
                "z_order": 99,
                "blend_mode": "alpha",
                "params": {
                    "color": "#000000",
                    "ramp_ms": params.get("ramp_ms", 0.0),
                    "fade_ms": params.get("fade_ms", 80.0),
                },
            }
        if pad_id == "hold-blinder":
            return {
                "type": "solid_hold",
                "z_order": 90,
                "blend_mode": "alpha",
                "params": {
                    "color": params.get("color", "#ffffff"),
                    "brightness": params.get("brightness", 1.0),
                    "ramp_ms": params.get("ramp_ms", 15.0),
                    "fade_ms": params.get("fade_ms", 200.0),
                },
            }
        if pad_id == "hold-dim":
            return {
                "type": "dim",
                "z_order": 85,
                "blend_mode": "multiply",
                "params": {
                    "scale": params.get("scale", 0.25),
                    "ramp_ms": params.get("ramp_ms", 40.0),
                    "fade_ms": params.get("fade_ms", 180.0),
                },
            }
        if pad_id == "hold-strobe":
            return {
                "type": "strobe",
                "z_order": 80,
                "blend_mode": str(params.get("blend_mode", "alpha")),
                "params": {
                    "color": params.get("color", "#ffffff"),
                    "brightness": params.get("brightness", 1.0),
                    "rate_hz": params.get("rate_hz", 12.0),
                    "duty_cycle": params.get("duty_cycle", 0.30),
                    "bpm_sync": bool(params.get("bpm_sync", False)),
                    "bpm_div": params.get("bpm_div", 4.0),
                    "ramp_ms": params.get("ramp_ms", 0.0),
                    "fade_ms": params.get("fade_ms", 50.0),
                },
            }
        if pad_id == "hold-carve-strobe":
            return {
                "type": "strobe",
                "z_order": 80,
                "blend_mode": "carve",
                "params": {
                    "color": "#000000",
                    "brightness": 1.0,
                    "rate_hz": params.get("rate_hz", 10.0),
                    "duty_cycle": params.get("duty_cycle", 0.35),
                    "bpm_sync": bool(params.get("bpm_sync", True)),
                    "bpm_div": params.get("bpm_div", 4.0),
                    "ramp_ms": params.get("ramp_ms", 0.0),
                    "fade_ms": params.get("fade_ms", 40.0),
                },
            }
        if pad_id == "hold-sparkles":
            return {
                "type": "sparkle",
                "z_order": 35,
                "blend_mode": str(params.get("blend_mode", "alpha")),
                "params": {
                    "color": params.get("color", "#ffffff"),
                    "brightness": params.get("brightness", 1.0),
                    "density": params.get("density", 0.35),
                    "decay_ms": params.get("decay_ms", 220.0),
                    "source": params.get("source", "highs"),
                    "granularity": params.get("granularity", "pixel"),
                    "ramp_ms": params.get("ramp_ms", 60.0),
                    "fade_ms": params.get("fade_ms", 240.0),
                },
            }
        if pad_id == "hold-tint":
            return {
                "type": "solid_hold",
                "z_order": 20,
                "blend_mode": str(params.get("blend_mode", "alpha")),
                "params": {
                    "color": params.get("color", "#ff6600"),
                    "brightness": params.get("brightness", 1.0),
                    "opacity": params.get("opacity", 0.45),
                    "ramp_ms": params.get("ramp_ms", 120.0),
                    "fade_ms": params.get("fade_ms", 240.0),
                },
            }
        if pad_id == "buildup":
            raw_bpm = params.get("bpm")
            eff_bpm = (
                float(raw_bpm)
                if isinstance(raw_bpm, (int, float))
                and 30.0 <= float(raw_bpm) <= 240.0
                else self._get_effective_bpm(default=128.0)
            )
            return {
                "type": "build_riser",
                "z_order": 55,
                "blend_mode": str(params.get("blend_mode", "alpha")),
                "params": {
                    "color": params.get("color", "#ffffff"),
                    "brightness": params.get("brightness", 1.0),
                    "bars": params.get("bars", 4.0),
                    "bpm": eff_bpm,
                    "pulses": bool(params.get("pulses", True)),
                    "ramp_ms": params.get("ramp_ms", 20.0),
                    "fade_ms": params.get("fade_ms", 180.0),
                },
            }
        return {
            "type": "solid_hold",
            "z_order": 88,
            "blend_mode": "alpha",
            "params": {
                "color": params.get("color", "#ffffff"),
                "brightness": params.get("brightness", 1.0),
                "ramp_ms": params.get("ramp_ms", 10.0),
                "fade_ms": params.get("fade_ms", 120.0),
            },
        }
