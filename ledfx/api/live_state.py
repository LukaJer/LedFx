from __future__ import annotations

import logging
from json import JSONDecodeError

from aiohttp import web

from ledfx.api import RestEndpoint

_LOGGER = logging.getLogger(__name__)


class LiveStateEndpoint(RestEndpoint):
    """GET / PATCH / PUT /api/live_state — Backend LivePerformanceManager state."""

    ENDPOINT_PATH = "/api/live_state"

    async def get(self) -> web.Response:
        mgr = getattr(self._ledfx, "live_state", None)
        if mgr is None:
            return await self.invalid_request("LivePerformanceManager not initialized")
        return await self.bare_request_success(
            {"status": "success", "live_state": mgr.snapshot()}
        )

    async def patch(self, request: web.Request) -> web.Response:
        mgr = getattr(self._ledfx, "live_state", None)
        if mgr is None:
            return await self.invalid_request("LivePerformanceManager not initialized")
        try:
            data = await request.json()
        except JSONDecodeError:
            return await self.json_decode_error()
        if not isinstance(data, dict):
            return await self.invalid_request("JSON body must be an object")
        patch_raw = data.get("live_state", data)
        if not isinstance(patch_raw, dict):
            return await self.invalid_request('"live_state" must be an object')
        try:
            snapshot = await mgr.patch_state(patch_raw)
        except ValueError as exc:
            return await self.invalid_request(str(exc))
        return await self.bare_request_success(
            {"status": "success", "live_state": snapshot}
        )

    async def put(self, request: web.Request) -> web.Response:
        return await self.patch(request)
