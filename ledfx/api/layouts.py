import logging
from json import JSONDecodeError

from aiohttp import web
from pydantic import ValidationError

from ledfx.api import RestEndpoint
from ledfx.api.virtual import _v1_segments
from ledfx.configuration.fields import VirtualIdStr
from ledfx.configuration.models import LayoutProfile, VirtualConfig
from ledfx.errors import Invalid, NotFound, ensure_writable
from ledfx.roles import CANONICAL_ROLES_SET
from ledfx.utils import generate_id

_LOGGER = logging.getLogger(__name__)


def _ordered_layout_devices(profile: LayoutProfile) -> list[str]:
    """Return a layout's ordered device IDs, falling back to segment scan."""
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
        str_fields = ("id", "name", "scene_tag", "parent_layout_id", "orientation")
        for key in str_fields:
            val = data.get(key)
            if val is not None and not isinstance(val, str):
                return f'"{key}" must be a string'
        if data.get("enabled") is not None and not isinstance(data.get("enabled"), bool):
            return '"enabled" must be a boolean'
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
        if not isinstance(data.get("provision_from_parent", False), bool):
            return '"provision_from_parent" must be a boolean'
        if "snapshot" in data and not isinstance(data.get("snapshot"), bool):
            return '"snapshot" must be a boolean'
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
        source_devices = _ordered_layout_devices(parent_profile)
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
                existing_child = (
                    self._ledfx.virtuals.get(existing_child_vid)
                    if existing_child_vid
                    else None
                )
                role_suffix = parent_vid.removeprefix(parent_prefix)
                child_name = f"{profile_name} {role_suffix}"
                parent_virtual = self._ledfx.virtuals.get(parent_vid)
                base_cfg: dict[str, object] = (
                    dict(parent_virtual.config.model_dump())
                    if parent_virtual is not None
                    else {"name": child_name}
                )
                base_cfg["name"] = (
                    existing_child.config.name
                    if existing_child is not None
                    else child_name
                )
                base_cfg["rows"] = parent_mapping.rows
                base_cfg["grouping"] = parent_mapping.grouping
                if parent_mapping.rows <= 1:
                    base_cfg["rotate"] = 0

                child_cfg = VirtualConfig.model_validate(base_cfg)
                if existing_child is not None:
                    vid = VirtualIdStr(existing_child.id)
                    reused_rollback.append(
                        (vid, existing_child.config, list(existing_child.segments))
                    )
                    self._ledfx.virtuals.set_config(vid, child_cfg)
                    segments = _v1_segments(existing_child, remapped_raw)
                    self._ledfx.virtuals.set_segments(vid, segments)
                    child_id = existing_child.id
                else:
                    child_virtual = self._ledfx.virtuals.add(child_cfg)
                    vid = VirtualIdStr(child_virtual.id)
                    created_vids.append(vid)
                    segments = _v1_segments(child_virtual, remapped_raw)
                    self._ledfx.virtuals.set_segments(vid, segments)
                    child_id = child_virtual.id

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
        return None, created_vids, reused_rollback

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

    def _deactivate_exclusive_virtuals(
        self, layout_id: str, profile: LayoutProfile
    ) -> None:
        """Deactivate virtuals that belong exclusively to a newly disabled layout."""
        live_state = getattr(self._ledfx, "live_state", None)
        if live_state is not None and hasattr(live_state, "on_layout_disabled"):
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

        raw_id = data.get("id")
        raw_name = data.get("name")
        scene_tag = data.get("scene_tag")
        enabled = data.get("enabled")
        devices = data.get("devices")
        virtual_ids = data.get("virtual_ids")
        virtuals_payload = data.get("virtuals")
        parent_layout_id = data.get("parent_layout_id")
        role_map_payload = data.get("role_map")
        semantic_roles_payload = data.get("semantic_roles")
        provision_from_parent = bool(data.get("provision_from_parent", False))
        has_snapshot = "snapshot" in data
        snapshot = data.get("snapshot")

        existing: LayoutProfile | None = None
        if isinstance(raw_id, str) and raw_id:
            layout_id = generate_id(raw_id)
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
                profile_dict["scene_tag"] = scene_tag
        else:
            if not isinstance(raw_name, str) or not raw_name.strip():
                return await self.invalid_request(
                    "Required attribute 'name' was not provided"
                )
            base_id = generate_id(raw_name)
            layout_id = base_id
            idx = 1
            while layout_id in self._ledfx.config.layout_profiles:
                layout_id = f"{base_id}-{idx}"
                idx += 1
            profile_dict = {
                "name": raw_name.strip(),
                "scene_tag": (scene_tag or "").strip() if isinstance(scene_tag, str) else "",
                "enabled": True if enabled is None else enabled,
                "devices": list(devices) if isinstance(devices, list) else list[str](),
                "grid_cols": 5,
                "grid_rows": 2,
                "grid_cells": dict[str, object](),
                "virtuals": dict[str, object](),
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

        for key in ("enabled", "grid_cols", "grid_rows", "grid_cells", "orientation"):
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

        if isinstance(semantic_roles_payload, dict):
            cleaned_sem_roles: dict[str, str] = {}
            profile_vids_raw = profile_dict.get("virtuals")
            known_vids = (
                set(profile_vids_raw.keys())
                if isinstance(profile_vids_raw, dict)
                else set()
            )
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
                    known_vids
                    and vv not in known_vids
                    and self._ledfx.virtuals.get(vv) is None
                ):
                    self._rollback_virtual_changes(reused_rollback, created_vids)
                    return await self.invalid_request(
                        f"semantic_roles['{rk}'] references unknown virtual '{vv}'"
                    )
                cleaned_sem_roles[rk] = vv
            profile_dict["semantic_roles"] = cleaned_sem_roles

        try:
            profile = LayoutProfile.model_validate(profile_dict)
        except ValidationError as err:
            self._rollback_virtual_changes(reused_rollback, created_vids)
            return await self.validation_error(err)

        self._ledfx.config.layout_profiles[layout_id] = profile
        if enabled is False:
            self._deactivate_exclusive_virtuals(layout_id, profile)
        if existing is None or bool(data.get("activate")):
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
                    new_cfg = VirtualConfig.model_validate(cfg_dict)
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

        live_state = getattr(self._ledfx, "live_state", None)
        if live_state is not None and hasattr(live_state, "on_layout_disabled"):
            live_state.on_layout_disabled(layout_id)

        del self._ledfx.config.layout_profiles[layout_id]
        if self._ledfx.config.active_layout_id == layout_id:
            self._ledfx.config.active_layout_id = ""
        self._ledfx.config_store.request_save()
        return await self.request_success(
            type="success", message=f"Deleted layout '{layout_id}'"
        )
