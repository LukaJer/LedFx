import logging
from json import JSONDecodeError
from typing import TYPE_CHECKING

from aiohttp import web
from pydantic import ValidationError

from ledfx.api import RestEndpoint
from ledfx.configuration.models import Scene
from ledfx.configuration.presets import find_matching_preset
from ledfx.effects import DummyEffect
from ledfx.presets import ledfx_presets
from ledfx.utils import generate_id

if TYPE_CHECKING:
    from ledfx.core import LedFxCore

_LOGGER = logging.getLogger(__name__)

# Longest delay, in seconds, a PUT activate_in may schedule (24 hours).
MAX_SCENE_DELAY = 86400


def _entry_with_preset(
    ledfx: "LedFxCore", effect_data: object
) -> dict[str, object]:
    entry_payload: dict[str, object] = effect_data.model_dump()  # type: ignore[attr-defined]
    eff_type = getattr(effect_data, "type", None)
    eff_cfg = getattr(effect_data, "config", None)
    if eff_type is not None and eff_cfg:
        preset_id, category = find_matching_preset(
            ledfx_presets,
            ledfx.config.user_presets,
            ledfx.effects,
            eff_type,
            eff_cfg,
        )
        if preset_id:
            entry_payload["preset"] = preset_id
            entry_payload["preset_category"] = category
    return entry_payload


def _sanitize_scene_entries(
    raw_entries: dict[str, object],
) -> dict[str, object]:
    cleaned: dict[str, object] = {}
    for entry_key, raw_data in raw_entries.items():
        if not isinstance(entry_key, str) or not isinstance(raw_data, dict):
            continue
        entry_cfg: dict[str, object] = {}
        if "action" in raw_data:
            entry_cfg["action"] = raw_data["action"]
        if "type" in raw_data:
            entry_cfg["type"] = raw_data["type"]
        if "config" in raw_data:
            entry_cfg["config"] = raw_data["config"]
        if "preset" in raw_data:
            if "type" in raw_data:
                entry_cfg["preset"] = raw_data["preset"]
            else:
                _LOGGER.warning(
                    "Scene entry '%s' has 'preset' field but missing required 'type' field. "
                    "Preset field will not be saved.",
                    entry_key,
                )
        if isinstance(raw_data.get("virtual_config"), dict):
            vc_filtered = {
                k: v
                for k, v in raw_data["virtual_config"].items()
                if k in ("mapping", "rows", "grouping", "rotate")
            }
            if vc_filtered:
                entry_cfg["virtual_config"] = vc_filtered
        cleaned[entry_key] = entry_cfg
    return cleaned


def scene_payload(ledfx: "LedFxCore", scene_id: str, scene: Scene) -> dict[str, object]:
    """A scene as the API shows it: active state and matched presets added."""
    payload = scene.model_dump()
    payload["active"] = ledfx.scenes.is_active(scene_id)
    payload["virtuals"] = {
        virtual_id: _entry_with_preset(ledfx, effect_data)
        for virtual_id, effect_data in scene.virtuals.items()
    }
    if scene.roles is not None:
        payload["roles"] = {
            role_name: _entry_with_preset(ledfx, effect_data)
            for role_name, effect_data in scene.roles.items()
        }
    return payload


class ScenesEndpoint(RestEndpoint):
    """REST end-point for querying and managing scenes"""

    ENDPOINT_PATH = "/api/scenes"

    async def get(self) -> web.Response:
        """
        Get all scenes with preset detection.

        Returns:
            web.Response: The response containing the scenes.
        """
        scenes_with_state = {
            scene_id: scene_payload(self._ledfx, scene_id, scene)
            for scene_id, scene in self._ledfx.config.scenes.items()
        }

        response = {
            "status": "success",
            "active_scene_id": self._ledfx.scenes.active_scene_id,
            "scenes": scenes_with_state,
        }
        return await self.bare_request_success(response)

    async def delete(self, request: web.Request) -> web.Response:
        """Delete a scene"""
        try:
            data = await request.json()
        except JSONDecodeError:
            return await self.json_decode_error()

        scene_id = data.get("id")
        if not isinstance(scene_id, str):
            return await self.invalid_request(
                'Required attribute "id" was not provided'
            )
        scene_id = generate_id(scene_id)

        if scene_id not in self._ledfx.config.scenes:
            error_message = f"Scene {scene_id} does not exist"
            _LOGGER.warning(error_message)
            return await self.invalid_request(error_message)

        # Delete the scene from configuration
        self._ledfx.scenes.cancel_pending(scene_id)
        del self._ledfx.config.scenes[scene_id]

        # Save the config
        self._ledfx.config_store.request_save()
        return await self.request_success()

    async def put(self, request: web.Request) -> web.Response:
        """Activate a scene

        Args:
            request (web.Request): The request containing the scene `id` and `action`.

        Returns:
            web.Response: The HTTP response object.

        """

        try:
            data = await request.json()
        except JSONDecodeError:
            return await self.json_decode_error()

        action = data.get("action")
        if action is None:
            return await self.invalid_request(
                'Required attribute "action" was not provided'
            )

        if action not in ["activate", "activate_in", "deactivate", "rename"]:
            return await self.invalid_request(f'Invalid action "{action}"')

        scene_id = data.get("id")
        if not isinstance(scene_id, str):
            return await self.invalid_request(
                'Required attribute "id" was not provided'
            )
        scene_id = generate_id(scene_id)

        if scene_id not in self._ledfx.config.scenes:
            return await self.invalid_request(f"Scene {scene_id} does not exist")

        scene = self._ledfx.config.scenes[scene_id]

        if action == "activate_in":
            ms = data.get("ms")
            if ms is None:
                return await self.invalid_request(
                    'Required attribute "ms" was not provided'
                )
            # Despite its name, "ms" has always been a delay in seconds.
            if (
                isinstance(ms, bool)
                or not isinstance(ms, int | float)
                or not 0 <= ms <= MAX_SCENE_DELAY
            ):
                return await self.invalid_request(
                    f'"ms" must be a number of seconds from 0 to {MAX_SCENE_DELAY}'
                )
            self._ledfx.scenes.activate_in(scene_id, ms)
            return await self.request_success(
                "info", f"Scene {scene.name} will activate in {ms}s"
            )

        layout_id = data.get("layout_id")
        role_map = data.get("role_map")
        if layout_id is not None:
            if not isinstance(layout_id, str):
                return await self.invalid_request('"layout_id" must be a string')
            if layout_id.strip():
                norm_layout_id = generate_id(layout_id)
                if norm_layout_id not in self._ledfx.config.layout_profiles:
                    return await self.invalid_request(
                        f"Layout '{layout_id}' does not exist"
                    )
        if role_map is not None and (
            not isinstance(role_map, dict)
            or not all(isinstance(k, str) and isinstance(v, str) for k, v in role_map.items())
        ):
            return await self.invalid_request(
                '"role_map" must be an object mapping strings to strings'
            )

        if action == "activate":
            activated = self._ledfx.scenes.activate(
                scene_id, layout_id=layout_id, role_map=role_map
            )
            if not activated:
                return await self.invalid_request(
                    f"Scene {scene_id} could not be activated"
                )
            return await self.request_success("info", f"Activated {scene.name}")
        elif action == "deactivate":
            deactivated = self._ledfx.scenes.deactivate(
                scene_id, layout_id=layout_id, role_map=role_map
            )
            if not deactivated:
                return await self.invalid_request(
                    f"Scene {scene_id} could not be deactivated"
                )
            return await self.request_success("info", f"Deactivated {scene.name}")

        elif action == "rename":
            name = data.get("name")
            if name is None:
                return await self.invalid_request(
                    'Required attribute "name" was not provided'
                )

            # Update and save config
            old_name = scene.name
            try:
                scene.name = name
            except ValidationError as err:
                return await self.validation_error(err)
            self._ledfx.config_store.request_save()
            return await self.request_success("info", f"Renamed {old_name} to {name}")

    async def post(self, request: web.Request) -> web.Response:
        """
        Save current effects of virtuals as a scene.

        Args:
            request (web.Request): The request object containing `name`, `scene_tags`, `scene_puturl`, `scene_payload`, `scene_midiactivate` (optional), `scene_image` (optinal), and `virtuals` (optional).

        Returns:
            web.Response: The HTTP response object.
        """

        try:
            data = await request.json()
        except JSONDecodeError:
            return await self.json_decode_error()

        scene_name = data.get("name")
        scene_tags = data.get("scene_tags")
        scene_notes = data.get("scene_notes")
        scene_puturl = data.get("scene_puturl")
        scene_payload = data.get("scene_payload")
        scene_midiactivate = data.get("scene_midiactivate")
        scene_image = data.get("scene_image")
        scene_snapshot = data.get("snapshot", False)
        scene_id = data.get("id")

        if scene_id is not None and not isinstance(scene_id, str):
            return await self.invalid_request('"id" must be a string')
        if scene_name is not None and not isinstance(scene_name, str):
            return await self.invalid_request('"name" must be a string')
        if scene_notes is not None and not isinstance(scene_notes, str):
            return await self.invalid_request('"scene_notes" must be a string')
        virtuals = data.get("virtuals")
        if virtuals is not None and not isinstance(virtuals, dict):
            return await self.invalid_request('"virtuals" must be an object')
        has_roles = "roles" in data
        roles = data.get("roles")
        if roles is not None and not isinstance(roles, dict):
            return await self.invalid_request('"roles" must be an object')

        # Determine operation: update if ID provided, create if not
        if scene_id:
            # ID provided - must be an update
            sanitized_id = generate_id(scene_id)
            if sanitized_id not in self._ledfx.config.scenes:
                error_message = f"Scene with id '{scene_id}' does not exist. To create a new scene, omit the 'id' field."
                _LOGGER.warning(error_message)
                return await self.invalid_request(error_message)
            is_update = True
        else:
            # No ID - create operation, name is required
            if scene_name is None or scene_name == "":
                error_message = "Required attribute 'name' was not provided"
                _LOGGER.warning(error_message)
                return await self.invalid_request(error_message)
            is_update = False

        if is_update:
            # Update existing scene - sanitize scene_id and preserve existing config
            scene_id = generate_id(scene_id)
            scene_config = self._ledfx.config.scenes[scene_id].model_dump()

            # Only update fields that were explicitly provided
            if scene_name is not None:
                scene_config["name"] = scene_name
            if scene_tags is not None:
                scene_config["scene_tags"] = scene_tags
            if scene_notes is not None:
                scene_config["scene_notes"] = scene_notes
            if scene_puturl is not None:
                scene_config["scene_puturl"] = scene_puturl
            if scene_payload is not None:
                scene_config["scene_payload"] = scene_payload
            if scene_midiactivate is not None:
                scene_config["scene_midiactivate"] = scene_midiactivate
            if scene_image is not None:
                scene_config["scene_image"] = scene_image
        else:
            # Create new scene - generate deduped ID and build fresh config
            dupe_id = generate_id(scene_name)
            dupe_index = 1
            scene_id = dupe_id
            while scene_id in self._ledfx.config.scenes:
                scene_id = f"{dupe_id}-{dupe_index}"
                dupe_index = dupe_index + 1

            if scene_image is None:
                scene_image = "Wallpaper"

            if virtuals is None and not (isinstance(roles, dict) and roles):
                scene_snapshot = True

            scene_config = {
                "name": scene_name,
                "virtuals": {},
                "scene_image": scene_image,
                "scene_puturl": scene_puturl,
                "scene_tags": scene_tags,
                "scene_notes": scene_notes,
                "scene_payload": scene_payload,
                "scene_midiactivate": scene_midiactivate,
            }

        # handle virtuals
        # if not a snapshot replace with provided, or keep existing
        # if a snapshot grab current
        if not scene_snapshot:
            if virtuals is None:
                # preserve existing virtuals if none provided
                pass
            else:
                scene_config["virtuals"] = _sanitize_scene_entries(virtuals)
        else:
            # Force a snapshot of current virtual effects
            snapshot: dict[str, object] = {}
            scene_config["virtuals"] = snapshot
            for virtual in self._ledfx.virtuals.values():
                effect = {}
                if virtual.active_effect:
                    # prevent crash from trying to save copy / span transitions
                    # which appear active even when the virtual is not!!!
                    if not isinstance(virtual.active_effect, DummyEffect):
                        effect["type"] = virtual.active_effect.type
                        base_cfg = getattr(virtual, "base_effect_config", None)
                        effect["config"] = (
                            dict(base_cfg)
                            if isinstance(base_cfg, dict) and base_cfg
                            else virtual.active_effect.config.as_dict()
                        )
                    else:
                        _LOGGER.debug("Skipping DummyEffect for virtual %s", virtual.id)
                snapshot[virtual.id] = effect

        if has_roles:
            if isinstance(roles, dict) and roles:
                scene_config["roles"] = _sanitize_scene_entries(roles)
            else:
                scene_config.pop("roles", None)

        # Update the scene if it already exists, else create it
        try:
            scene = Scene.model_validate(scene_config)
        except ValidationError as err:
            return await self.validation_error(err)
        self._ledfx.config.scenes[scene_id] = scene

        self._ledfx.config_store.request_save()

        response = {
            "status": "success",
            "scene": {"id": scene_id, "config": scene},
        }
        return await self.bare_request_success(response)
