import logging
from json import JSONDecodeError

from aiohttp import web
from pydantic import ValidationError

from ledfx.api import RestEndpoint
from ledfx.api.v1_compat import repaired_virtual_config
from ledfx.api.virtual import _v1_segments
from ledfx.configuration.fields import VirtualIdStr
from ledfx.configuration.models import (
    LayoutProfile,
    LayoutVirtualMapping,
    VirtualConfig,
)
from ledfx.errors import Invalid, NotFound, ensure_writable
from ledfx.roles import CANONICAL_ROLES_SET, ordered_profile_devices
from ledfx.utils import generate_id

_LOGGER = logging.getLogger(__name__)


def _remap_segments_for_devices(
    segments: list[list[object]],
    source_devices: list[str],
    target_devices: list[str],
) -> list[list[object]]:
    """Copy segments replacing source device IDs with target device IDs by index."""
    dev_map = dict(zip(source_devices, target_devices))
    remapped: list[list[object]] = []
    for seg in segments:
        if not seg:
            continue
        dev_id = seg[0]
        new_dev_id = dev_map.get(dev_id, dev_id) if isinstance(dev_id, str) else dev_id
        remapped.append([new_dev_id, *seg[1:]])
    return remapped


def _sanitize_virtual_sets(
    raw_sets: dict[object, object],
    valid_vids: set[str] | None = None,
) -> dict[str, list[str]]:
    """Normalize layout virtual sets: trim names, dedupe IDs, optionally filter to valid_vids."""
    cleaned: dict[str, list[str]] = {}
    for raw_name, raw_vids in raw_sets.items():
        if not isinstance(raw_name, str) or not isinstance(raw_vids, list):
            continue
        name = raw_name.strip()
        if not name:
            continue
        vids: list[str] = []
        for vid in raw_vids:
            if not isinstance(vid, str) or not vid:
                continue
            if valid_vids is not None and vid not in valid_vids:
                continue
            if vid not in vids:
                vids.append(vid)
        if len(vids) >= 2:
            cleaned[name] = vids
    return cleaned


def _remap_virtual_sets(
    parent_sets: dict[str, list[str]],
    role_map: dict[str, str],
    valid_vids: set[str],
) -> dict[str, list[str]]:
    """Remap parent virtual sets through role_map onto a child layout's virtual IDs."""
    mapped: dict[object, object] = {
        name: [role_map.get(vid, vid) for vid in vids]
        for name, vids in parent_sets.items()
    }
    return _sanitize_virtual_sets(mapped, valid_vids)


def _remap_semantic_roles(
    parent_roles: dict[str, str],
    role_map: dict[str, str],
    valid_vids: set[str],
) -> dict[str, str]:
    """Remap parent semantic_roles through role_map onto a child layout's virtual IDs."""
    remapped: dict[str, str] = {}
    for role_key, parent_vid in parent_roles.items():
        rk = role_key.strip()
        mapped_vid = role_map.get(parent_vid, parent_vid)
        if rk and mapped_vid in valid_vids:
            remapped[rk] = mapped_vid
    return remapped


class LayoutsEndpoint(RestEndpoint):
    """REST endpoint for managing and applying physical layout profiles."""

    ENDPOINT_PATH = "/api/layouts"

    async def get(self) -> web.Response:
        """Return all saved layout profiles and the active layout ID."""
        layouts = {
            layout_id: profile.model_dump(mode="json")
            for layout_id, profile in self._ledfx.config.layout_profiles.items()
        }
        return await self.bare_request_success(
            {
                "status": "success",
                "active_layout_id": self._ledfx.config.active_layout_id,
                "layouts": layouts,
            }
        )

    @staticmethod
    def _validate_post_payload(data: dict[str, object]) -> str | None:
        """Validate primitive types on POST /api/layouts payload; return error message or None."""
        action = data.get("action")
        if action is not None:
            if not isinstance(action, str):
                return '"action" must be a string'
            if action == "sync_children":
                raw_id = data.get("id")
                if not isinstance(raw_id, str) or not raw_id.strip():
                    return 'Required attribute "id" was not provided'
                if "snapshot_parent" in data and not isinstance(
                    data.get("snapshot_parent"), bool
                ):
                    return '"snapshot_parent" must be a boolean'
                if "isolate_shared" in data and not isinstance(
                    data.get("isolate_shared"), bool
                ):
                    return '"isolate_shared" must be a boolean'
                return None
            return f'Unsupported action "{action}"'

        str_fields = ("id", "name", "scene_tag", "parent_layout_id", "orientation")
        for key in str_fields:
            val = data.get(key)
            if val is not None and not isinstance(val, str):
                return f'"{key}" must be a string'
        if data.get("enabled") is not None and not isinstance(data.get("enabled"), bool):
            return '"enabled" must be a boolean'
        if data.get("is_template") is not None and not isinstance(
            data.get("is_template"), bool
        ):
            return '"is_template" must be a boolean'
        for list_key in ("devices", "virtual_ids"):
            val = data.get(list_key)
            if val is not None and (
                not isinstance(val, list) or not all(isinstance(x, str) for x in val)
            ):
                return f'"{list_key}" must be a list of strings'
        role_map_payload = data.get("role_map")
        if role_map_payload is not None and (
            not isinstance(role_map_payload, dict)
            or not all(
                isinstance(k, str) and isinstance(v, str)
                for k, v in role_map_payload.items()
            )
        ):
            return '"role_map" must be an object mapping strings to strings'
        semantic_roles_payload = data.get("semantic_roles")
        if semantic_roles_payload is not None and (
            not isinstance(semantic_roles_payload, dict)
            or not all(
                isinstance(k, str) and isinstance(v, str)
                for k, v in semantic_roles_payload.items()
            )
        ):
            return '"semantic_roles" must be an object mapping strings to strings'
        virtual_sets_payload = data.get("virtual_sets")
        if virtual_sets_payload is not None and (
            not isinstance(virtual_sets_payload, dict)
            or not all(
                isinstance(k, str)
                and isinstance(v, list)
                and all(isinstance(x, str) for x in v)
                for k, v in virtual_sets_payload.items()
            )
        ):
            return '"virtual_sets" must be an object mapping set names to lists of virtual IDs'
        if not isinstance(data.get("provision_from_parent", False), bool):
            return '"provision_from_parent" must be a boolean'
        if "snapshot" in data and not isinstance(data.get("snapshot"), bool):
            return '"snapshot" must be a boolean'
        if (
            "activate" in data
            and data.get("activate") is not None
            and not isinstance(data.get("activate"), bool)
        ):
            return '"activate" must be a boolean'
        return None

    def _rollback_virtual_changes(
        self,
        reused_rollback: list[tuple[VirtualIdStr, VirtualConfig, list[object]]],
        created_vids: list[VirtualIdStr] | None = None,
    ) -> None:
        """Restore modified virtuals and remove newly created virtuals on failure."""
        for rb_vid, rb_cfg, rb_segs in reversed(reused_rollback):
            try:
                self._ledfx.virtuals.set_config(rb_vid, rb_cfg)
                self._ledfx.virtuals.set_segments(rb_vid, rb_segs)
            except (ValueError, ValidationError, Invalid, NotFound):
                pass
        if created_vids:
            for created_vid in reversed(created_vids):
                try:
                    self._ledfx.virtuals.remove(created_vid)
                except (ValueError, Invalid, NotFound):
                    pass

    def _provision_from_parent(
        self,
        layout_id: str,
        profile_dict: dict[str, object],
        existing: LayoutProfile | None,
    ) -> tuple[
        str | None,
        list[VirtualIdStr],
        list[tuple[VirtualIdStr, VirtualConfig, list[object]]],
    ]:
        """Provision child virtuals by remapping parent layout segments onto child devices."""
        created_vids: list[VirtualIdStr] = []
        reused_rollback: list[tuple[VirtualIdStr, VirtualConfig, list[object]]] = []
        resolved_parent_id = str(profile_dict.get("parent_layout_id") or "")
        if not resolved_parent_id:
            return (
                '"parent_layout_id" is required when "provision_from_parent" is true',
                created_vids,
                reused_rollback,
            )
        if resolved_parent_id == layout_id:
            return "Layout cannot provision from itself", created_vids, reused_rollback
        parent_profile = self._ledfx.config.layout_profiles.get(resolved_parent_id)
        if parent_profile is None:
            return (
                f"Parent layout '{resolved_parent_id}' does not exist",
                created_vids,
                reused_rollback,
            )
        if not parent_profile.virtuals:
            return (
                f"Parent layout '{resolved_parent_id}' has no virtuals to provision",
                created_vids,
                reused_rollback,
            )
        source_devices = ordered_profile_devices(parent_profile)
        raw_child_devices = profile_dict.get("devices")
        child_devices = (
            [d for d in raw_child_devices if isinstance(d, str)]
            if isinstance(raw_child_devices, list)
            else list[str]()
        )
        if not source_devices or len(child_devices) != len(source_devices):
            return (
                (
                    f"Expected {len(source_devices)} device(s) to match parent layout "
                    f"'{resolved_parent_id}', got {len(child_devices)}"
                ),
                created_vids,
                reused_rollback,
            )

        profile_name = str(profile_dict.get("name") or layout_id)
        parent_prefix = f"{resolved_parent_id}-"
        new_role_map: dict[str, str] = {}
        new_virtuals: dict[str, object] = {}

        try:
            for parent_vid, parent_mapping in parent_profile.virtuals.items():
                remapped_raw = _remap_segments_for_devices(
                    parent_mapping.segments, source_devices, child_devices
                )
                existing_child_vid = (
                    existing.role_map.get(parent_vid) if existing is not None else None
                )
                # Guard against mutating shared parent virtuals in place
                existing_child = (
                    self._ledfx.virtuals.get(existing_child_vid)
                    if existing_child_vid and existing_child_vid != parent_vid
                    else None
                )
                child_id, _ = self._upsert_child_virtual(
                    parent_vid=parent_vid,
                    parent_mapping=parent_mapping,
                    parent_prefix=parent_prefix,
                    child_profile_name=profile_name,
                    remapped_raw=remapped_raw,
                    existing_child=existing_child,
                    created_vids=created_vids,
                    reused_rollback=reused_rollback,
                )

                new_role_map[parent_vid] = child_id
                new_virtuals[child_id] = {
                    "rows": parent_mapping.rows,
                    "grouping": parent_mapping.grouping,
                    "segments": remapped_raw,
                }
        except (ValueError, ValidationError, Invalid, NotFound) as err:
            self._rollback_virtual_changes(reused_rollback, created_vids)
            detail = err.detail if isinstance(err, Invalid) else str(err)
            _LOGGER.warning(
                "Layout %s failed provisioning from parent %s: %s",
                layout_id,
                resolved_parent_id,
                detail,
            )
            return (
                f"Failed provisioning layout from parent '{resolved_parent_id}': {detail}",
                [],
                [],
            )

        profile_dict["role_map"] = new_role_map
        profile_dict["virtuals"] = new_virtuals
        valid_new_vids = set(new_virtuals.keys())
        profile_dict["virtual_sets"] = (
            _remap_virtual_sets(
                parent_profile.virtual_sets,
                new_role_map,
                valid_new_vids,
            )
            if parent_profile.virtual_sets
            else dict[str, list[str]]()
        )
        profile_dict["semantic_roles"] = (
            _remap_semantic_roles(
                parent_profile.semantic_roles,
                new_role_map,
                valid_new_vids,
            )
            if parent_profile.semantic_roles
            else dict[str, str]()
        )
        # Remap parent stage grid onto child devices when child didn't provide its own grid_cells
        if (
            parent_profile.grid_cells
            and not profile_dict.get("grid_cells")
            and device_map
        ):
            remapped_grid: dict[str, dict[str, object]] = {}
            for cell_key, cell in parent_profile.grid_cells.items():
                mapped_dev = device_map.get(cell.deviceId)
                if mapped_dev:
                    remapped_grid[cell_key] = {
                        **cell.model_dump(),
                        "deviceId": mapped_dev,
                    }
            if remapped_grid:
                profile_dict["grid_cells"] = remapped_grid
                profile_dict["grid_cols"] = parent_profile.grid_cols
                profile_dict["grid_rows"] = parent_profile.grid_rows
        return None, created_vids, reused_rollback

    def _upsert_child_virtual(
        self,
        *,
        parent_vid: str,
        parent_mapping: LayoutVirtualMapping,
        parent_prefix: str,
        child_profile_name: str,
        remapped_raw: list[list[object]],
        existing_child: object | None,
        created_vids: list[VirtualIdStr],
        reused_rollback: list[tuple[VirtualIdStr, VirtualConfig, list[object]]],
    ) -> tuple[str, bool]:
        """Create or update a child layout's virtual from a parent virtual mapping.

        Returns ``(child_id, was_updated)``.
        """
        role_suffix = parent_vid.removeprefix(parent_prefix)
        child_name = f"{child_profile_name} {role_suffix}"
        parent_virtual = self._ledfx.virtuals.get(parent_vid)
        base_cfg: dict[str, object] = (
            dict(parent_virtual.config.model_dump())
            if parent_virtual is not None
            else {"name": child_name}
        )
        existing_live = (
            self._ledfx.virtuals.get(getattr(existing_child, "id", ""))
            if existing_child is not None
            else None
        )
        base_cfg["name"] = (
            existing_live.config.name if existing_live is not None else child_name
        )
        base_cfg["rows"] = parent_mapping.rows
        base_cfg["grouping"] = parent_mapping.grouping
        if parent_mapping.rows <= 1:
            base_cfg["rotate"] = 0

        child_cfg = repaired_virtual_config(VirtualConfig.model_validate(base_cfg))
        if existing_live is not None:
            vid = VirtualIdStr(existing_live.id)
            reused_rollback.append(
                (vid, existing_live.config, list(existing_live.segments))
            )
            self._ledfx.virtuals.set_config(vid, child_cfg)
            segments = _v1_segments(existing_live, remapped_raw)
            self._ledfx.virtuals.set_segments(vid, segments)
            return existing_live.id, True

        child_virtual = self._ledfx.virtuals.add(child_cfg)
        vid = VirtualIdStr(child_virtual.id)
        created_vids.append(vid)
        segments = _v1_segments(child_virtual, remapped_raw)
        self._ledfx.virtuals.set_segments(vid, segments)
        return child_virtual.id, False

    def _snapshot_parent_virtuals(
        self, parent_profile: LayoutProfile
    ) -> LayoutProfile:
        """Refresh a parent layout's virtual mappings from live virtual configs/segments."""
        parent_dict: dict[str, object] = parent_profile.model_dump(mode="json")
        refreshed_virtuals: dict[str, object] = {}
        for pvid, existing_mapping in parent_profile.virtuals.items():
            live_v = self._ledfx.virtuals.get(pvid)
            if live_v is not None:
                refreshed_virtuals[pvid] = {
                    "rows": live_v.config.rows,
                    "grouping": live_v.config.grouping,
                    "segments": [list(seg) for seg in live_v.segments],
                }
            else:
                refreshed_virtuals[pvid] = existing_mapping.model_dump(mode="json")
        parent_dict["virtuals"] = refreshed_virtuals
        return LayoutProfile.model_validate(parent_dict)

    def _sync_single_child(
        self,
        parent_id: str,
        parent_profile: LayoutProfile,
        source_devices: list[str],
        child_id: str,
        child_profile: LayoutProfile,
        isolate_shared: bool,
    ) -> tuple[LayoutProfile | None, list[str], list[str], list[str]]:
        """Sync one child layout from parent_profile with per-child rollback.

        Returns (updated_profile_or_None, created_vids, updated_vids, warnings).
        """
        warnings: list[str] = []
        child_devices = ordered_profile_devices(child_profile)
        if not source_devices or len(child_devices) != len(source_devices):
            warnings.append(
                f"Skipped '{child_profile.name}' ({child_id}): expected "
                f"{len(source_devices)} device(s) to match '{parent_id}', "
                f"got {len(child_devices)}"
            )
            return None, [], [], warnings

        parent_prefix = f"{parent_id}-"
        created_vids: list[VirtualIdStr] = []
        updated_vids: list[str] = []
        reused_rollback: list[tuple[VirtualIdStr, VirtualConfig, list[object]]] = []
        new_role_map: dict[str, str] = {}
        new_virtuals: dict[str, object] = {}

        try:
            for parent_vid, parent_mapping in parent_profile.virtuals.items():
                mapped_vid = child_profile.role_map.get(parent_vid)
                is_shared = mapped_vid == parent_vid

                if is_shared and not isolate_shared:
                    new_role_map[parent_vid] = parent_vid
                    if child_devices == source_devices:
                        new_virtuals[parent_vid] = {
                            "rows": parent_mapping.rows,
                            "grouping": parent_mapping.grouping,
                            "segments": [list(seg) for seg in parent_mapping.segments],
                        }
                        updated_vids.append(parent_vid)
                    else:
                        existing_snap = child_profile.virtuals.get(parent_vid)
                        if existing_snap is not None:
                            new_virtuals[parent_vid] = existing_snap.model_dump(
                                mode="json"
                            )
                        warnings.append(
                            f"Child '{child_profile.name}' ({child_id}) shares virtual "
                            f"'{parent_vid}' with parent '{parent_id}' but uses different "
                            f"devices; re-run with isolate_shared=true to create dedicated "
                            f"child virtuals"
                        )
                    continue

                remapped_raw = _remap_segments_for_devices(
                    parent_mapping.segments, source_devices, child_devices
                )
                existing_child = (
                    self._ledfx.virtuals.get(mapped_vid)
                    if mapped_vid and not is_shared
                    else None
                )
                target_cid, was_updated = self._upsert_child_virtual(
                    parent_vid=parent_vid,
                    parent_mapping=parent_mapping,
                    parent_prefix=parent_prefix,
                    child_profile_name=child_profile.name,
                    remapped_raw=remapped_raw,
                    existing_child=existing_child,
                    created_vids=created_vids,
                    reused_rollback=reused_rollback,
                )
                if was_updated:
                    updated_vids.append(target_cid)

                new_role_map[parent_vid] = target_cid
                new_virtuals[target_cid] = {
                    "rows": parent_mapping.rows,
                    "grouping": parent_mapping.grouping,
                    "segments": remapped_raw,
                }

            # Preserve extra child virtuals that are not mapped from parent; warn instead of deleting.
            extra_vids: list[str] = []
            for old_cvid, old_mapping in child_profile.virtuals.items():
                if old_cvid not in new_virtuals:
                    new_virtuals[old_cvid] = old_mapping.model_dump(mode="json")
                    extra_vids.append(old_cvid)
            if extra_vids:
                warnings.append(
                    f"Child '{child_profile.name}' ({child_id}) has extra virtual(s) not "
                    f"in parent '{parent_id}': {', '.join(extra_vids)} (kept untouched)"
                )

            child_dict: dict[str, object] = child_profile.model_dump(mode="json")
            child_dict["role_map"] = new_role_map
            child_dict["virtuals"] = new_virtuals
            valid_child_vids = set(new_virtuals.keys())

            # Remap semantic_roles: drop stale parent-derived roles removed on parent,
            # preserve child-only roles, and apply parent's semantic_roles mapped through new_role_map.
            old_parent_derived = set(child_profile.role_map.values())
            merged_roles: dict[str, str] = {}
            for rk, old_vid in child_profile.semantic_roles.items():
                if old_vid in old_parent_derived and rk not in parent_profile.semantic_roles:
                    continue
                mapped_old = new_role_map.get(old_vid, old_vid)
                if mapped_old in valid_child_vids:
                    merged_roles[rk] = mapped_old
            merged_roles.update(
                _remap_semantic_roles(
                    parent_profile.semantic_roles, new_role_map, valid_child_vids
                )
            )
            child_dict["semantic_roles"] = merged_roles

            # Sync virtual_sets: drop stale parent-derived sets when deleted/renamed
            # on parent, remap child-only sets through new_role_map, and apply remapped parent sets.
            preserved_child_sets: dict[object, object] = {}
            for set_name, member_vids in child_profile.virtual_sets.items():
                if not member_vids:
                    continue
                is_parent_managed = all(v in old_parent_derived for v in member_vids)
                if is_parent_managed:
                    continue
                preserved_child_sets[set_name] = [
                    new_role_map.get(v, v) for v in member_vids
                ]
            merged_sets = _sanitize_virtual_sets(
                preserved_child_sets, valid_child_vids
            )
            if parent_profile.virtual_sets:
                merged_sets.update(
                    _remap_virtual_sets(
                        parent_profile.virtual_sets,
                        new_role_map,
                        valid_child_vids,
                    )
                )
            child_dict["virtual_sets"] = merged_sets
            updated_child = LayoutProfile.model_validate(child_dict)
        except (ValueError, ValidationError, Invalid, NotFound) as err:
            self._rollback_virtual_changes(reused_rollback, created_vids)
            detail = err.detail if isinstance(err, Invalid) else str(err)
            _LOGGER.warning(
                "Sync from parent %s failed for child %s: %s",
                parent_id,
                child_id,
                detail,
            )
            warnings.append(
                f"Failed syncing child '{child_profile.name}' ({child_id}): {detail}"
            )
            return None, [], [], warnings

        return updated_child, [str(v) for v in created_vids], updated_vids, warnings

    async def _handle_sync_children(self, data: dict[str, object]) -> web.Response:
        """Snapshot parent virtuals (optional) and propagate geometry to all child layouts."""
        raw_id = str(data.get("id") or "")
        parent_id = generate_id(raw_id)
        parent_profile = self._ledfx.config.layout_profiles.get(parent_id)
        if parent_profile is None:
            return await self.invalid_request(f"Layout '{raw_id}' does not exist")

        snapshot_parent = bool(data.get("snapshot_parent", True))
        isolate_shared = bool(data.get("isolate_shared", False))

        if snapshot_parent:
            parent_profile = self._snapshot_parent_virtuals(parent_profile)
            self._ledfx.config.layout_profiles[parent_id] = parent_profile

        if not parent_profile.virtuals:
            return await self.invalid_request(
                f"Parent layout '{parent_id}' has no virtuals to sync"
            )

        source_devices = ordered_profile_devices(parent_profile)
        children = [
            (cid, prof)
            for cid, prof in self._ledfx.config.layout_profiles.items()
            if prof.parent_layout_id == parent_id
        ]

        updated_layouts: list[str] = []
        created_virtuals: list[str] = []
        updated_virtuals: list[str] = []
        warnings: list[str] = []

        for child_id, child_profile in children:
            updated_child, child_created, child_updated, child_warnings = (
                self._sync_single_child(
                    parent_id,
                    parent_profile,
                    source_devices,
                    child_id,
                    child_profile,
                    isolate_shared,
                )
            )
            warnings.extend(child_warnings)
            if updated_child is not None:
                self._ledfx.config.layout_profiles[child_id] = updated_child
                updated_layouts.append(child_id)
                created_virtuals.extend(child_created)
                updated_virtuals.extend(child_updated)

        if updated_layouts:
            live_state = getattr(self._ledfx, "live_state", None)
            if live_state is not None and hasattr(live_state, "handle_layouts_synced"):
                await live_state.handle_layouts_synced(updated_layouts)

        self._ledfx.config_store.request_save()
        _LOGGER.info(
            "Synced parent layout %s to %d child layout(s) (created=%d, updated=%d, warnings=%d)",
            parent_id,
            len(updated_layouts),
            len(created_virtuals),
            len(updated_virtuals),
            len(warnings),
        )
        layouts_dump = {
            lid: prof.model_dump(mode="json")
            for lid, prof in self._ledfx.config.layout_profiles.items()
        }
        return await self.bare_request_success(
            {
                "status": "success",
                "updated_layouts": updated_layouts,
                "created_virtuals": created_virtuals,
                "updated_virtuals": updated_virtuals,
                "warnings": warnings,
                "layouts": layouts_dump,
            }
        )

    def _snapshot_virtuals(
        self, virtual_ids: list[str] | None
    ) -> dict[str, object]:
        """Build a LayoutProfile virtuals snapshot from current logical virtuals."""
        non_device = [v for v in self._ledfx.virtuals.values() if not v.is_device]
        targets = non_device or list(self._ledfx.virtuals.values())
        selected_vids = set(virtual_ids) if virtual_ids is not None else None
        return {
            v.id: {
                "rows": v.config.rows,
                "grouping": v.config.grouping,
                "segments": [list(seg) for seg in v.segments],
            }
            for v in targets
            if selected_vids is None or v.id in selected_vids
        }

    async def _deactivate_exclusive_virtuals(
        self, layout_id: str, profile: LayoutProfile
    ) -> None:
        """Deactivate virtuals that belong exclusively to a newly disabled layout."""
        live_state = getattr(self._ledfx, "live_state", None)
        if live_state is not None:
            if hasattr(live_state, "handle_layout_disabled"):
                await live_state.handle_layout_disabled(layout_id)
            elif hasattr(live_state, "on_layout_disabled"):
                live_state.on_layout_disabled(layout_id)
        other_enabled_virts: set[str] = set()
        for other_id, other_prof in self._ledfx.config.layout_profiles.items():
            if other_id != layout_id and other_prof.enabled:
                other_enabled_virts.update(other_prof.virtuals.keys())
        for vid in profile.virtuals:
            if vid in other_enabled_virts:
                continue
            virt = self._ledfx.virtuals.get(vid)
            if virt is not None:
                if virt.active:
                    virt.active = False
                if virt.entry is not None:
                    virt.entry.active = False

    async def post(self, request: web.Request) -> web.Response:
        """Create or update a layout profile, snapshotting virtuals by default."""
        ensure_writable(self._ledfx)
        try:
            data = await request.json()
        except JSONDecodeError:
            return await self.json_decode_error()
        if not isinstance(data, dict):
            return await self.invalid_request("Request body must be a JSON object")

        err_msg = self._validate_post_payload(data)
        if err_msg is not None:
            return await self.invalid_request(err_msg)

        if data.get("action") == "sync_children":
            return await self._handle_sync_children(data)

        raw_id = data.get("id")
        raw_name = data.get("name")
        scene_tag = data.get("scene_tag")
        enabled = data.get("enabled")
        devices = data.get("devices")
        virtual_ids = data.get("virtual_ids")
        virtuals_payload = data.get("virtuals")
        virtual_sets_payload = data.get("virtual_sets")
        parent_layout_id = data.get("parent_layout_id")
        role_map_payload = data.get("role_map")
        semantic_roles_payload = data.get("semantic_roles")
        provision_from_parent = bool(data.get("provision_from_parent", False))
        has_snapshot = "snapshot" in data
        snapshot = data.get("snapshot")

        existing: LayoutProfile | None = None
        if isinstance(raw_id, str) and raw_id:
            stripped_id = raw_id.strip()
            if not stripped_id:
                return await self.invalid_request("'id' cannot be empty")
            layout_id = generate_id(stripped_id)
            existing = self._ledfx.config.layout_profiles.get(layout_id)
            if existing is None:
                return await self.invalid_request(
                    f"Layout '{raw_id}' does not exist"
                )
            profile_dict: dict[str, object] = existing.model_dump(mode="json")
            if isinstance(raw_name, str):
                stripped_name = raw_name.strip()
                if not stripped_name:
                    return await self.invalid_request("'name' cannot be empty")
                profile_dict["name"] = stripped_name
            if isinstance(scene_tag, str):
                profile_dict["scene_tag"] = scene_tag.strip()
        else:
            if not isinstance(raw_name, str) or not raw_name.strip():
                return await self.invalid_request(
                    "Required attribute 'name' was not provided"
                )
            base_id = generate_id(raw_name)
            if not base_id:
                return await self.invalid_request(
                    "Layout name produced an empty ID"
                )
            layout_id = base_id
            idx = 1
            while layout_id in self._ledfx.config.layout_profiles:
                layout_id = f"{base_id}-{idx}"
                idx += 1
            profile_dict = {
                "name": raw_name.strip(),
                "scene_tag": (scene_tag or "").strip() if isinstance(scene_tag, str) else "",
                "enabled": True if enabled is None else enabled,
                "is_template": False,
                "devices": list(devices) if isinstance(devices, list) else list[str](),
                "grid_cols": 5,
                "grid_rows": 2,
                "grid_cells": dict[str, object](),
                "virtuals": dict[str, object](),
                "virtual_sets": dict[str, list[str]](),
                "parent_layout_id": "",
                "role_map": dict[str, str](),
                "semantic_roles": dict[str, str](),
                "orientation": "",
            }

        if not has_snapshot:
            snapshot = (
                existing is None
                and virtuals_payload is None
                and not provision_from_parent
            )

        for key in ("enabled", "is_template", "grid_cols", "grid_rows", "grid_cells", "orientation"):
            if data.get(key) is not None:
                profile_dict[key] = data[key]
        if isinstance(devices, list):
            profile_dict["devices"] = list(devices)
        if isinstance(role_map_payload, dict):
            profile_dict["role_map"] = dict(role_map_payload)
        if isinstance(parent_layout_id, str):
            stripped_parent = parent_layout_id.strip()
            if stripped_parent:
                normalized_parent_id = generate_id(stripped_parent)
                if normalized_parent_id == layout_id:
                    return await self.invalid_request(
                        "Layout cannot set itself as parent_layout_id"
                    )
                if normalized_parent_id not in self._ledfx.config.layout_profiles:
                    return await self.invalid_request(
                        f"Parent layout '{parent_layout_id}' does not exist"
                    )
                # Reject multi-hop parent_layout_id cycles
                cursor = normalized_parent_id
                visited: set[str] = {layout_id}
                while cursor:
                    if cursor in visited:
                        return await self.invalid_request(
                            f"Parent layout '{parent_layout_id}' would create a cycle"
                        )
                    visited.add(cursor)
                    anc = self._ledfx.config.layout_profiles.get(cursor)
                    cursor = anc.parent_layout_id if anc is not None else ""
                profile_dict["parent_layout_id"] = normalized_parent_id
            else:
                profile_dict["parent_layout_id"] = ""

        created_vids: list[VirtualIdStr] = []
        reused_rollback: list[tuple[VirtualIdStr, VirtualConfig, list[object]]] = []
        if provision_from_parent:
            prov_err, created_vids, reused_rollback = self._provision_from_parent(
                layout_id, profile_dict, existing
            )
            if prov_err is not None:
                return await self.invalid_request(prov_err)
        elif snapshot:
            vids = virtual_ids if isinstance(virtual_ids, list) else None
            profile_dict["virtuals"] = self._snapshot_virtuals(vids)
        elif virtuals_payload is not None:
            if not isinstance(virtuals_payload, dict):
                return await self.invalid_request('"virtuals" must be an object')
            profile_dict["virtuals"] = virtuals_payload

        profile_vids_raw = profile_dict.get("virtuals")
        known_vids = (
            set(profile_vids_raw.keys())
            if isinstance(profile_vids_raw, dict)
            else set()
        )
        if isinstance(semantic_roles_payload, dict) and (
            not provision_from_parent or semantic_roles_payload
        ):
            cleaned_sem_roles: dict[str, str] = {}
            for role_key, vid_val in semantic_roles_payload.items():
                rk = role_key.strip()
                vv = vid_val.strip()
                if not rk or not vv:
                    continue
                if rk not in CANONICAL_ROLES_SET:
                    _LOGGER.warning(
                        "Layout %s uses non-canonical semantic role '%s'",
                        layout_id,
                        rk,
                    )
                if (
                    vv not in known_vids
                    and self._ledfx.virtuals.get(vv) is None
                ):
                    self._rollback_virtual_changes(reused_rollback, created_vids)
                    return await self.invalid_request(
                        f"semantic_roles['{rk}'] references unknown virtual '{vv}'"
                    )
                cleaned_sem_roles[rk] = vv
            profile_dict["semantic_roles"] = cleaned_sem_roles
        elif not provision_from_parent:
            existing_sem_roles = profile_dict.get("semantic_roles")
            if isinstance(existing_sem_roles, dict):
                profile_dict["semantic_roles"] = {
                    rk: vv
                    for rk, vv in existing_sem_roles.items()
                    if isinstance(rk, str)
                    and isinstance(vv, str)
                    and vv in known_vids
                }

        if isinstance(virtual_sets_payload, dict) and (
            not provision_from_parent or virtual_sets_payload
        ):
            raw_virts = profile_dict.get("virtuals")
            valid_vids = (
                set(raw_virts.keys()) if isinstance(raw_virts, dict) else None
            )
            profile_dict["virtual_sets"] = _sanitize_virtual_sets(
                virtual_sets_payload, valid_vids
            )
        elif not provision_from_parent:
            existing_sets = profile_dict.get("virtual_sets")
            raw_virts = profile_dict.get("virtuals")
            if isinstance(existing_sets, dict) and isinstance(raw_virts, dict):
                profile_dict["virtual_sets"] = _sanitize_virtual_sets(
                    existing_sets, set(raw_virts.keys())
                )

        try:
            profile = LayoutProfile.model_validate(profile_dict)
        except ValidationError as err:
            self._rollback_virtual_changes(reused_rollback, created_vids)
            return await self.validation_error(err)

        self._ledfx.config.layout_profiles[layout_id] = profile
        if enabled is False:
            await self._deactivate_exclusive_virtuals(layout_id, profile)
        if not profile.enabled:
            if self._ledfx.config.active_layout_id == layout_id:
                self._ledfx.config.active_layout_id = ""
        elif existing is None or data.get("activate") is True:
            self._ledfx.config.active_layout_id = layout_id
        self._ledfx.config_store.request_save()
        _LOGGER.info("Saved layout profile %s (%s)", layout_id, profile.name)
        return await self.bare_request_success(
            {
                "status": "success",
                "layout": {"id": layout_id, **profile.model_dump(mode="json")},
            }
        )

    async def put(self, request: web.Request) -> web.Response:
        """Apply a saved layout profile to all matching logical virtuals."""
        ensure_writable(self._ledfx)
        try:
            data = await request.json()
        except JSONDecodeError:
            return await self.json_decode_error()
        if not isinstance(data, dict):
            return await self.invalid_request("Request body must be a JSON object")

        raw_id = data.get("id")
        if not isinstance(raw_id, str) or not raw_id.strip():
            return await self.invalid_request('Required attribute "id" was not provided')

        layout_id = generate_id(raw_id)
        profile = self._ledfx.config.layout_profiles.get(layout_id)
        if profile is None:
            return await self.invalid_request(f"Layout '{raw_id}' not found")

        # Prevent enabling a layout whose physical devices conflict with another enabled layout
        if not profile.enabled and profile.devices:
            my_devs = set(profile.devices)
            for other_id, other_prof in self._ledfx.config.layout_profiles.items():
                if other_id == layout_id or not other_prof.enabled:
                    continue
                overlap = my_devs & set(other_prof.devices)
                if overlap:
                    return await self.invalid_request(
                        f"Cannot apply layout '{profile.name}': shares physical tube(s) "
                        f"{', '.join(sorted(overlap))} with active layout '{other_prof.name}'. "
                        "Disable the conflicting layout first."
                    )

        applied: list[str] = []
        skipped: list[str] = []
        rollback: list[tuple[VirtualIdStr, VirtualConfig, list[object]]] = []
        for virtual_id, mapping in profile.virtuals.items():
            virtual = self._ledfx.virtuals.get(virtual_id)
            if virtual is None:
                skipped.append(virtual_id)
                continue
            vid = VirtualIdStr(virtual_id)
            prev_cfg = virtual.config
            prev_segs = list(virtual.segments)
            try:
                if (
                    virtual.config.rows != mapping.rows
                    or virtual.config.grouping != mapping.grouping
                ):
                    cfg_dict = {
                        **virtual.config.model_dump(),
                        "rows": mapping.rows,
                        "grouping": mapping.grouping,
                    }
                    if mapping.rows <= 1:
                        cfg_dict["rotate"] = 0
                    new_cfg = repaired_virtual_config(
                        VirtualConfig.model_validate(cfg_dict)
                    )
                    self._ledfx.virtuals.set_config(vid, new_cfg)
                segments = _v1_segments(virtual, mapping.segments)
                self._ledfx.virtuals.set_segments(vid, segments)
                rollback.append((vid, prev_cfg, prev_segs))
                applied.append(virtual_id)
            except (ValueError, ValidationError, Invalid) as err:
                # Roll back current virtual (if set_config succeeded before set_segments)
                # plus all earlier virtuals so failed PUT never leaves partial state.
                self._rollback_virtual_changes(
                    [*rollback, (vid, prev_cfg, prev_segs)]
                )
                detail = err.detail if isinstance(err, Invalid) else str(err)
                _LOGGER.warning(
                    "Layout %s failed updating virtual %s: %s",
                    layout_id,
                    virtual_id,
                    detail,
                )
                return await self.invalid_request(
                    f"Failed applying layout to virtual '{virtual_id}': {detail}"
                )

        if not profile.enabled:
            profile.enabled = True
        self._ledfx.config.active_layout_id = layout_id
        self._ledfx.config_store.request_save()
        _LOGGER.info(
            "Applied layout %s (applied=%d, skipped=%d)",
            layout_id,
            len(applied),
            len(skipped),
        )
        return await self.bare_request_success(
            {
                "status": "success",
                "active_layout_id": layout_id,
                "applied": applied,
                "skipped": skipped,
            }
        )

    async def delete(self, request: web.Request) -> web.Response:
        """Delete a saved layout profile by ID."""
        ensure_writable(self._ledfx)
        try:
            data = await request.json()
        except JSONDecodeError:
            return await self.json_decode_error()
        if not isinstance(data, dict):
            return await self.invalid_request("Request body must be a JSON object")

        raw_id = data.get("id")
        if not isinstance(raw_id, str) or not raw_id.strip():
            return await self.invalid_request('Required attribute "id" was not provided')

        layout_id = generate_id(raw_id)
        if layout_id not in self._ledfx.config.layout_profiles:
            return await self.invalid_request(f"Layout '{raw_id}' not found")

        active_setup_id = str(
            getattr(self._ledfx.config, "active_setup_id", "") or ""
        ).strip()
        if active_setup_id:
            active_setup = self._ledfx.config.setups.get(active_setup_id)
            if active_setup is not None and any(
                z.layout_id == layout_id for z in active_setup.zones
            ):
                return await self.invalid_request(
                    f"Cannot delete layout '{layout_id}' while it is used by "
                    f"active setup '{active_setup.name}'"
                )

        live_state = getattr(self._ledfx, "live_state", None)
        if live_state is not None:
            if hasattr(live_state, "handle_layout_disabled"):
                await live_state.handle_layout_disabled(layout_id)
            elif hasattr(live_state, "on_layout_disabled"):
                live_state.on_layout_disabled(layout_id)

        del self._ledfx.config.layout_profiles[layout_id]
        if self._ledfx.config.active_layout_id == layout_id:
            self._ledfx.config.active_layout_id = ""
        self._ledfx.config_store.request_save()
        return await self.request_success(
            type="success", message=f"Deleted layout '{layout_id}'"
        )
