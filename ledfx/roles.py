"""Semantic layout roles and unified portable scene resolution (Plan A4.1).

Provides a single pure resolution pipeline (`resolve_scene_for_layout`) used by:
- `Scenes.activate()`, `Scenes.deactivate()`, `Scenes.is_active()`
- `LivePerformanceManager` triggers and cyclers
- `ScenePreviewEndpoint` offscreen preview rendering
"""

from __future__ import annotations

import logging
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import TYPE_CHECKING, Literal

from ledfx.utils import generate_id

if TYPE_CHECKING:
    from ledfx.configuration.models import LayoutProfile, Scene, SceneVirtual

_LOGGER = logging.getLogger(__name__)

# Canonical semantic role keys for tube layouts (core geometry + split/symmetry).
CANONICAL_ROLES: tuple[str, ...] = (
    "all",
    "copy",
    "matrix",
    "rings",
    "left",
    "right",
    "odd",
    "even",
    "outer",
    "inner",
    "top",
    "mid",
    "bottom",
)

CANONICAL_ROLES_SET: frozenset[str] = frozenset(CANONICAL_ROLES)

# Deterministic fallback chains when a destination layout omits a requested role.
ROLE_FALLBACKS: dict[str, tuple[str, ...]] = {
    "all": ("all", "copy", "matrix"),
    "copy": ("copy", "all"),
    "matrix": ("matrix", "all"),
    "rings": ("rings", "all", "copy"),
    "left": ("left", "odd", "top", "all"),
    "right": ("right", "even", "bottom", "all"),
    "odd": ("odd", "left", "outer", "all"),
    "even": ("even", "right", "inner", "all"),
    "outer": ("outer", "top", "left", "odd", "all"),
    "inner": ("inner", "mid", "right", "even", "all"),
    "top": ("top", "outer", "left", "all"),
    "mid": ("mid", "inner", "all"),
    "bottom": ("bottom", "outer", "right", "all"),
}

# Tie-breaker priority when multiple roles collapse onto the same target virtual
# at equal fallback distance (lower number wins).
_ROLE_COLLISION_PRIORITY: dict[str, int] = {
    "all": 0,
    "mid": 1,
    "inner": 2,
    "left": 3,
    "odd": 4,
    "top": 5,
    "copy": 6,
    "matrix": 7,
    "rings": 8,
    "right": 9,
    "even": 10,
    "outer": 11,
    "bottom": 12,
}


@dataclass(frozen=True)
class ResolvedSceneTarget:
    """One resolved concrete virtual target for a scene on a destination layout."""

    target_vid: str
    entry: SceneVirtual
    source_key: str
    via: Literal["direct", "role_map", "semantic_role", "inferred_role"]
    fallback_from: str | None = None
    extra_virtual_config: dict[str, object] | None = None

    def merged_virtual_config(self) -> dict[str, object] | None:
        """Return runtime virtual_config combining fallback defaults with entry overrides."""
        base = self.extra_virtual_config
        override = self.entry.virtual_config
        if not base and not override:
            return None
        merged: dict[str, object] = {}
        if isinstance(base, dict):
            merged.update(base)
        if isinstance(override, dict):
            merged.update(override)
        return merged or None


def _entry_action(entry: SceneVirtual) -> str:
    action = getattr(entry, "action", None)
    if action is not None:
        return str(action)
    if getattr(entry, "type", None) is None and getattr(entry, "config", None) is None:
        return "ignore"
    return "activate"


def _entry_is_actionable(entry: SceneVirtual) -> bool:
    """True when a SceneVirtual entry is non-empty and not 'ignore'."""
    dump_fn = getattr(entry, "model_dump", None)
    if callable(dump_fn) and not dump_fn():
        return False
    return _entry_action(entry) != "ignore"


def _lookup_profile(
    layout_id: str,
    layout_profiles: Mapping[str, LayoutProfile] | None,
) -> tuple[str, LayoutProfile | None]:
    if not layout_profiles or not layout_id:
        return "", None
    if layout_id in layout_profiles:
        return layout_id, layout_profiles[layout_id]
    norm = generate_id(layout_id)
    return norm, layout_profiles.get(norm)


def effective_semantic_roles(
    layout_id: str,
    layout_profiles: Mapping[str, LayoutProfile] | None,
) -> dict[str, str]:
    """Return a layout's semantic_roles, inheriting parent roles via role_map."""
    return _effective_semantic_roles_inner(layout_id, layout_profiles, visited=set())


def _effective_semantic_roles_inner(
    layout_id: str,
    layout_profiles: Mapping[str, LayoutProfile] | None,
    *,
    visited: set[str],
) -> dict[str, str]:
    resolved_id, profile = _lookup_profile(layout_id, layout_profiles)
    if profile is None or resolved_id in visited:
        return {}
    visited.add(resolved_id)

    roles: dict[str, str] = {}
    parent_id = str(getattr(profile, "parent_layout_id", "") or "").strip()
    prof_role_map = getattr(profile, "role_map", None) or {}
    prof_virtuals = getattr(profile, "virtuals", None) or {}
    if parent_id and layout_profiles:
        parent_roles = _effective_semantic_roles_inner(
            parent_id, layout_profiles, visited=visited
        )
        for role_name, parent_vid in parent_roles.items():
            mapped = prof_role_map.get(parent_vid)
            if mapped:
                roles[role_name] = mapped
            elif not prof_role_map and parent_vid in prof_virtuals:
                roles[role_name] = parent_vid

    own_roles = getattr(profile, "semantic_roles", None) or {}
    for role_name, vid in own_roles.items():
        if isinstance(role_name, str) and isinstance(vid, str) and vid.strip():
            roles[role_name] = vid.strip()
    return roles


def ordered_profile_devices(profile: LayoutProfile) -> list[str]:
    """Return a layout profile's ordered device IDs, falling back to segment scan."""
    if profile.devices:
        return list(profile.devices)
    seen: list[str] = []
    for mapping in profile.virtuals.values():
        for seg in mapping.segments:
            if not seg:
                continue
            dev_id = seg[0]
            if (
                isinstance(dev_id, str)
                and dev_id
                and not dev_id.startswith("gap-")
                and dev_id not in seen
            ):
                seen.append(dev_id)
    return seen


def _device_is_dmx(dev_id: str, devices: Mapping[str, object] | None) -> bool:
    if not dev_id:
        return False
    if devices is not None:
        dev = devices.get(dev_id)
        if dev is not None:
            dev_type = str(getattr(dev, "type", "") or "").lower()
            if dev_type == "dmx":
                return True
    return False


def is_dmx_layout(
    layout_id: str,
    profile: LayoutProfile,
    devices: Mapping[str, object] | None = None,
) -> bool:
    """Return True if a layout represents DMX fixtures rather than tube strips."""
    if str(getattr(profile, "scene_tag", "") or "").strip().lower() == "dmx":
        return True
    if "dmx" in (layout_id or "").lower():
        return True
    if getattr(profile, "semantic_roles", None):
        return False
    prof_virtuals = getattr(profile, "virtuals", None) or {}
    if prof_virtuals:
        if all(vid.lower().startswith("dmx") for vid in prof_virtuals):
            return True
        if devices is not None:
            seg_devs = [
                str(seg[0])
                for mapping in prof_virtuals.values()
                for seg in (getattr(mapping, "segments", None) or [])
                if seg and isinstance(seg[0], str) and not str(seg[0]).startswith("gap-")
            ]
            if seg_devs and all(_device_is_dmx(d, devices) for d in seg_devs):
                return True
    return False


def _virtual_is_dmx(
    vid: str,
    layout_profiles: Mapping[str, LayoutProfile] | None = None,
    virtuals: object | None = None,
    config_virtuals: Sequence[object] | None = None,
    devices: Mapping[str, object] | None = None,
) -> bool:
    if vid.lower().startswith("dmx"):
        return True
    if layout_profiles:
        for lid, prof in layout_profiles.items():
            if vid in prof.virtuals and is_dmx_layout(lid, prof, devices):
                return True
    if devices is not None:
        segs: object = None
        if virtuals is not None:
            get_fn = getattr(virtuals, "get", None)
            live_v = get_fn(vid) if callable(get_fn) else None
            if live_v is not None:
                segs = getattr(live_v, "segments", None)
        if segs is None and config_virtuals is not None:
            for cv in config_virtuals:
                if getattr(cv, "id", None) == vid:
                    segs = getattr(cv, "segments", None)
                    break
        if isinstance(segs, (list, tuple)) and segs:
            seg_devs = [
                str(seg[0])
                for seg in segs
                if isinstance(seg, (list, tuple))
                and seg
                and isinstance(seg[0], str)
                and not str(seg[0]).startswith("gap-")
            ]
            if seg_devs and all(_device_is_dmx(d, devices) for d in seg_devs):
                return True
    return False


def _extract_virtual_geometry(
    vid: str,
    layout_profiles: Mapping[str, LayoutProfile] | None = None,
    virtuals: object | None = None,
    config_virtuals: Sequence[object] | None = None,
) -> tuple[int, int, str] | None:
    """Return (rows, grouping, mapping) for a known virtual, or None if unknown."""
    if virtuals is not None:
        get_fn = getattr(virtuals, "get", None)
        live_v = get_fn(vid) if callable(get_fn) else None
        if live_v is not None:
            cfg = getattr(live_v, "config", None)
            if cfg is not None:
                rows = int(getattr(cfg, "rows", 1) or 1)
                grouping = int(getattr(cfg, "grouping", 1) or 1)
                mapping = str(getattr(cfg, "mapping", "span") or "span")
                return rows, grouping, mapping
    if config_virtuals is not None:
        for cv in config_virtuals:
            if getattr(cv, "id", None) == vid:
                cfg = getattr(cv, "config", None)
                if cfg is not None:
                    rows = int(getattr(cfg, "rows", 1) or 1)
                    grouping = int(getattr(cfg, "grouping", 1) or 1)
                    mapping = str(getattr(cfg, "mapping", "span") or "span")
                    return rows, grouping, mapping
    if layout_profiles:
        for prof in layout_profiles.values():
            vm = prof.virtuals.get(vid)
            if vm is not None:
                return int(vm.rows or 1), int(vm.grouping or 1), "span"
    return None


def infer_role_for_virtual(
    src_vid: str,
    layout_profiles: Mapping[str, LayoutProfile] | None = None,
    *,
    virtuals: object | None = None,
    config_virtuals: Sequence[object] | None = None,
    devices: Mapping[str, object] | None = None,
) -> str | None:
    """Infer a canonical semantic role for a concrete virtual ID, or None for DMX/unknown."""
    if not src_vid or src_vid.startswith("gap-"):
        return None
    if _virtual_is_dmx(
        src_vid,
        layout_profiles=layout_profiles,
        virtuals=virtuals,
        config_virtuals=config_virtuals,
        devices=devices,
    ):
        return None

    # 1. Exact inverse lookup against all layouts' effective semantic roles.
    if layout_profiles:
        for lid in layout_profiles:
            sem = effective_semantic_roles(lid, layout_profiles)
            # Check canonical order first for deterministic selection.
            for role_name in CANONICAL_ROLES:
                if sem.get(role_name) == src_vid:
                    return role_name
            for role_name, mapped_vid in sem.items():
                if mapped_vid == src_vid:
                    return role_name

    # 2. Secondary geometry heuristic for unmapped tube virtuals (e.g. rotator6000).
    geom = _extract_virtual_geometry(
        src_vid,
        layout_profiles=layout_profiles,
        virtuals=virtuals,
        config_virtuals=config_virtuals,
    )
    if geom is None:
        return None
    rows, grouping, mapping = geom
    if rows > 1 and grouping == 1:
        return "matrix"
    if mapping == "copy":
        return "copy"
    if grouping == 4:
        return "rings"
    return "all"


def infer_roles_from_virtuals(
    virtual_ids: Sequence[str],
    layout_profiles: Mapping[str, LayoutProfile] | None = None,
    *,
    virtuals: object | None = None,
    config_virtuals: Sequence[object] | None = None,
    devices: Mapping[str, object] | None = None,
) -> dict[str, str]:
    """Map concrete virtual IDs -> inferred canonical semantic role."""
    inferred: dict[str, str] = {}
    for vid in virtual_ids:
        role = infer_role_for_virtual(
            vid,
            layout_profiles,
            virtuals=virtuals,
            config_virtuals=config_virtuals,
            devices=devices,
        )
        if role is not None:
            inferred[vid] = role
    return inferred


def _resolve_role_entries(
    role_entries: Sequence[tuple[str, SceneVirtual, str]],
    sem_roles: Mapping[str, str],
    via: Literal["semantic_role", "inferred_role"],
) -> list[ResolvedSceneTarget]:
    """Resolve (role_name, entry, source_key) entries onto sem_roles with fallback & dedup."""
    # Map target_vid -> (rank_tuple, ResolvedSceneTarget)
    winners: dict[str, tuple[tuple[int, int, int], ResolvedSceneTarget]] = {}

    for decl_idx, (role_name, entry, source_key) in enumerate(role_entries):
        if not _entry_is_actionable(entry):
            continue
        chain = ROLE_FALLBACKS.get(role_name, (role_name, "all"))
        matched_vid = ""
        matched_role = ""
        distance = 0
        for idx, candidate_role in enumerate(chain):
            vid = sem_roles.get(candidate_role, "")
            if vid:
                matched_vid = vid
                matched_role = candidate_role
                distance = idx
                break
        if not matched_vid:
            continue

        fallback_from = role_name if matched_role != role_name else None
        extra_vc: dict[str, object] | None = None
        if (
            role_name == "rings"
            and matched_role != "rings"
            and not (
                isinstance(entry.virtual_config, dict)
                and "grouping" in entry.virtual_config
            )
        ):
            extra_vc = {"grouping": 4}

        target = ResolvedSceneTarget(
            target_vid=matched_vid,
            entry=entry,
            source_key=source_key,
            via=via,
            fallback_from=fallback_from,
            extra_virtual_config=extra_vc,
        )
        rank = (
            distance,
            _ROLE_COLLISION_PRIORITY.get(role_name, 50),
            decl_idx,
        )
        prev = winners.get(matched_vid)
        if prev is None or rank < prev[0]:
            winners[matched_vid] = (rank, target)

    # Return in deterministic declaration order of winners.
    return [
        item[1]
        for item in sorted(winners.values(), key=lambda pair: pair[0][2])
    ]


def resolve_scene_for_layout(
    scene: Scene,
    layout_id: str | None = None,
    *,
    layout_profiles: Mapping[str, LayoutProfile] | None = None,
    role_map: Mapping[str, str] | None = None,
    virtuals: object | None = None,
    config_virtuals: Sequence[object] | None = None,
    devices: Mapping[str, object] | None = None,
    active_layout_id: str = "",
    allow_inferred: bool = True,
) -> list[ResolvedSceneTarget]:
    """Resolve a Scene to concrete target virtuals for an optional destination layout.

    Resolution order:
    1. No layout_id and no role_map (legacy global call): use scene.virtuals directly;
       if scene.roles is also set, resolve roles against active_layout_id or enabled tube layouts.
    2. Explicit role_map without layout_id: remap scene.virtuals through role_map.
    3. Tier A (Direct & layout.role_map): match actionable scene.virtuals entries belonging
       to layout_id directly or via role_map. If matched and scene.roles is empty, return
       those exact targets (100% backward-compatible with all existing concrete scenes).
    4. Tier B (Explicit scene.roles): resolve scene.roles via effective_semantic_roles +
       ROLE_FALLBACKS + collision deduplication. Concrete Tier A matches win on overlap.
    5. Tier C (Dynamic role-inferred fallback): when allow_inferred is True, scene.roles is
       empty, and Tier A found zero matches, infer semantic roles from concrete tube virtuals
       and resolve onto the destination layout (never crossing DMX <-> tube boundary).
    """
    scene_roles = getattr(scene, "roles", None) or {}
    norm_layout_id = (layout_id or "").strip()

    # Case 1: Legacy global call (no layout_id and no explicit role_map)
    if not norm_layout_id and role_map is None:
        direct_targets: list[ResolvedSceneTarget] = [
            ResolvedSceneTarget(
                target_vid=vid,
                entry=entry,
                source_key=vid,
                via="direct",
            )
            for vid, entry in scene.virtuals.items()
            if _entry_is_actionable(entry)
        ]
        if not scene_roles:
            return direct_targets

        # Resolve portable roles against active_layout_id or all enabled tube layouts
        candidate_layouts: list[str] = []
        if layout_profiles:
            if active_layout_id:
                aid, aprof = _lookup_profile(active_layout_id, layout_profiles)
                if (
                    aprof is not None
                    and aprof.enabled
                    and effective_semantic_roles(aid, layout_profiles)
                ):
                    candidate_layouts.append(aid)
            if not candidate_layouts:
                for lid, prof in layout_profiles.items():
                    if prof.enabled and effective_semantic_roles(lid, layout_profiles):
                        candidate_layouts.append(lid)

        occupied = {t.target_vid for t in direct_targets}
        merged = list(direct_targets)
        role_items = [(r, e, r) for r, e in scene_roles.items()]
        for lid in candidate_layouts:
            sem = effective_semantic_roles(lid, layout_profiles)
            for rt in _resolve_role_entries(role_items, sem, via="semantic_role"):
                if rt.target_vid not in occupied:
                    occupied.add(rt.target_vid)
                    merged.append(rt)
        return merged

    # Case 2: Explicit role_map passed without layout_id
    if not norm_layout_id and role_map is not None:
        return [
            ResolvedSceneTarget(
                target_vid=role_map[vid],
                entry=entry,
                source_key=vid,
                via="role_map",
            )
            for vid, entry in scene.virtuals.items()
            if vid in role_map and _entry_is_actionable(entry)
        ]

    # Case 3+: layout_id is provided
    resolved_lid, profile = _lookup_profile(norm_layout_id, layout_profiles)
    if profile is None:
        if role_map is not None:
            return [
                ResolvedSceneTarget(
                    target_vid=role_map[vid],
                    entry=entry,
                    source_key=vid,
                    via="role_map",
                )
                for vid, entry in scene.virtuals.items()
                if vid in role_map and _entry_is_actionable(entry)
            ]
        return []

    owned_vids = set((getattr(profile, "virtuals", None) or {}).keys())
    prof_role_map = getattr(profile, "role_map", None) or None
    eff_role_map = role_map if role_map is not None else prof_role_map

    # Tier A: Direct & role_map matches in scene.virtuals
    tier_a: list[ResolvedSceneTarget] = []
    seen_targets: set[str] = set()
    for src_vid, entry in scene.virtuals.items():
        if not _entry_is_actionable(entry):
            continue
        if eff_role_map is not None and src_vid in eff_role_map:
            target_vid = eff_role_map[src_vid]
            if target_vid not in seen_targets:
                seen_targets.add(target_vid)
                tier_a.append(
                    ResolvedSceneTarget(
                        target_vid=target_vid,
                        entry=entry,
                        source_key=src_vid,
                        via="role_map",
                    )
                )
        elif src_vid in owned_vids and src_vid not in seen_targets:
            seen_targets.add(src_vid)
            tier_a.append(
                ResolvedSceneTarget(
                    target_vid=src_vid,
                    entry=entry,
                    source_key=src_vid,
                    via="direct",
                )
            )

    if tier_a and not scene_roles:
        return tier_a

    sem_roles = effective_semantic_roles(resolved_lid, layout_profiles)

    # Tier B: Explicit scene.roles (merged with any concrete Tier A overrides)
    if scene_roles:
        if not sem_roles or is_dmx_layout(resolved_lid, profile, devices):
            return tier_a
        role_items = [(r, e, r) for r, e in scene_roles.items()]
        tier_b = _resolve_role_entries(role_items, sem_roles, via="semantic_role")
        merged = list(tier_a)
        for rt in tier_b:
            if rt.target_vid not in seen_targets:
                seen_targets.add(rt.target_vid)
                merged.append(rt)
        return merged

    # Tier C: Dynamic role-inferred fallback for existing concrete scenes
    if not allow_inferred:
        return []
    if not sem_roles or is_dmx_layout(resolved_lid, profile, devices):
        return []

    inferred_items: list[tuple[str, SceneVirtual, str]] = []
    for src_vid, entry in scene.virtuals.items():
        if not _entry_is_actionable(entry):
            continue
        inferred_role = infer_role_for_virtual(
            src_vid,
            layout_profiles,
            virtuals=virtuals,
            config_virtuals=config_virtuals,
            devices=devices,
        )
        if inferred_role is not None:
            inferred_items.append((inferred_role, entry, src_vid))

    if not inferred_items:
        return []
    return _resolve_role_entries(inferred_items, sem_roles, via="inferred_role")
