"""REST endpoint for atomic Multi-Zone Cues (/api/cues)."""

from __future__ import annotations

import logging
from json import JSONDecodeError

from aiohttp import web
from pydantic import ValidationError

from ledfx.api import RestEndpoint
from ledfx.configuration.models import SetupCue
from ledfx.errors import ensure_writable
from ledfx.utils import generate_id

_LOGGER = logging.getLogger(__name__)


class CuesEndpoint(RestEndpoint):
    """REST endpoint for managing and firing atomic Multi-Zone Cues."""

    ENDPOINT_PATH = "/api/cues"

    async def get(self) -> web.Response:
        cues = {
            cid: cue.model_dump(mode="json")
            for cid, cue in self._ledfx.config.setup_cues.items()
        }
        live_state = getattr(self._ledfx, "live_state", None)
        return await self.bare_request_success(
            {
                "status": "success",
                "active_cue_id": (
                    live_state.active_cue_id if live_state is not None else ""
                ),
                "cues": cues,
            }
        )

    async def post(self, request: web.Request) -> web.Response:
        """Create or update a SetupCue."""
        ensure_writable(self._ledfx)
        try:
            data = await request.json()
        except JSONDecodeError:
            return await self.json_decode_error()
        if not isinstance(data, dict):
            return await self.invalid_request("Request body must be a JSON object")

        raw_name = data.get("name")
        if not isinstance(raw_name, str) or not raw_name.strip():
            return await self.invalid_request('Required attribute "name" was not provided')

        raw_id = data.get("id")
        if isinstance(raw_id, str) and raw_id.strip():
            cue_id = generate_id(raw_id)
        else:
            base_id = generate_id(raw_name)
            cue_id = base_id
            if cue_id:
                idx = 2
                while cue_id in self._ledfx.config.setup_cues:
                    cue_id = f"{base_id}-{idx}"
                    idx += 1
        if not cue_id:
            return await self.invalid_request("Cue name produced an empty ID")

        payload = {
            "name": raw_name.strip(),
            "setup_id": str(data.get("setup_id") or "").strip(),
            "tags": str(data.get("tags") or "").strip(),
            "notes": str(data.get("notes") or "").strip(),
            "zone_scenes": data.get("zone_scenes", {}),
            "palette": str(data.get("palette") or "").strip(),
            "hue_shift": data.get("hue_shift", None),
            "sync_overrides": data.get("sync_overrides", {}),
        }
        try:
            cue = SetupCue.model_validate(payload)
        except ValidationError as err:
            return await self.validation_error(err)

        self._ledfx.config.setup_cues[cue_id] = cue
        self._ledfx.config_store.request_save()
        _LOGGER.info("Saved Multi-Zone Cue %s (%s)", cue_id, cue.name)
        return await self.bare_request_success(
            {
                "status": "success",
                "cue": {"id": cue_id, **cue.model_dump(mode="json")},
            }
        )

    async def put(self, request: web.Request) -> web.Response:
        """Fire a saved Multi-Zone Cue atomically."""
        ensure_writable(self._ledfx)
        try:
            data = await request.json()
        except JSONDecodeError:
            return await self.json_decode_error()
        if not isinstance(data, dict):
            return await self.invalid_request("Request body must be a JSON object")

        action = str(data.get("action") or "activate").strip().lower()
        if action != "activate":
            return await self.invalid_request(
                f"Unknown action '{action}'; expected 'activate'"
            )

        raw_id = data.get("id")
        if not isinstance(raw_id, str) or not raw_id.strip():
            return await self.invalid_request('Required attribute "id" was not provided')

        live_state = getattr(self._ledfx, "live_state", None)
        if live_state is None:
            return await self.invalid_request("LivePerformanceManager is unavailable")

        try:
            snap = await live_state.activate_cue_atomic(raw_id.strip())
        except ValueError as err:
            return await self.invalid_request(str(err))

        return await self.bare_request_success(
            {
                "status": "success",
                "active_cue_id": live_state.active_cue_id,
                "state": snap,
            }
        )

    async def delete(self, request: web.Request) -> web.Response:
        """Delete a saved Multi-Zone Cue."""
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

        cue_id = (
            raw_id.strip()
            if raw_id.strip() in self._ledfx.config.setup_cues
            else generate_id(raw_id)
        )
        if cue_id not in self._ledfx.config.setup_cues:
            return await self.invalid_request(f"Cue '{raw_id}' not found")

        del self._ledfx.config.setup_cues[cue_id]
        live_state = getattr(self._ledfx, "live_state", None)
        if live_state is not None and live_state.active_cue_id == cue_id:
            live_state.active_cue_id = ""
            live_state.broadcast()
        self._ledfx.config_store.request_save()
        return await self.bare_request_success(
            {
                "status": "success",
                "deleted": cue_id,
            }
        )
