"""Atomic scene activation, momentary Break/Drop/Hit stacks, and audio reactor."""

from __future__ import annotations

import logging
import time

from typing_extensions import override

from ledfx.configuration.fields import VirtualIdStr
from ledfx.configuration.models import OneshotParams
from ledfx.effects import DummyEffect
from ledfx.events import Event
from ledfx.live._base import GLOBAL_ZONE, RIG_ZONE, _MixinBase, _norm_zone
from ledfx.roles import resolve_scene_for_layout

_LOGGER = logging.getLogger(__name__)


class TriggersMixin(_MixinBase):
    """Scene activation, momentary Break/Drop/Hit restores, and Auto Breakdown/Drop."""

    @override
    def _resolve_scene_target_vids(
        self,
        scene_id: str,
        zone_id: str | None,
        *,
        allow_inferred: bool = True,
    ) -> set[str]:
        sc = self._ledfx.scenes.get(scene_id)
        if sc is None:
            return set()
        resolve_fn = getattr(self._ledfx.scenes, "resolve_targets", None)
        if callable(resolve_fn):
            targets = resolve_fn(
                sc, layout_id=zone_id, allow_inferred=allow_inferred
            )
        else:
            profiles = getattr(self._ledfx.config, "layout_profiles", None)
            if zone_id == RIG_ZONE:
                rig_prof = self._get_rig_synthetic_profile()
                if rig_prof is not None:
                    profiles = {**(profiles or {}), RIG_ZONE: rig_prof}
            targets = resolve_scene_for_layout(
                sc,
                layout_id=zone_id,
                layout_profiles=profiles,
                virtuals=getattr(self._ledfx, "virtuals", None),
                config_virtuals=getattr(self._ledfx.config, "virtuals", None),
                devices=getattr(self._ledfx, "devices", None),
                active_layout_id=getattr(
                    self._ledfx.config, "active_layout_id", ""
                ),
                allow_inferred=allow_inferred,
            )
        active_set: set[str] = set()
        for target in targets:
            vc = target.entry
            action = vc.action or ("activate" if vc.type else "ignore")
            if action not in ("stop", "ignore"):
                active_set.add(target.target_vid)
        return active_set

    async def activate_scene_atomic(
        self,
        scene_id: str,
        *,
        zone_id: str | None = None,
        keep_palette: bool | None = None,
        persist: bool = True,
    ) -> dict[str, object]:
        async with self._lock:
            self._activate_scene_locked(
                scene_id,
                zone_id=zone_id,
                keep_palette=keep_palette,
                persist=persist,
            )
            self.broadcast()
            return self.snapshot()

    @override
    def _activate_scene_locked(
        self,
        scene_id: str,
        *,
        zone_id: str | None = None,
        keep_palette: bool | None = None,
        persist: bool = True,
        _from_sync: bool = False,
        _allow_auto_unlink: bool = True,
    ) -> bool:
        sc = self._ledfx.scenes.get(scene_id)
        if sc is None:
            return False
        if zone_id == GLOBAL_ZONE:
            zone_id = None

        # Manual scene activation on a follower automatically unlinks it so
        # the DJ is never stuck behind a sync lock mid-set.
        if zone_id and zone_id != RIG_ZONE and not _from_sync and _allow_auto_unlink:
            self._auto_unlink_on_manual_action_locked(zone_id)

        z_key = _norm_zone(zone_id)
        keep = (
            bool(keep_palette)
            if keep_palette is not None
            else bool(
                self.keep_palette[z_key]
                if z_key in self.keep_palette
                else self.keep_palette.get(GLOBAL_ZONE, False)
            )
        )

        # If NOT keeping palette, clear active palette/hue override BEFORE activating
        # so the very first rendered frame uses the scene's own colors!
        if not keep:
            self.active_palette.pop(z_key, None)
            self.palette_rot_offset.pop(z_key, None)
            self.hue_shift.pop(z_key, None)
            if z_key == GLOBAL_ZONE:
                self.active_palette.clear()
                self.palette_rot_offset.clear()
                self.hue_shift.clear()
            else:
                # If a global (__all__) palette/hue was set, push it down to other enabled zones
                # so clearing this zone doesn't fall back to __all__ and override Keep Palette OFF.
                profiles = getattr(self._ledfx.config, "layout_profiles", None) or {}
                other_enabled = [
                    lid
                    for lid, lp in profiles.items()
                    if lid != z_key and getattr(lp, "enabled", True)
                ]
                if GLOBAL_ZONE in self.active_palette:
                    g_pal = self.active_palette.pop(GLOBAL_ZONE)
                    g_rot = self.palette_rot_offset.pop(GLOBAL_ZONE, 0)
                    for olid in other_enabled:
                        if olid not in self.active_palette:
                            self.active_palette[olid] = g_pal
                            if g_rot:
                                self.palette_rot_offset[olid] = g_rot
                if GLOBAL_ZONE in self.hue_shift:
                    g_hue = self.hue_shift.pop(GLOBAL_ZONE)
                    for olid in other_enabled:
                        if olid not in self.hue_shift:
                            self.hue_shift[olid] = g_hue

        # Stop stale overlapping virtuals in this zone so they don't bleed underneath
        target_vids = self._resolve_scene_target_vids(scene_id, zone_id)
        if zone_id and not target_vids:
            # If the scene has no resolved targets at all for this zone, it is
            # incompatible with the zone — do not blank the zone or record active_scenes.
            resolve_fn = getattr(self._ledfx.scenes, "resolve_targets", None)
            all_targets = (
                resolve_fn(sc, layout_id=zone_id)
                if callable(resolve_fn)
                else list[object]()
            )
            if not all_targets:
                return False

        # Whole-Rig vs. Per-Zone DDP Arbitration (prevent competing frames to same WLED IP)
        if z_key == RIG_ZONE:
            self._arbitrate_for_rig_locked(keep_vids=target_vids)
        elif zone_id:
            self._arbitrate_for_member_zone_locked(zone_id)

        zone_vids = self._resolve_scope_virtual_ids(zone_id, include_inactive=False)
        apply_vc_fn = getattr(
            self._ledfx.scenes, "_apply_scene_virtual_config", None
        )
        for vid in zone_vids:
            if vid not in target_vids:
                try:
                    self._ledfx.virtuals.clear_effect(
                        VirtualIdStr(vid), store=persist
                    )
                    if callable(apply_vc_fn):
                        apply_vc_fn(VirtualIdStr(vid), None)
                except Exception as exc:  # noqa: BLE001
                    _LOGGER.debug(
                        "LiveState failed clearing overlapping virtual %s: %s",
                        vid,
                        exc,
                    )

        ok = self._ledfx.scenes.activate(
            scene_id,
            persist=persist,
            layout_id=zone_id,
        )
        if ok:
            if z_key == GLOBAL_ZONE:
                self.active_scenes.clear()
            self.active_scenes[z_key] = scene_id
            if persist:
                self._clear_hit_scene_for_zone_locked(z_key)
                # Manual scene activation supersedes active Break/Drop restore snapshots
                if self.break_active or "break" in self._momentary_restores:
                    self._momentary_restores.pop("break", None)
                    self.break_active = False
                    self.auto_break_engaged = False
                if self.drop_active or "drop" in self._momentary_restores:
                    self._momentary_restores.pop("drop", None)
                    self.drop_active = False
            if zone_id and not _from_sync:
                self._propagate_scene_link_activation_locked(
                    zone_id,
                    scene_id,
                    keep_palette=keep,
                    persist=persist,
                )
        return ok

    def _clear_hit_scene_for_zone_locked(self, z_key: str) -> None:
        """Drop stale Hit Scene restore snapshots when a manual scene/cue overrides the zone."""
        if not self.hit_scene_active:
            return
        if z_key == GLOBAL_ZONE:
            keys_to_clear = list(self.hit_scene_active.keys())
        else:
            keys_to_clear = [z_key]
            if GLOBAL_ZONE in self.hit_scene_active:
                keys_to_clear.append(GLOBAL_ZONE)
            member_zones = self._active_setup_tube_zone_ids()
            if z_key == RIG_ZONE:
                keys_to_clear.extend(
                    k for k in self.hit_scene_active if k in member_zones
                )
            elif z_key in member_zones and RIG_ZONE in self.hit_scene_active:
                keys_to_clear.append(RIG_ZONE)
        for k in keys_to_clear:
            self.hit_scene_active.pop(k, None)
            self._momentary_restores.pop(f"hit:{k}", None)
            self.active_holds.pop(f"hit-scene:{k}", None)

    def _snapshot_virtuals(self, vids: list[str]) -> dict[str, dict[str, object]]:
        snap: dict[str, dict[str, object]] = {}
        for vid in vids:
            v = self._ledfx.virtuals.get(vid)
            if v is None:
                continue
            eff = v.active_effect
            if eff is not None and not isinstance(eff, DummyEffect) and v.active:
                base = v.base_effect_config or eff.config
                snap[vid] = {
                    "active": True,
                    "type": eff.type,
                    "config": base.as_dict(),
                }
            else:
                snap[vid] = {"active": False, "type": None, "config": None}
        return snap

    def _restore_virtuals(self, snap: dict[str, dict[str, object]]) -> None:
        for vid, item in snap.items():
            if self._ledfx.virtuals.get(vid) is None:
                continue
            if item.get("active") and isinstance(item.get("type"), str):
                eff_type = str(item["type"])
                cfg_raw = item.get("config")
                cfg_dict: dict[str, object] = (
                    cfg_raw if isinstance(cfg_raw, dict) else {}
                )
                try:
                    cfg_model = (
                        self._ledfx.effects.get_class(eff_type)
                        .config_model()
                        .model_validate(cfg_dict)
                    )
                    self._ledfx.virtuals.set_effect(
                        VirtualIdStr(vid),
                        eff_type,
                        cfg_model,
                        store=False,
                    )
                except Exception:
                    _LOGGER.debug(
                        "Failed restoring virtual %s to %s",
                        vid,
                        eff_type,
                        exc_info=True,
                    )
            else:
                try:
                    self._ledfx.virtuals.clear_effect(VirtualIdStr(vid), store=False)
                except Exception as exc:  # noqa: BLE001
                    _LOGGER.debug(
                        "LiveState failed clearing restored virtual %s: %s",
                        vid,
                        exc,
                    )

    def _snapshot_momentary(
        self, vids: list[str], zone_keys: set[str] | None = None
    ) -> dict[str, object]:
        if zone_keys is not None:
            keys = set(zone_keys)
            return {
                "virtuals": self._snapshot_virtuals(vids),
                "scoped_zones": keys,
                "active_scenes": {
                    k: self.active_scenes[k] for k in keys if k in self.active_scenes
                },
                "active_palette": {
                    k: self.active_palette[k] for k in keys if k in self.active_palette
                },
                "palette_rot_offset": {
                    k: self.palette_rot_offset[k]
                    for k in keys
                    if k in self.palette_rot_offset
                },
                "hue_shift": {
                    k: self.hue_shift[k] for k in keys if k in self.hue_shift
                },
                "rig_mode_active": bool(getattr(self, "_rig_mode_active", False)),
            }
        return {
            "virtuals": self._snapshot_virtuals(vids),
            "scoped_zones": None,
            "active_scenes": dict(self.active_scenes),
            "active_palette": dict(self.active_palette),
            "palette_rot_offset": dict(self.palette_rot_offset),
            "hue_shift": dict(self.hue_shift),
            "rig_mode_active": bool(getattr(self, "_rig_mode_active", False)),
        }

    def _restore_momentary(self, bundle: dict[str, object]) -> None:
        virts = bundle.get("virtuals")
        scoped_zones = bundle.get("scoped_zones")
        if isinstance(scoped_zones, set):
            for field_name in (
                "active_scenes",
                "active_palette",
                "palette_rot_offset",
                "hue_shift",
            ):
                saved_map = bundle.get(field_name)
                if not isinstance(saved_map, dict):
                    continue
                target_map = getattr(self, field_name)
                for zk in scoped_zones:
                    if zk in saved_map:
                        target_map[zk] = saved_map[zk]
                    else:
                        target_map.pop(zk, None)
        else:
            if isinstance(bundle.get("active_scenes"), dict):
                self.active_scenes = dict(bundle["active_scenes"])  # type: ignore[arg-type]
            if isinstance(bundle.get("active_palette"), dict):
                self.active_palette = dict(bundle["active_palette"])  # type: ignore[arg-type]
            if isinstance(bundle.get("palette_rot_offset"), dict):
                self.palette_rot_offset = dict(bundle["palette_rot_offset"])  # type: ignore[arg-type]
            if isinstance(bundle.get("hue_shift"), dict):
                self.hue_shift = dict(bundle["hue_shift"])  # type: ignore[arg-type]
        if "rig_mode_active" in bundle:
            self._rig_mode_active = bool(bundle["rig_mode_active"])
        if isinstance(virts, dict):
            self._restore_virtuals(virts)  # type: ignore[arg-type]

    def _collect_trigger_jobs(
        self, zone_id: str | None, field: str
    ) -> list[tuple[str | None, str]]:
        if zone_id == GLOBAL_ZONE:
            zone_id = None
        ls = self._live_settings()
        triggers = ls.sceneTriggers or {}
        jobs: list[tuple[str | None, str]] = []

        def _scene_valid_for_zone(zid: str | None, sid: str) -> bool:
            if not sid or self._ledfx.scenes.get(sid) is None:
                return False
            if zid is None:
                return True
            z_vids = set(self._resolve_scope_virtual_ids(zid, include_inactive=True))
            if not z_vids:
                return False
            t_vids = self._resolve_scene_target_vids(sid, zid)
            return bool(t_vids & z_vids)

        if zone_id:
            entry = triggers.get(zone_id) or triggers.get(GLOBAL_ZONE)
            sid = getattr(entry, field, "") if entry is not None else ""
            if _scene_valid_for_zone(zone_id, sid):
                jobs.append((zone_id, sid))
            return jobs
        profiles = getattr(self._ledfx.config, "layout_profiles", None) or {}
        rig_active = bool(getattr(self, "_rig_mode_active", False))
        rig_member_zones = (
            self._active_setup_tube_zone_ids() if rig_active else set()
        )
        if rig_active:
            rig_entry = triggers.get(RIG_ZONE) or triggers.get(GLOBAL_ZONE)
            rig_sid = getattr(rig_entry, field, "") if rig_entry is not None else ""
            if _scene_valid_for_zone(RIG_ZONE, rig_sid):
                jobs.append((RIG_ZONE, rig_sid))
        for lid, prof in profiles.items():
            if not getattr(prof, "enabled", True):
                continue
            if lid in rig_member_zones:
                continue
            # Skip active sync followers: frame_mirror copies leader pixels and
            # scene_link followers receive the trigger via leader propagation.
            if lid in self.zone_sync:
                continue
            entry = triggers.get(lid) or triggers.get(GLOBAL_ZONE)
            sid = getattr(entry, field, "") if entry is not None else ""
            if _scene_valid_for_zone(lid, sid):
                jobs.append((lid, sid))
        if not jobs:
            entry = triggers.get(GLOBAL_ZONE)
            sid = getattr(entry, field, "") if entry is not None else ""
            if _scene_valid_for_zone(None, sid):
                jobs.append((None, sid))
        return jobs

    def _collect_job_zones_and_vids(
        self, jobs: list[tuple[str | None, str]]
    ) -> tuple[set[str] | None, list[str]]:
        vids: set[str] = set()
        zone_keys: set[str] = set()
        is_global = False
        for zid, _ in jobs:
            if zid is None:
                is_global = True
            else:
                zone_keys.add(zid)
                for fid in self._sync_followers_of(zid, mode="scene_link"):
                    zone_keys.add(fid)
                    vids.update(
                        self._resolve_scope_virtual_ids(fid, include_inactive=True)
                    )
            vids.update(self._resolve_scope_virtual_ids(zid, include_inactive=True))
        return (None if is_global else zone_keys), list(vids)

    def _collect_job_vids(self, jobs: list[tuple[str | None, str]]) -> list[str]:
        _, vids = self._collect_job_zones_and_vids(jobs)
        return vids

    async def set_break(
        self, active: bool, *, zone_id: str | None = None, auto: bool = False
    ) -> dict[str, object]:
        async with self._lock:
            self._set_break_locked(active, zone_id=zone_id, auto=auto)
            self.broadcast()
            return self.snapshot()

    def _set_break_locked(
        self, active: bool, *, zone_id: str | None = None, auto: bool = False
    ) -> None:
        if zone_id == GLOBAL_ZONE:
            zone_id = None
        if active:
            if self.break_active:
                return
            self.break_active = True
            self.break_zone = _norm_zone(zone_id)
            self.auto_break_engaged = bool(auto)
            jobs = self._collect_trigger_jobs(zone_id, "breakScene")
            if jobs:
                self.break_uses_scene = True
                snap_zones, snap_vids = self._collect_job_zones_and_vids(jobs)
                self._momentary_restores["break"] = self._snapshot_momentary(
                    snap_vids, zone_keys=snap_zones
                )
                for zid, sid in jobs:
                    self._activate_scene_locked(
                        sid,
                        zone_id=zid,
                        persist=False,
                        _allow_auto_unlink=False,
                    )
            else:
                self.break_uses_scene = False
                self.recompose(zone_id=zone_id)
                if zone_id:
                    for fid in self._sync_followers_of(zone_id, mode="scene_link"):
                        self.recompose(zone_id=fid)
        else:
            if not self.break_active:
                return
            was_scene = self.break_uses_scene
            prev_zone = None if self.break_zone == GLOBAL_ZONE else self.break_zone
            self.break_active = False
            self.break_uses_scene = False
            self.auto_break_engaged = False
            snap = self._momentary_restores.pop("break", None)
            if was_scene and snap:
                self._restore_momentary(snap)
            else:
                self.recompose(zone_id=prev_zone)
                if prev_zone:
                    for fid in self._sync_followers_of(prev_zone, mode="scene_link"):
                        self.recompose(zone_id=fid)

    async def set_drop(
        self, active: bool, *, zone_id: str | None = None
    ) -> dict[str, object]:
        async with self._lock:
            self._set_drop_locked(active, zone_id=zone_id)
            self.broadcast()
            return self.snapshot()

    def _set_drop_locked(self, active: bool, *, zone_id: str | None = None) -> None:
        if zone_id == GLOBAL_ZONE:
            zone_id = None
        if active:
            if self.drop_active:
                return
            inherited_snap = self._momentary_restores.pop("break", None)
            if self.break_active:
                self.break_active = False
                self.break_uses_scene = False
                self.auto_break_engaged = False

            # If a scene is queued for drop, fire it permanently instead of momentary boost
            if self.queued_scene is not None:
                q = self.queued_scene
                self.queued_scene = None
                self._sync_audio_listener()
                q_zone = (
                    None
                    if q.get("zone_id") in (None, "", GLOBAL_ZONE)
                    else q["zone_id"]
                )
                self._activate_scene_locked(q["scene_id"], zone_id=q_zone, persist=True)
                if self.auto_drop_flash:
                    self._trigger_drop_flash_locked(zone_id=q_zone or zone_id)
                return

            self.drop_active = True
            self.drop_zone = _norm_zone(zone_id)
            jobs = self._collect_trigger_jobs(zone_id, "dropScene")
            if jobs:
                self.drop_uses_scene = True
                snap_zones, snap_vids = self._collect_job_zones_and_vids(jobs)
                if inherited_snap is not None:
                    # Merge any newly targeted virtuals/zones not already in the inherited break snapshot
                    existing_virts = inherited_snap.get("virtuals")
                    if isinstance(existing_virts, dict):
                        missing = [vid for vid in snap_vids if vid not in existing_virts]
                        if missing:
                            existing_virts.update(self._snapshot_virtuals(missing))
                    existing_zones = inherited_snap.get("scoped_zones")
                    if isinstance(existing_zones, set):
                        if snap_zones is None:
                            inherited_snap["scoped_zones"] = None
                        else:
                            for zk in snap_zones - existing_zones:
                                existing_zones.add(zk)
                                for fn in (
                                    "active_scenes",
                                    "active_palette",
                                    "palette_rot_offset",
                                    "hue_shift",
                                ):
                                    cur_map = getattr(self, fn)
                                    saved_map = inherited_snap.get(fn)
                                    if isinstance(saved_map, dict) and zk in cur_map:
                                        saved_map[zk] = cur_map[zk]
                    self._momentary_restores["drop"] = inherited_snap
                else:
                    self._momentary_restores["drop"] = self._snapshot_momentary(
                        snap_vids, zone_keys=snap_zones
                    )
                for zid, sid in jobs:
                    self._activate_scene_locked(
                        sid,
                        zone_id=zid,
                        persist=False,
                        _allow_auto_unlink=False,
                    )
            else:
                self.drop_uses_scene = False
                if inherited_snap is not None:
                    # Restore pre-break scene first so Drop boost enhances it rather than the Break scene
                    self._restore_momentary(inherited_snap)
                self.recompose(zone_id=zone_id)
                if zone_id:
                    for fid in self._sync_followers_of(zone_id, mode="scene_link"):
                        self.recompose(zone_id=fid)
            if self.auto_drop_flash:
                self._trigger_drop_flash_locked(zone_id=zone_id)
        else:
            if not self.drop_active:
                return
            prev_zone = None if self.drop_zone == GLOBAL_ZONE else self.drop_zone
            self.drop_active = False
            self.drop_uses_scene = False
            snap = self._momentary_restores.pop("drop", None)
            if snap:
                self._restore_momentary(snap)
            else:
                self.recompose(zone_id=prev_zone)
                if prev_zone:
                    for fid in self._sync_followers_of(prev_zone, mode="scene_link"):
                        self.recompose(zone_id=fid)

    @override
    async def _set_hit_scene_locked(
        self, active: bool, *, zone_id: str | None = None
    ) -> bool:
        if zone_id == GLOBAL_ZONE:
            zone_id = None
        z_key = _norm_zone(zone_id)
        tag = f"hit:{z_key}"
        if active:
            if self.hit_scene_active.get(z_key):
                return True
            jobs = self._collect_trigger_jobs(zone_id, "hitScene")
            if not jobs:
                return False
            snap_zones, snap_vids = self._collect_job_zones_and_vids(jobs)
            self._momentary_restores[tag] = self._snapshot_momentary(
                snap_vids, zone_keys=snap_zones
            )
            self.hit_scene_active[z_key] = True
            for zid, sid in jobs:
                self._activate_scene_locked(
                    sid, zone_id=zid, persist=False, _allow_auto_unlink=False
                )
            return True
        if not self.hit_scene_active.get(z_key):
            return False
        self.hit_scene_active.pop(z_key, None)
        snap = self._momentary_restores.pop(tag, None)
        if snap:
            self._restore_momentary(snap)
        return True

    @override
    def _trigger_drop_flash_locked(
        self, *, zone_id: str | None = None, guard: bool = False
    ) -> None:
        if zone_id == GLOBAL_ZONE:
            zone_id = None
        if self.master_blackout:
            return
        if zone_id and self.zone_out_mode.get(zone_id) == "black":
            return
        all_scope_vids = self._resolve_scope_virtual_ids(
            zone_id, include_inactive=True
        )
        vids = [
            vid
            for vid in all_scope_vids
            if (v := self._ledfx.virtuals.get(vid)) is not None
            and (v.active or getattr(v, "is_mirror_follower", False))
        ]
        params = OneshotParams(
            color="#ffffff",
            ramp_ms=5.0,
            hold_ms=90.0 if guard else 160.0,
            fade_ms=220.0 if guard else 380.0,
            brightness=1.0,
        )
        for vid in vids:
            zones = self._virtual_zones(vid)
            if any(self.zone_out_mode.get(z) == "black" for z in zones):
                continue
            try:
                self._ledfx.virtuals.oneshot(VirtualIdStr(vid), params)
            except Exception as exc:  # noqa: BLE001
                _LOGGER.debug(
                    "LiveState drop flash oneshot failed for %s: %s",
                    vid,
                    exc,
                )

    @override
    def _on_graph_update(self, event: Event) -> None:
        graph_id = str(getattr(event, "graph_id", "") or "")
        if graph_id.startswith("melbank_") and graph_id != "melbank_0":
            return
        energy_state = str(getattr(event, "energy_state", "normal") or "normal")
        drop_now = bool(getattr(event, "drop_now", False))
        is_drop = drop_now or energy_state == "drop"
        is_breakdown = (not is_drop) and energy_state == "breakdown"
        now = time.monotonic()

        drop_edge = (
            is_drop
            and not self._last_drop_active
            and (now - self._last_drop_at > 1.5)
        )
        self._last_drop_active = is_drop

        will_break_enter = (
            self.auto_breakdown
            and is_breakdown
            and not self._last_breakdown_active
            and not self.break_active
            and (now - self._last_breakdown_at > 3.0)
        )
        will_break_exit = (
            self.auto_breakdown
            and not is_breakdown
            and self.auto_break_engaged
            and self.break_active
        )
        self._last_breakdown_active = is_breakdown

        if will_break_enter:
            self._last_breakdown_at = now
        if drop_edge:
            self._last_drop_at = now

        # Audio-peak Palette Cycler detection (runs in Python without browser dependency)
        audio_pal_zones: list[str] = []
        if self._has_audio_palette_cycler():
            melbank = getattr(event, "melbank", None)
            if melbank is not None and len(melbank) > 0:
                bins = min(10, len(melbank))
                bass = sum(float(melbank[i]) for i in range(bins)) / float(bins)
                is_peak = bass > 0.14 and bass > (self._pal_bass_avg * 1.42)
                self._pal_bass_avg = self._pal_bass_avg * 0.90 + bass * 0.10
                if is_peak:
                    for zk, st in list(self.palette_cyclers.items()):
                        if not st.get("on"):
                            continue
                        if not str(st.get("mode") or "").startswith("audio_"):
                            continue
                        raw_pk = st.get("last_peak_mono", 0.0)
                        last_pk = (
                            float(raw_pk)
                            if isinstance(raw_pk, (int, float, str))
                            else 0.0
                        )
                        if now - last_pk > 0.36:
                            st["last_peak_mono"] = now
                            audio_pal_zones.append(zk)

        if not (will_break_enter or will_break_exit or drop_edge or audio_pal_zones):
            return

        loop = getattr(self._ledfx, "loop", None)
        if loop is not None and not loop.is_closed():
            if will_break_enter or will_break_exit or drop_edge:
                loop.call_soon_threadsafe(
                    self._spawn_bg,
                    self._handle_audio_transition(
                        will_break_enter=will_break_enter,
                        will_break_exit=will_break_exit,
                        drop_edge=drop_edge,
                    ),
                )
            if audio_pal_zones:
                zones_copy = list(audio_pal_zones)
                loop.call_soon_threadsafe(
                    self._spawn_bg,
                    self._step_audio_palette_cyclers(zones_copy),
                )

    async def _handle_audio_transition(
        self,
        *,
        will_break_enter: bool,
        will_break_exit: bool,
        drop_edge: bool,
    ) -> None:
        async with self._lock:
            changed = False
            if will_break_enter:
                self._set_break_locked(True, auto=True)
                changed = True

            took_over_break = False
            if drop_edge:
                if self.queued_scene is not None and self.cue_on_drop:
                    # Drop scene takes over directly (clear break without restoring stale scene)
                    if self.auto_break_engaged and self.break_active:
                        self.break_active = False
                        self.break_uses_scene = False
                        self.auto_break_engaged = False
                        self._momentary_restores.pop("break", None)
                        took_over_break = True
                    q = self.queued_scene
                    self.queued_scene = None
                    self._sync_audio_listener()
                    q_zone = (
                        None
                        if q.get("zone_id") in (None, "", GLOBAL_ZONE)
                        else q["zone_id"]
                    )
                    self._activate_scene_locked(
                        q["scene_id"], zone_id=q_zone, persist=True
                    )
                    changed = True
                elif self.auto_drop:
                    jobs = self._collect_trigger_jobs(None, "dropScene")
                    if jobs:
                        if self.auto_break_engaged and self.break_active:
                            self.break_active = False
                            self.break_uses_scene = False
                            self.auto_break_engaged = False
                            self._momentary_restores.pop("break", None)
                            took_over_break = True
                        for zid, sid in jobs:
                            self._activate_scene_locked(
                                sid,
                                zone_id=zid,
                                persist=True,
                                _allow_auto_unlink=False,
                            )
                        changed = True
            if will_break_exit and not took_over_break:
                self._set_break_locked(False, auto=True)
                changed = True
            if drop_edge and self.auto_drop_flash:
                self._trigger_drop_flash_locked()

            if changed:
                self.broadcast()
