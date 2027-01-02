"""Named Rig Setups, Whole-Rig spatial virtuals, DDP arbitration, and Multi-Zone Cues (Plan A4.4)."""

from __future__ import annotations

import logging
from collections.abc import Mapping
from typing import Literal

from typing_extensions import override

from ledfx.configuration.fields import VirtualIdStr
from ledfx.configuration.models import (
    LayoutProfile,
    LayoutVirtualMapping,
    RigSetup,
    Segment,
    SetupZone,
    VirtualConfig,
)
from ledfx.errors import LedFxError
from ledfx.live._base import RIG_ZONE, _MixinBase
from ledfx.roles import (
    effective_semantic_roles,
    is_dmx_layout,
    ordered_profile_devices,
)
from ledfx.utils import generate_id
from ledfx.virtuals import MAX_ID_LENGTH

_LOGGER = logging.getLogger(__name__)

_RIG_VIRTUAL_SPECS: tuple[tuple[str, str, Literal["copy", "span"], int], ...] = (
    # (suffix, label, mapping, grouping)
    ("all", "All", "span", 1),
    ("copy", "Copy", "copy", 1),
    ("depth", "Depth", "span", 1),
    ("rings", "Rings", "span", 4),
)


def _segments_from_list(raw_segments: list[list[object]]) -> list[Segment]:
    out: list[Segment] = []
    for seg in raw_segments:
        if len(seg) >= 4 and isinstance(seg[0], str):
            start = int(seg[1]) if isinstance(seg[1], (int, float)) else 0
            end = int(seg[2]) if isinstance(seg[2], (int, float)) else 0
            inv = bool(seg[3])
            out.append(Segment(seg[0], start, end, inv))
    return out


class SetupsMixin(_MixinBase):
    """Named Rig Setups, Whole-Rig spatial virtuals, DDP arbitration, and atomic Multi-Zone Cues."""

    def _active_setup(self) -> tuple[str, RigSetup | None]:
        sid = str(getattr(self._ledfx.config, "active_setup_id", "") or "").strip()
        if not sid:
            return "", None
        setups = getattr(self._ledfx.config, "setups", None) or {}
        return sid, setups.get(sid)

    def _setup_tube_zones(
        self, setup: RigSetup, *, include_dmx: bool | None = None
    ) -> list[SetupZone]:
        profiles = getattr(self._ledfx.config, "layout_profiles", None) or {}
        devices = getattr(self._ledfx, "devices", None)
        allow_dmx = (
            setup.whole_rig.include_dmx if include_dmx is None else include_dmx
        )
        zones: list[SetupZone] = []
        for z in sorted(setup.zones, key=lambda item: (item.order, item.layout_id)):
            prof = profiles.get(z.layout_id)
            if prof is None:
                continue
            if not allow_dmx and is_dmx_layout(z.layout_id, prof, devices):
                continue
            zones.append(z)
        return zones

    def _zone_ordered_segments(self, layout_id: str) -> list[list[object]]:
        profiles = getattr(self._ledfx.config, "layout_profiles", None) or {}
        prof = profiles.get(layout_id)
        if prof is None:
            return []

        sem = effective_semantic_roles(layout_id, profiles)
        primary_vid = sem.get("all") or sem.get("copy") or sem.get("matrix")
        if primary_vid:
            vm = prof.virtuals.get(primary_vid)
            if vm is not None and vm.segments:
                return [list(seg) for seg in vm.segments if seg]
            live_v = self._ledfx.virtuals.get(primary_vid)
            if live_v is not None and getattr(live_v, "segments", None):
                return [list(seg) for seg in live_v.segments if seg]

        # Fallback: construct full-device segments from ordered devices
        raw_segs: list[list[object]] = []
        for dev_id in ordered_profile_devices(prof):
            dev = self._ledfx.devices.get(dev_id)
            px_count = int(getattr(dev, "pixel_count", 0) or 0) if dev is not None else 0
            if px_count <= 0:
                px_count = 36
            raw_segs.append([dev_id, 0, px_count - 1, False])
        return raw_segs

    def _collect_whole_rig_segments(
        self, setup: RigSetup
    ) -> tuple[list[list[object]], list[SetupZone]]:
        tube_zones = self._setup_tube_zones(setup)
        stitched: list[list[object]] = []
        seen_devices: set[str] = set()
        used_zones: list[SetupZone] = []
        for z in tube_zones:
            z_segs = self._zone_ordered_segments(z.layout_id)
            added_any = False
            for seg in z_segs:
                if not seg or not isinstance(seg[0], str):
                    continue
                dev_id = seg[0]
                if dev_id.startswith("gap-"):
                    continue
                if dev_id in seen_devices:
                    continue
                seen_devices.add(dev_id)
                stitched.append(list(seg))
                added_any = True
            if added_any:
                used_zones.append(z)
        return stitched, used_zones

    def _rig_virtual_id(self, setup_id: str, suffix: str) -> str:
        raw = generate_id(f"rig-{setup_id}-{suffix}")
        if len(raw) <= MAX_ID_LENGTH:
            return raw
        tail = f"-{generate_id(suffix)}"
        prefix = generate_id(f"rig-{setup_id}")[: MAX_ID_LENGTH - len(tail)]
        return f"{prefix}{tail}"

    def _provision_whole_rig_virtuals(
        self, setup_id: str, setup: RigSetup
    ) -> list[str]:
        """Provision or update the 4 managed ``rig-<setup_id>-*`` virtuals."""
        if not setup.whole_rig.enabled:
            self._cleanup_rig_virtuals_for_setup(setup_id)
            self._rig_virtual_ids = []
            return []

        stitched_raw, used_zones = self._collect_whole_rig_segments(setup)
        if not stitched_raw:
            self._cleanup_rig_virtuals_for_setup(setup_id)
            self._rig_virtual_ids = []
            return []

        seg_objs = _segments_from_list(stitched_raw)
        zone_rows = max(1, len(used_zones))
        provisioned: list[str] = []

        for suffix, label, mapping, grouping in _RIG_VIRTUAL_SPECS:
            vid_str = self._rig_virtual_id(setup_id, suffix)
            rows = zone_rows if suffix == "depth" else 1
            cfg = VirtualConfig(
                name=f"Rig {setup.name} {label}",
                mapping=mapping,
                rows=rows,
                grouping=grouping,
                rotate=0,
            )
            existing = self._ledfx.virtuals.get(vid_str)
            try:
                if existing is not None:
                    self._ledfx.virtuals.set_config(VirtualIdStr(vid_str), cfg)
                    self._ledfx.virtuals.set_segments(VirtualIdStr(vid_str), seg_objs)
                else:
                    created = self._ledfx.virtuals.add(
                        cfg,
                        explicit_id=vid_str,
                        auto_generated=True,
                    )
                    vid_str = created.id
                    self._ledfx.virtuals.set_segments(VirtualIdStr(vid_str), seg_objs)
                provisioned.append(vid_str)
            except (LedFxError, ValueError, RuntimeError) as exc:
                _LOGGER.warning(
                    "Setup %s failed provisioning whole-rig virtual %s: %s",
                    setup_id,
                    vid_str,
                    exc,
                )

        self._rig_virtual_ids = provisioned
        self._invalidate_rig_profile_cache()
        return provisioned

    def _invalidate_rig_profile_cache(self) -> None:
        self._rig_profile_cache_key = None
        self._rig_profile_cache = None

    @override
    def _cleanup_rig_virtuals_for_setup(self, setup_id: str) -> list[str]:
        """Clear and remove any managed ``rig-<setup_id>-*`` virtuals."""
        removed: list[str] = []
        if not setup_id:
            return removed
        for suffix, _, _, _ in _RIG_VIRTUAL_SPECS:
            vid_str = self._rig_virtual_id(setup_id, suffix)
            if self._ledfx.virtuals.get(vid_str) is None:
                continue
            try:
                self._ledfx.virtuals.remove(VirtualIdStr(vid_str))
                removed.append(vid_str)
            except (LedFxError, ValueError, RuntimeError) as exc:
                _LOGGER.debug(
                    "Failed removing rig virtual %s for setup %s: %s",
                    vid_str,
                    setup_id,
                    exc,
                )
        if self._rig_virtual_ids:
            self._rig_virtual_ids = [
                v for v in self._rig_virtual_ids if v not in removed
            ]
        self._invalidate_rig_profile_cache()
        return removed

    def _sync_rig_virtual_ids_from_existing(self) -> list[str]:
        """Discover already-provisioned ``rig-<active_setup_id>-*`` virtuals (e.g. after restart)."""
        sid, setup = self._active_setup()
        if not sid or setup is None or not setup.whole_rig.enabled:
            self._rig_virtual_ids = []
            return []
        found: list[str] = []
        for suffix, _, _, _ in _RIG_VIRTUAL_SPECS:
            vid = self._rig_virtual_id(sid, suffix)
            if self._ledfx.virtuals.get(vid) is not None:
                found.append(vid)
        self._rig_virtual_ids = found
        return found

    def restore_active_setup(self) -> None:
        """Restore active RigSetup runtime state (rig-* IDs, zone_sync, DDP arbitration) on startup."""
        sid, setup = self._active_setup()
        if not sid or setup is None:
            return

        if setup.whole_rig.enabled:
            found = self._sync_rig_virtual_ids_from_existing()
            if not found:
                self._provision_whole_rig_virtuals(sid, setup)

        rig_active = any(
            (v := self._ledfx.virtuals.get(vid)) is not None and v.active
            for vid in self._rig_virtual_ids
        )

        # Re-apply configured zone_sync links from the active setup
        self._teardown_all_mirrors()
        self.zone_sync.clear()
        self._suspended_mirrors.clear()
        for z in setup.zones:
            if z.sync_mode == "independent":
                continue
            try:
                self._set_zone_sync_locked(
                    z.layout_id,
                    mode=z.sync_mode,
                    leader=z.sync_leader,
                    transform=z.mirror_transform,
                    invert_flip=z.invert_flip,
                    invert_mirror_sides=z.invert_mirror_sides,
                    phase_offset=z.phase_offset,
                )
            except ValueError as exc:
                _LOGGER.warning(
                    "Startup setup '%s' skipped invalid sync link on '%s': %s",
                    sid,
                    z.layout_id,
                    exc,
                )

        if rig_active:
            # Ensure member zones do not compete with active rig-* virtuals
            self._arbitrate_for_rig_locked()
        else:
            self._rig_mode_active = False

        _LOGGER.info(
            "Restored active Rig Setup '%s' (rig_virtuals=%d, rig_active=%s, sync_links=%d)",
            sid,
            len(self._rig_virtual_ids),
            self._rig_mode_active,
            len(self.zone_sync),
        )

    @override
    def _get_rig_synthetic_profile(self) -> LayoutProfile | None:
        """Build an in-memory LayoutProfile for synthetic zone ``__rig__`` (cached)."""
        sid, setup = self._active_setup()
        if not sid or setup is None or not setup.whole_rig.enabled:
            self._invalidate_rig_profile_cache()
            return None

        rig_vids = self._rig_virtual_ids or self._sync_rig_virtual_ids_from_existing()
        if not rig_vids:
            self._invalidate_rig_profile_cache()
            return None

        profiles = getattr(self._ledfx.config, "layout_profiles", None) or {}
        cache_key: tuple[object, ...] = (
            sid,
            id(setup),
            setup.name,
            setup.whole_rig.include_dmx,
            tuple(rig_vids),
            tuple((z.layout_id, z.order) for z in setup.zones),
            tuple(
                (vid, id(self._ledfx.virtuals.get(vid)))
                for vid in rig_vids
            ),
            tuple(
                (z.layout_id, id(profiles.get(z.layout_id)))
                for z in setup.zones
            ),
        )
        if (
            self._rig_profile_cache is not None
            and self._rig_profile_cache_key == cache_key
        ):
            return self._rig_profile_cache

        virtual_map: dict[str, LayoutVirtualMapping] = {}
        sem_roles: dict[str, str] = {}

        suffix_to_role = {
            "all": "all",
            "copy": "copy",
            "depth": "matrix",
            "rings": "rings",
        }
        for suffix, role_name in suffix_to_role.items():
            vid = self._rig_virtual_id(sid, suffix)
            v = self._ledfx.virtuals.get(vid)
            if v is not None:
                virtual_map[vid] = LayoutVirtualMapping(
                    rows=int(getattr(v.config, "rows", 1) or 1),
                    grouping=int(getattr(v.config, "grouping", 1) or 1),
                    segments=[list(seg) for seg in (getattr(v, "segments", None) or [])],
                )
                sem_roles[role_name] = vid

        # Map top / mid / bottom to ordered member tube zones' primary "all" virtuals
        # so 3-tier portable scenes become Front / Main / Back depth choreography!
        tube_zones = self._setup_tube_zones(setup)
        zone_all_vids: list[str] = []
        for z in tube_zones:
            z_sem = effective_semantic_roles(z.layout_id, profiles)
            z_all = z_sem.get("all") or z_sem.get("copy")
            if z_all and self._ledfx.virtuals.get(z_all) is not None:
                zone_all_vids.append(z_all)
                v = self._ledfx.virtuals.get(z_all)
                if v is not None and z_all not in virtual_map:
                    virtual_map[z_all] = LayoutVirtualMapping(
                        rows=int(getattr(v.config, "rows", 1) or 1),
                        grouping=int(getattr(v.config, "grouping", 1) or 1),
                        segments=[
                            list(seg) for seg in (getattr(v, "segments", None) or [])
                        ],
                    )

        if len(zone_all_vids) == 2:
            sem_roles["top"] = zone_all_vids[0]
            sem_roles["bottom"] = zone_all_vids[1]
        elif len(zone_all_vids) >= 3:
            sem_roles["top"] = zone_all_vids[0]
            sem_roles["mid"] = zone_all_vids[1]
            sem_roles["bottom"] = zone_all_vids[-1]

        profile = LayoutProfile(
            name=f"{setup.name} (All Rig)",
            enabled=True,
            virtuals=virtual_map,
            semantic_roles=sem_roles,
        )
        self._rig_profile_cache_key = cache_key
        self._rig_profile_cache = profile
        return profile

    @override
    def _serialize_whole_rig(self) -> dict[str, object]:
        sid, setup = self._active_setup()
        if not sid or setup is None or not setup.whole_rig.enabled:
            return {
                "enabled": False,
                "active": False,
                "setupId": sid,
                "virtualIds": [],
                "semanticRoles": {},
            }
        rig_prof = self._get_rig_synthetic_profile()
        return {
            "enabled": True,
            "active": self._rig_mode_active,
            "setupId": sid,
            "virtualIds": list(self._rig_virtual_ids),
            "semanticRoles": dict(rig_prof.semantic_roles) if rig_prof else {},
        }

    # ---- DDP Conflict Arbitration ------------------------------------------

    @override
    def _active_setup_tube_zone_ids(self) -> set[str]:
        _, setup = self._active_setup()
        if setup is None:
            return set()
        return {z.layout_id for z in self._setup_tube_zones(setup)}

    @override
    def _arbitrate_for_rig_locked(
        self, keep_vids: set[str] | None = None
    ) -> None:
        """Hand physical WLED devices exclusively to ``__rig__`` (zero DDP fighting)."""
        keep = keep_vids or set()
        member_zone_ids = self._active_setup_tube_zone_ids()
        profiles = getattr(self._ledfx.config, "layout_profiles", None) or {}

        # 1. Suspend inter-zone frame_mirror links involving member tube zones
        for fid, cfg in list(self.zone_sync.items()):
            if cfg.get("mode") != "frame_mirror":
                continue
            leader = str(cfg.get("leader") or "")
            if fid in member_zone_ids or leader in member_zone_ids:
                self._suspended_mirrors[fid] = dict(cfg)
                self._detach_frame_mirror_locked(fid, flush_black=False)

        # 2. Clear active effects on all member tube zone virtuals (except keep_vids)
        for lid in member_zone_ids:
            prof = profiles.get(lid)
            if prof is None:
                continue
            for vid in prof.virtuals:
                if vid in keep:
                    continue
                if self._ledfx.virtuals.get(vid) is not None:
                    try:
                        self._ledfx.virtuals.clear_effect(
                            VirtualIdStr(vid), store=False
                        )
                    except (LedFxError, ValueError, RuntimeError) as exc:
                        _LOGGER.debug(
                            "Whole-rig arbitration failed clearing %s: %s",
                            vid,
                            exc,
                        )
            self.active_scenes.pop(lid, None)

        self._rig_mode_active = True

    @override
    def _arbitrate_for_member_zone_locked(self, zone_id: str) -> None:
        """Hand physical WLED devices back from ``__rig__`` to individual member zones."""
        member_zone_ids = self._active_setup_tube_zone_ids()
        if zone_id not in member_zone_ids:
            return
        rig_vids = self._rig_virtual_ids or self._sync_rig_virtual_ids_from_existing()
        if not rig_vids and not self._rig_mode_active:
            return

        # 1. Clear active effects on all rig-<id>-* virtuals
        for vid in rig_vids:
            if self._ledfx.virtuals.get(vid) is not None:
                try:
                    self._ledfx.virtuals.clear_effect(
                        VirtualIdStr(vid), store=False
                    )
                except (LedFxError, ValueError, RuntimeError) as exc:
                    _LOGGER.debug(
                        "Member-zone arbitration failed clearing rig virtual %s: %s",
                        vid,
                        exc,
                    )
        self.active_scenes.pop(RIG_ZONE, None)
        self._rig_mode_active = False

        # 2. Restore any suspended frame_mirror links that are still configured
        if self._suspended_mirrors:
            to_restore = dict(self._suspended_mirrors)
            self._suspended_mirrors.clear()
            for fid, saved_cfg in to_restore.items():
                current = self.zone_sync.get(fid)
                if (
                    current is not None
                    and current.get("mode") == "frame_mirror"
                    and current.get("leader")
                ):
                    self._attach_frame_mirror_locked(
                        str(current["leader"]),
                        fid,
                        str(current.get("transform") or saved_cfg.get("transform") or "copy"),
                    )

    # ---- Setup Validation & Activation -------------------------------------

    @override
    def validate_rig_setup(self, setup: RigSetup) -> list[str]:
        """Validate a RigSetup; return a list of human-readable error strings."""
        errors: list[str] = []
        profiles = getattr(self._ledfx.config, "layout_profiles", None) or {}
        if not setup.zones:
            errors.append("Setup must include at least one layout zone")
            return errors

        seen_layouts: set[str] = set()
        device_owner: dict[str, str] = {}
        zone_by_lid: dict[str, SetupZone] = {}

        for z in setup.zones:
            lid = z.layout_id
            if lid in seen_layouts:
                errors.append(f"Duplicate layout '{lid}' in setup")
                continue
            seen_layouts.add(lid)
            zone_by_lid[lid] = z
            prof = profiles.get(lid)
            if prof is None:
                errors.append(f"Unknown layout '{lid}' in setup")
                continue
            for dev_id in ordered_profile_devices(prof):
                prev_owner = device_owner.get(dev_id)
                if prev_owner is not None and prev_owner != lid:
                    errors.append(
                        f"Physical device '{dev_id}' is shared by both "
                        f"'{prev_owner}' and '{lid}'"
                    )
                else:
                    device_owner[dev_id] = lid

        # Validate sync_leader links (must be member, non-self, acyclic depth-1)
        leaders_used: set[str] = set()
        followers_set: set[str] = set()
        for z in setup.zones:
            if z.sync_mode == "independent":
                continue
            if not z.sync_leader:
                errors.append(
                    f"Zone '{z.layout_id}' has sync_mode='{z.sync_mode}' "
                    f"but no sync_leader"
                )
                continue
            if z.sync_leader == z.layout_id:
                errors.append(f"Zone '{z.layout_id}' cannot sync to itself")
                continue
            if z.sync_leader not in zone_by_lid:
                errors.append(
                    f"Zone '{z.layout_id}' sync_leader '{z.sync_leader}' "
                    f"is not part of this setup"
                )
                continue
            leaders_used.add(z.sync_leader)
            followers_set.add(z.layout_id)

        chained = leaders_used & followers_set
        if chained:
            errors.append(
                f"Sync topology must be max depth 1; chained layouts: {sorted(chained)}"
            )

        return errors

    @override
    async def activate_setup(self, setup_id: str) -> dict[str, object]:
        async with self._lock:
            self._activate_setup_locked(setup_id)
            self.broadcast()
            return self.snapshot()

    def _deactivate_non_member_layouts_locked(
        self, member_ids: set[str]
    ) -> None:
        profiles = getattr(self._ledfx.config, "layout_profiles", None) or {}
        enabled_vids: set[str] = set()
        for lid, prof in profiles.items():
            if lid in member_ids:
                prof.enabled = True
                enabled_vids.update(prof.virtuals.keys())
            else:
                prof.enabled = False

        for lid, prof in profiles.items():
            if lid in member_ids:
                continue
            for vid in prof.virtuals:
                if vid in enabled_vids:
                    continue
                if self._ledfx.virtuals.get(vid) is not None:
                    try:
                        self._ledfx.virtuals.clear_effect(
                            VirtualIdStr(vid), store=False
                        )
                    except (LedFxError, ValueError, RuntimeError) as exc:
                        _LOGGER.debug(
                            "Setup switch failed clearing disabled virtual %s: %s",
                            vid,
                            exc,
                        )

    def _activate_setup_locked(self, setup_id: str) -> None:
        setups = getattr(self._ledfx.config, "setups", None) or {}
        norm_id = setup_id if setup_id in setups else generate_id(setup_id)
        setup = setups.get(norm_id)
        if setup is None:
            raise ValueError(f"Unknown setup_id: {setup_id!r}")

        errs = self.validate_rig_setup(setup)
        if errs:
            raise ValueError("; ".join(errs))

        # Pre-validate frame_mirror pairing before mutating any live state
        for z in setup.zones:
            if z.sync_mode == "frame_mirror" and not self._pair_layout_virtuals(
                z.sync_leader, z.layout_id
            ):
                raise ValueError(
                    f"Cannot frame-mirror '{z.layout_id}' from "
                    f"'{z.sync_leader}': no matching virtuals to pair"
                )

        prev_setup_id = str(
            getattr(self._ledfx.config, "active_setup_id", "") or ""
        ).strip()
        prev_active_layout_id = str(
            getattr(self._ledfx.config, "active_layout_id", "") or ""
        )
        profiles = getattr(self._ledfx.config, "layout_profiles", None) or {}
        prev_enabled = {
            lid: bool(getattr(prof, "enabled", True))
            for lid, prof in profiles.items()
        }
        prev_zone_sync = {fid: dict(cfg) for fid, cfg in self.zone_sync.items()}

        prev_scene_links = [
            fid
            for fid, cfg in self.zone_sync.items()
            if cfg.get("mode") == "scene_link"
        ]

        # Clear any active rig-* effects before resetting _rig_mode_active
        for vid in list(self._rig_virtual_ids):
            if self._ledfx.virtuals.get(vid) is not None:
                try:
                    self._ledfx.virtuals.clear_effect(
                        VirtualIdStr(vid), store=False
                    )
                except (LedFxError, ValueError, RuntimeError) as exc:
                    _LOGGER.debug(
                        "Setup activate failed clearing rig virtual %s: %s",
                        vid,
                        exc,
                    )

        # Tear down existing sync/mirrors & suspended mirrors
        self._teardown_all_mirrors()
        self.zone_sync.clear()
        self._suspended_mirrors.clear()
        self._rig_mode_active = False
        self.active_scenes.pop(RIG_ZONE, None)

        member_ids = {z.layout_id for z in setup.zones}
        try:
            self._deactivate_non_member_layouts_locked(member_ids)

            # Apply configured sync links (leaders are independent, followers attach)
            for z in setup.zones:
                if z.sync_mode == "independent":
                    continue
                self._set_zone_sync_locked(
                    z.layout_id,
                    mode=z.sync_mode,
                    leader=z.sync_leader,
                    transform=z.mirror_transform,
                    invert_flip=z.invert_flip,
                    invert_mirror_sides=z.invert_mirror_sides,
                    phase_offset=z.phase_offset,
                )

            if prev_setup_id and prev_setup_id != norm_id:
                self._cleanup_rig_virtuals_for_setup(prev_setup_id)

            # Provision or clean up whole-rig virtuals
            self._ledfx.config.active_setup_id = norm_id
            if setup.zones:
                self._ledfx.config.active_layout_id = setup.zones[0].layout_id
            self._provision_whole_rig_virtuals(norm_id, setup)
        except Exception:
            # Roll back partially applied sync/layout state
            self._teardown_all_mirrors()
            self.zone_sync.clear()
            for lid, was_enabled in prev_enabled.items():
                prof = profiles.get(lid)
                if prof is not None:
                    prof.enabled = was_enabled
            self._ledfx.config.active_setup_id = prev_setup_id
            self._ledfx.config.active_layout_id = prev_active_layout_id
            self._invalidate_rig_profile_cache()
            for fid, saved_cfg in prev_zone_sync.items():
                self.zone_sync[fid] = dict(saved_cfg)
                if saved_cfg.get("mode") == "frame_mirror" and saved_cfg.get("leader"):
                    try:
                        self._attach_frame_mirror_locked(
                            str(saved_cfg["leader"]),
                            fid,
                            str(saved_cfg.get("transform") or "copy"),
                        )
                    except (LedFxError, ValueError, RuntimeError) as rb_exc:
                        _LOGGER.debug(
                            "Setup rollback failed re-attaching mirror %s: %s",
                            fid,
                            rb_exc,
                        )
            raise

        for fid in prev_scene_links:
            if fid in member_ids and fid not in self.zone_sync:
                self.recompose(zone_id=fid)
        self.active_cue_id = ""
        self._ledfx.config_store.request_save()
        _LOGGER.info("Activated Rig Setup '%s' (%s)", norm_id, setup.name)

    @override
    async def deactivate_setup(self) -> dict[str, object]:
        async with self._lock:
            self._deactivate_setup_locked()
            self.broadcast()
            return self.snapshot()

    def _deactivate_setup_locked(self) -> None:
        prev_setup_id = str(
            getattr(self._ledfx.config, "active_setup_id", "") or ""
        ).strip()
        prev_scene_links = [
            fid
            for fid, cfg in self.zone_sync.items()
            if cfg.get("mode") == "scene_link"
        ]
        self._teardown_all_mirrors()
        self.zone_sync.clear()
        self._suspended_mirrors.clear()
        self._rig_mode_active = False
        self.active_scenes.pop(RIG_ZONE, None)
        if prev_setup_id:
            self._cleanup_rig_virtuals_for_setup(prev_setup_id)
        for fid in prev_scene_links:
            self.recompose(zone_id=fid)
        self._ledfx.config.active_setup_id = ""
        self.active_cue_id = ""
        self._ledfx.config_store.request_save()

    # ---- Atomic Multi-Zone Cues --------------------------------------------

    def _resolve_cue_target_zone(self, raw_key: str) -> str | None:
        key = str(raw_key or "").strip()
        if not key:
            return None
        if key == RIG_ZONE:
            return RIG_ZONE

        # Match zone_role in active setup first
        _, setup = self._active_setup()
        if setup is not None:
            for z in setup.zones:
                if z.zone_role == key:
                    return z.layout_id

        # Fall back to concrete layout_id
        return self._find_layout_id(key)

    def _default_leader_for_zone(self, layout_id: str) -> str:
        _, setup = self._active_setup()
        if setup is not None:
            for z in setup.zones:
                if z.layout_id == layout_id and z.sync_leader:
                    return z.sync_leader
            for z in self._setup_tube_zones(setup):
                if z.layout_id != layout_id:
                    return z.layout_id
        profiles = getattr(self._ledfx.config, "layout_profiles", None) or {}
        for lid, prof in profiles.items():
            if lid != layout_id and getattr(prof, "enabled", True):
                return lid
        return ""

    @override
    async def activate_cue_atomic(self, cue_id: str) -> dict[str, object]:
        async with self._lock:
            self._activate_cue_locked(cue_id)
            self.broadcast()
            return self.snapshot()

    async def on_cue_deleted(self, cue_id: str) -> None:
        """Clear active_cue_id under the live lock if the deleted cue was active."""
        async with self._lock:
            if self.active_cue_id == cue_id:
                self.active_cue_id = ""
                self.broadcast()

    async def handle_layouts_synced(self, synced_layout_ids: list[str]) -> None:
        """Refresh active frame mirrors and Whole-Rig virtuals after child layout sync."""
        if not synced_layout_ids:
            return
        async with self._lock:
            synced_set = set(synced_layout_ids)
            changed = False

            # Re-attach any active frame_mirror involving a synced layout (only when not in Whole-Rig mode)
            if not self._rig_mode_active:
                for fid, cfg in list(self.zone_sync.items()):
                    if cfg.get("mode") != "frame_mirror":
                        continue
                    leader = str(cfg.get("leader") or "")
                    if leader and (fid in synced_set or leader in synced_set):
                        self._attach_frame_mirror_locked(
                            leader,
                            fid,
                            str(cfg.get("transform") or "copy"),
                        )
                        changed = True

            # Re-provision Whole-Rig virtuals if the active setup includes any synced layout
            self._invalidate_rig_profile_cache()
            active_setup_id, setup = self._active_setup()
            if setup is not None and active_setup_id:
                member_ids = {z.layout_id for z in setup.zones}
                if member_ids & synced_set:
                    self._provision_whole_rig_virtuals(active_setup_id, setup)
                    changed = True

            if changed:
                self.broadcast()

    def _activate_cue_locked(self, cue_id: str) -> None:
        cues = getattr(self._ledfx.config, "setup_cues", None) or {}
        norm_id = cue_id if cue_id in cues else generate_id(cue_id)
        cue = cues.get(norm_id)
        if cue is None:
            raise ValueError(f"Unknown cue_id: {cue_id!r}")

        # 0. Verify cue.setup_id matches the currently active setup when bound
        if cue.setup_id:
            active_setup_id = str(
                getattr(self._ledfx.config, "active_setup_id", "") or ""
            ).strip()
            if active_setup_id != cue.setup_id:
                raise ValueError(
                    f"Cue '{cue.name}' requires setup '{cue.setup_id}', "
                    f"but active setup is '{active_setup_id or '(none)'}'"
                )

        # 1. Resolve zone_scenes keys -> (target_zone, scene_id) and validate conflicts
        resolved_targets: list[tuple[str, str]] = []
        seen_targets: set[str] = set()
        for raw_key, scene_id in cue.zone_scenes.items():
            if not scene_id or self._ledfx.scenes.get(scene_id) is None:
                continue
            target_zone = self._resolve_cue_target_zone(raw_key)
            if not target_zone or target_zone in seen_targets:
                continue
            seen_targets.add(target_zone)
            resolved_targets.append((target_zone, scene_id))

        if RIG_ZONE in seen_targets:
            member_zones = self._active_setup_tube_zone_ids()
            conflicting = sorted(z for z in seen_targets if z in member_zones)
            if conflicting:
                raise ValueError(
                    f"Cue '{cue.name}' cannot target both Whole Rig "
                    f"('{RIG_ZONE}') and member zone(s) {conflicting} simultaneously"
                )

        # 2. Apply sync_overrides before scene activation
        for raw_target, mode in cue.sync_overrides.items():
            target_lid = self._resolve_cue_target_zone(raw_target)
            if not target_lid or target_lid == RIG_ZONE:
                continue
            if mode == "independent":
                self._set_zone_sync_locked(target_lid, mode="independent")
            else:
                existing = self.zone_sync.get(target_lid) or {}
                leader = str(
                    existing.get("leader")
                    or self._default_leader_for_zone(target_lid)
                )
                transform = str(existing.get("transform") or "copy")
                if leader:
                    raw_po = existing.get("phase_offset")
                    po_val = (
                        float(raw_po)
                        if isinstance(raw_po, (int, float, str))
                        else 0.0
                    )
                    self._set_zone_sync_locked(
                        target_lid,
                        mode=mode,
                        leader=leader,
                        transform=transform,
                        invert_flip=bool(existing.get("invert_flip", False)),
                        invert_mirror_sides=bool(
                            existing.get("invert_mirror_sides", False)
                        ),
                        phase_offset=po_val,
                    )

        # 3. Pre-apply cue palette / hue_shift BEFORE activating scenes (zero Frame-0 flash)
        has_palette = bool(cue.palette and self._find_palette(cue.palette))
        for target_zone, _ in resolved_targets:
            if has_palette:
                self.active_palette[target_zone] = cue.palette
                self.palette_rot_offset.pop(target_zone, None)
                self._propagate_scene_link_color_locked(target_zone)
            elif cue.hue_shift is not None:
                # Clear any stale prior palette so cue.hue_shift applies to the cue scene's own colors
                self.active_palette.pop(target_zone, None)
                self.palette_rot_offset.pop(target_zone, None)
            if cue.hue_shift is not None:
                self.hue_shift[target_zone] = int(cue.hue_shift)
                self._propagate_scene_link_color_locked(target_zone)

        # 4. Activate scenes (skip followers already driven by an activated leader)
        activated_leaders: set[str] = {
            tz for tz, _ in resolved_targets if tz != RIG_ZONE
        }
        for target_zone, scene_id in resolved_targets:
            sync_cfg = self.zone_sync.get(target_zone)
            if (
                sync_cfg is not None
                and sync_cfg.get("mode") in ("scene_link", "frame_mirror")
                and str(sync_cfg.get("leader") or "") in activated_leaders
            ):
                continue
            self._activate_scene_locked(
                scene_id,
                zone_id=target_zone,
                keep_palette=True if (has_palette or cue.hue_shift is not None) else None,
                persist=True,
                _from_sync=False,
                _allow_auto_unlink=False,
            )

        self.active_cue_id = norm_id
        _LOGGER.info("Activated Multi-Zone Cue '%s' (%s)", norm_id, cue.name)

    # ---- Live State Action Handlers ----------------------------------------

    @override
    async def _action_activate_cue(
        self,
        _act: str,
        payload: Mapping[str, object],
        zone_id: str | None,
    ) -> dict[str, object]:
        _ = zone_id
        cid = str(payload.get("cue_id") or payload.get("cueId") or "").strip()
        if not cid:
            raise ValueError("cue_id is required")
        return await self.activate_cue_atomic(cid)

    @override
    async def _action_activate_setup(
        self,
        _act: str,
        payload: Mapping[str, object],
        zone_id: str | None,
    ) -> dict[str, object]:
        _ = zone_id
        sid = str(payload.get("setup_id") or payload.get("setupId") or "").strip()
        if not sid:
            return await self.deactivate_setup()
        return await self.activate_setup(sid)
