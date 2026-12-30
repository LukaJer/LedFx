"""Cross-layout sync (Scene Link & Frame Mirror) for LivePerformanceManager."""

from __future__ import annotations

import logging
import math
from collections.abc import Mapping

from typing_extensions import override

from ledfx.live._base import GLOBAL_ZONE, _MixinBase
from ledfx.roles import CANONICAL_ROLES, effective_semantic_roles
from ledfx.utils import generate_id

_LOGGER = logging.getLogger(__name__)

SYNC_MODES: frozenset[str] = frozenset({"independent", "scene_link", "frame_mirror"})
MIRROR_TRANSFORMS: frozenset[str] = frozenset(
    {"copy", "reverse_tubes", "flip_lr", "reverse_pixels"}
)


class SyncMixin(_MixinBase):
    """Zone-level Scene Link and zero-drift Frame Mirror coordination."""

    @override
    def _find_layout_id(self, layout_id: str) -> str | None:
        profiles = getattr(self._ledfx.config, "layout_profiles", None) or {}
        if layout_id in profiles:
            return layout_id
        gid = generate_id(layout_id)
        if gid in profiles:
            return gid
        return None

    @override
    def _serialize_zone_sync(self) -> dict[str, dict[str, object]]:
        out: dict[str, dict[str, object]] = {}
        for lid, cfg in self.zone_sync.items():
            raw_po = cfg.get("phase_offset")
            po_val = (
                float(raw_po) if isinstance(raw_po, (int, float, str)) else 0.0
            )
            out[lid] = {
                "mode": str(cfg.get("mode") or "independent"),
                "leader": str(cfg.get("leader") or ""),
                "transform": str(cfg.get("transform") or "copy"),
                "invertFlip": bool(cfg.get("invert_flip", False)),
                "invertMirrorSides": bool(cfg.get("invert_mirror_sides", False)),
                "phaseOffset": po_val,
                "pairedCount": len(self._mirror_pairs.get(lid, ())),
            }
        return out

    @override
    def _sync_followers_of(
        self, leader_id: str, *, mode: str | None = None
    ) -> list[str]:
        out: list[str] = []
        for follower_id, cfg in self.zone_sync.items():
            if cfg.get("leader") != leader_id:
                continue
            if mode is not None and cfg.get("mode") != mode:
                continue
            out.append(follower_id)
        return out

    @override
    def _is_scene_linked_to(self, zone_id: str, leader_id: str) -> bool:
        cfg = self.zone_sync.get(zone_id)
        return (
            cfg is not None
            and cfg.get("mode") == "scene_link"
            and cfg.get("leader") == leader_id
        )

    @override
    def _get_sync_follower_modifiers(
        self, zones: list[str]
    ) -> dict[str, object] | None:
        for z in zones:
            cfg = self.zone_sync.get(z)
            if cfg is not None and cfg.get("mode") == "scene_link":
                return cfg
        return None

    @override
    def _pair_layout_virtuals(
        self, leader_id: str, follower_id: str
    ) -> list[tuple[str, str]]:
        """Pair leader virtual IDs with follower virtual IDs for Frame Mirror.

        1. Shared ``parent_layout_id``: exact 1:1 pairing via inverted ``role_map``.
        2. Fallback: match by ``effective_semantic_roles`` in canonical role order.
        """
        profiles = getattr(self._ledfx.config, "layout_profiles", None) or {}
        leader_prof = profiles.get(leader_id)
        follower_prof = profiles.get(follower_id)
        if leader_prof is None or follower_prof is None:
            return []

        pairs: list[tuple[str, str]] = []
        used_leaders: set[str] = set()
        used_followers: set[str] = set()

        l_parent = getattr(leader_prof, "parent_layout_id", "") or ""
        f_parent = getattr(follower_prof, "parent_layout_id", "") or ""
        if l_parent and l_parent == f_parent:
            l_rmap = getattr(leader_prof, "role_map", None) or {}
            f_rmap = getattr(follower_prof, "role_map", None) or {}
            for parent_vid, l_vid in l_rmap.items():
                f_vid = f_rmap.get(parent_vid)
                if not f_vid or l_vid == f_vid:
                    continue
                if l_vid in used_leaders or f_vid in used_followers:
                    continue
                if (
                    self._ledfx.virtuals.get(l_vid) is not None
                    and self._ledfx.virtuals.get(f_vid) is not None
                ):
                    pairs.append((l_vid, f_vid))
                    used_leaders.add(l_vid)
                    used_followers.add(f_vid)
            if pairs:
                return pairs

        l_roles = effective_semantic_roles(leader_id, profiles)
        f_roles = effective_semantic_roles(follower_id, profiles)
        ordered_roles = list(CANONICAL_ROLES) + [
            r for r in l_roles if r not in CANONICAL_ROLES
        ]
        for role in ordered_roles:
            l_vid = l_roles.get(role)
            f_vid = f_roles.get(role)
            if not l_vid or not f_vid or l_vid == f_vid:
                continue
            if l_vid in used_leaders or f_vid in used_followers:
                continue
            if (
                self._ledfx.virtuals.get(l_vid) is not None
                and self._ledfx.virtuals.get(f_vid) is not None
            ):
                pairs.append((l_vid, f_vid))
                used_leaders.add(l_vid)
                used_followers.add(f_vid)

        return pairs

    @override
    def _detach_frame_mirror_locked(
        self, follower_id: str, *, flush_black: bool = True
    ) -> None:
        pairs = self._mirror_pairs.pop(follower_id, [])
        for l_vid, f_vid in pairs:
            lv = self._ledfx.virtuals.get(l_vid)
            if lv is not None and hasattr(lv, "remove_mirror_target"):
                lv.remove_mirror_target(f_vid)
            fv = self._ledfx.virtuals.get(f_vid)
            if fv is not None and hasattr(fv, "exit_mirror_follower"):
                fv.exit_mirror_follower(flush_black=flush_black)

    @override
    def _attach_frame_mirror_locked(
        self, leader_id: str, follower_id: str, transform: str
    ) -> list[tuple[str, str]]:
        self._detach_frame_mirror_locked(follower_id, flush_black=False)
        pairs = self._pair_layout_virtuals(leader_id, follower_id)
        attached: list[tuple[str, str]] = []
        for l_vid, f_vid in pairs:
            lv = self._ledfx.virtuals.get(l_vid)
            fv = self._ledfx.virtuals.get(f_vid)
            if lv is None or fv is None:
                continue
            if hasattr(fv, "enter_mirror_follower"):
                fv.enter_mirror_follower(l_vid)
            if hasattr(lv, "add_mirror_target"):
                lv.add_mirror_target(fv, transform)
            attached.append((l_vid, f_vid))
        self._mirror_pairs[follower_id] = attached
        return attached

    @override
    def _teardown_all_mirrors(self) -> None:
        for follower_id in list(self._mirror_pairs.keys()):
            self._detach_frame_mirror_locked(follower_id, flush_black=False)

    async def handle_layout_disabled(self, layout_id: str) -> None:
        """Async locked entry point for detaching sync/mirror links on layout disable/delete."""
        async with self._lock:
            self._on_layout_disabled_locked(layout_id)

    def on_layout_disabled(self, layout_id: str) -> None:
        """Detach sync/mirror links involving a newly disabled or deleted layout."""
        self._on_layout_disabled_locked(layout_id)

    def _on_layout_disabled_locked(self, layout_id: str) -> None:
        """Internal locked implementation for detaching links on layout disable/delete."""
        resolved = self._find_layout_id(layout_id) or layout_id
        changed = False
        recompose_zones: list[str] = []
        if resolved in self.zone_sync:
            prev = self.zone_sync.pop(resolved, None)
            self._detach_frame_mirror_locked(resolved, flush_black=True)
            if prev is not None and prev.get("mode") == "scene_link":
                recompose_zones.append(resolved)
            changed = True
        for fid in list(self._sync_followers_of(resolved)):
            prev = self.zone_sync.pop(fid, None)
            self._detach_frame_mirror_locked(fid, flush_black=True)
            if prev is not None and prev.get("mode") == "scene_link":
                recompose_zones.append(fid)
            changed = True
        for zid in recompose_zones:
            self.recompose(zone_id=zid)
        if changed:
            self.broadcast()

    @override
    async def set_zone_sync(
        self,
        layout_id: str,
        *,
        mode: str = "independent",
        leader: str = "",
        transform: str = "copy",
        invert_flip: bool = False,
        invert_mirror_sides: bool = False,
        phase_offset: float = 0.0,
    ) -> dict[str, object]:
        async with self._lock:
            self._set_zone_sync_locked(
                layout_id,
                mode=mode,
                leader=leader,
                transform=transform,
                invert_flip=invert_flip,
                invert_mirror_sides=invert_mirror_sides,
                phase_offset=phase_offset,
            )
            self.broadcast()
            return self.snapshot()

    @override
    def _set_zone_sync_locked(
        self,
        layout_id: str,
        *,
        mode: str = "independent",
        leader: str = "",
        transform: str = "copy",
        invert_flip: bool = False,
        invert_mirror_sides: bool = False,
        phase_offset: float = 0.0,
    ) -> None:
        resolved_lid = self._find_layout_id(layout_id)
        if resolved_lid is None:
            raise ValueError(f"Unknown layout_id: {layout_id!r}")

        norm_mode = str(mode or "independent").strip().lower()
        if norm_mode not in SYNC_MODES:
            raise ValueError(
                f"Invalid sync mode {mode!r}; expected one of {sorted(SYNC_MODES)}"
            )

        norm_transform = str(transform or "copy").strip().lower()
        if norm_transform not in MIRROR_TRANSFORMS:
            raise ValueError(
                f"Invalid mirror transform {transform!r}; "
                f"expected one of {sorted(MIRROR_TRANSFORMS)}"
            )

        po = float(phase_offset)
        if not math.isfinite(po):
            raise ValueError("phase_offset must be a finite number")
        po = max(0.0, min(1.0, po))

        prev = self.zone_sync.get(resolved_lid)

        if norm_mode == "independent":
            self._detach_frame_mirror_locked(resolved_lid, flush_black=True)
            self.zone_sync.pop(resolved_lid, None)
            if prev is not None and prev.get("mode") == "scene_link":
                self.recompose(zone_id=resolved_lid)
            return

        resolved_leader = self._find_layout_id(leader)
        if resolved_leader is None:
            raise ValueError(f"Unknown sync leader layout_id: {leader!r}")
        if resolved_leader == resolved_lid:
            raise ValueError("A layout cannot sync to itself")

        # Acyclic depth-1 topology guard
        leader_entry = self.zone_sync.get(resolved_leader)
        if leader_entry is not None:
            raise ValueError(
                f"Layout '{resolved_leader}' is already following "
                f"'{leader_entry.get('leader')}'; max sync depth is 1"
            )
        existing_followers = self._sync_followers_of(resolved_lid)
        if existing_followers:
            raise ValueError(
                f"Layout '{resolved_lid}' is currently a sync leader for "
                f"{existing_followers}; unlink its followers first"
            )

        self.zone_sync[resolved_lid] = {
            "mode": norm_mode,
            "leader": resolved_leader,
            "transform": norm_transform,
            "invert_flip": bool(invert_flip),
            "invert_mirror_sides": bool(invert_mirror_sides),
            "phase_offset": po,
        }

        if norm_mode == "frame_mirror":
            rig_active = bool(getattr(self, "_rig_mode_active", False))
            rig_members = (
                self._active_setup_tube_zone_ids() if rig_active else set()
            )
            if rig_active and (
                resolved_lid in rig_members or resolved_leader in rig_members
            ):
                pairs = self._pair_layout_virtuals(resolved_leader, resolved_lid)
                if not pairs:
                    self.zone_sync.pop(resolved_lid, None)
                    raise ValueError(
                        f"No compatible virtual pairs found between "
                        f"'{resolved_leader}' and '{resolved_lid}' for frame_mirror"
                    )
                self._suspended_mirrors[resolved_lid] = dict(
                    self.zone_sync[resolved_lid]
                )
            else:
                attached = self._attach_frame_mirror_locked(
                    resolved_leader, resolved_lid, norm_transform
                )
                if not attached:
                    self.zone_sync.pop(resolved_lid, None)
                    raise ValueError(
                        f"No compatible virtual pairs found between "
                        f"'{resolved_leader}' and '{resolved_lid}' for frame_mirror"
                    )
            leader_scene = self.active_scenes.get(resolved_leader)
            if leader_scene:
                self.active_scenes[resolved_lid] = leader_scene
        else:
            # scene_link
            self._detach_frame_mirror_locked(resolved_lid, flush_black=False)
            self._copy_color_state_locked(resolved_leader, resolved_lid)
            leader_scene = self.active_scenes.get(resolved_leader)
            if leader_scene and self._ledfx.scenes.get(leader_scene) is not None:
                has_copied_color = bool(self.active_palette.get(resolved_lid)) or (
                    abs(int(self.hue_shift.get(resolved_lid, 0) or 0)) >= 1
                )
                self._activate_scene_locked(
                    leader_scene,
                    zone_id=resolved_lid,
                    keep_palette=has_copied_color,
                    persist=False,
                    _from_sync=True,
                )
            else:
                self.recompose(zone_id=resolved_lid)

    def _copy_color_state_locked(self, leader_id: str, follower_id: str) -> None:
        if leader_id in self.active_palette:
            self.active_palette[follower_id] = self.active_palette[leader_id]
        else:
            self.active_palette.pop(follower_id, None)

        if leader_id in self.palette_rot_offset:
            self.palette_rot_offset[follower_id] = self.palette_rot_offset[leader_id]
        else:
            self.palette_rot_offset.pop(follower_id, None)

        if leader_id in self.param_base_hue:
            self.param_base_hue[follower_id] = self.param_base_hue[leader_id]
        else:
            self.param_base_hue.pop(follower_id, None)

        if leader_id in self.hue_shift:
            self.hue_shift[follower_id] = self.hue_shift[leader_id]
        else:
            self.hue_shift.pop(follower_id, None)

        if leader_id in self.keep_palette:
            self.keep_palette[follower_id] = self.keep_palette[leader_id]

    @override
    def _propagate_scene_link_color_locked(self, leader_id: str) -> list[str]:
        if not leader_id or leader_id == GLOBAL_ZONE:
            return []
        followers = self._sync_followers_of(leader_id, mode="scene_link")
        for fid in followers:
            self._copy_color_state_locked(leader_id, fid)
        return followers

    @override
    def _propagate_scene_link_activation_locked(
        self,
        leader_id: str,
        scene_id: str,
        *,
        keep_palette: bool | None,
        persist: bool,
    ) -> None:
        if not leader_id or leader_id == GLOBAL_ZONE:
            return
        for fid in self._sync_followers_of(leader_id, mode="scene_link"):
            self._activate_scene_locked(
                scene_id,
                zone_id=fid,
                keep_palette=keep_palette,
                persist=persist,
                _from_sync=True,
            )
        for fid in self._sync_followers_of(leader_id, mode="frame_mirror"):
            self.active_scenes[fid] = scene_id

    @override
    def _auto_unlink_on_manual_action_locked(self, zone_id: str | None) -> bool:
        if not zone_id or zone_id == GLOBAL_ZONE:
            return False
        resolved = self._find_layout_id(zone_id) or zone_id
        if resolved not in self.zone_sync:
            return False
        prev_leader = self.zone_sync[resolved].get("leader")
        self._detach_frame_mirror_locked(resolved, flush_black=False)
        self.zone_sync.pop(resolved, None)
        _LOGGER.info(
            "Layout '%s' auto-unlinked from '%s' on manual scene activation",
            resolved,
            prev_leader,
        )
        return True

    @override
    async def _action_set_zone_sync(
        self,
        _act: str,
        payload: Mapping[str, object],
        zone_id: str | None,
    ) -> dict[str, object]:
        lid = str(
            payload.get("layout_id")
            or payload.get("layoutId")
            or zone_id
            or ""
        ).strip()
        if not lid:
            raise ValueError("layout_id is required")
        mode = str(
            payload.get("sync_mode")
            or payload.get("syncMode")
            or payload.get("mode")
            or "independent"
        )
        leader = str(
            payload.get("sync_leader")
            or payload.get("syncLeader")
            or payload.get("leader")
            or ""
        ).strip()
        transform = str(
            payload.get("mirror_transform")
            or payload.get("mirrorTransform")
            or payload.get("transform")
            or "copy"
        )
        invert_flip = bool(
            payload.get("invert_flip", payload.get("invertFlip", False))
        )
        invert_mirror_sides = bool(
            payload.get(
                "invert_mirror_sides",
                payload.get("invertMirrorSides", False),
            )
        )
        po_raw = payload.get("phase_offset", payload.get("phaseOffset", 0.0))
        if isinstance(po_raw, bool) or not isinstance(po_raw, (int, float)):
            raise ValueError("phase_offset must be a finite number")  # noqa: TRY004
        return await self.set_zone_sync(
            lid,
            mode=mode,
            leader=leader,
            transform=transform,
            invert_flip=invert_flip,
            invert_mirror_sides=invert_mirror_sides,
            phase_offset=float(po_raw),
        )
