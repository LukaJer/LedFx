from __future__ import annotations

import logging
from json import JSONDecodeError

from aiohttp import web

from ledfx.api import RestEndpoint

_LOGGER = logging.getLogger(__name__)


class LiveStateActionEndpoint(RestEndpoint):
    """POST /api/live_state/action — Atomic live performance commands."""

    ENDPOINT_PATH = "/api/live_state/action"

    async def post(self, request: web.Request) -> web.Response:
        mgr = getattr(self._ledfx, "live_state", None)
        if mgr is None:
            return await self.invalid_request("LivePerformanceManager not initialized")
        try:
            data = await request.json()
        except JSONDecodeError:
            return await self.json_decode_error()
        if not isinstance(data, dict):
            return await self.invalid_request("JSON body must be an object")
        action = data.get("action")
        if not isinstance(action, str) or not action.strip():
            return await self.invalid_request(
                'Required attribute "action" was not provided'
            )
        try:
            snapshot = await mgr.handle_action(action, data)
        except ValueError as exc:
            return await self.invalid_request(str(exc))
        return await self.bare_request_success(
            {"status": "success", "action": action, "live_state": snapshot}
        )
