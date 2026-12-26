from __future__ import annotations

import logging
import math
from json import JSONDecodeError

from aiohttp import web

from ledfx.api import RestEndpoint
from ledfx.api.overlays import resolve_target_virtual_ids
from ledfx.effects.overlays import create_overlay

_LOGGER = logging.getLogger(__name__)


class OverlayItemEndpoint(RestEndpoint):
    """Create, update, or release a named persistent overlay."""

    ENDPOINT_PATH = "/api/overlays/{overlay_id}"

    async def put(self, overlay_id: str, request: web.Request) -> web.Response:
        oid = str(overlay_id or "").strip()
        if not oid:
            return await self.invalid_request("overlay_id is required")
        try:
            data = await request.json()
        except JSONDecodeError:
            return await self.json_decode_error()
        if not isinstance(data, dict):
            return await self.invalid_request("JSON body must be an object")

        overlay_type = str(data.get("type") or "").strip()
        if not overlay_type:
            return await self.invalid_request(
                'Required attribute "type" was not provided'
            )
        params = data.get("params")
        if params is None:
            params = {
                k: v
                for k, v in data.items()
                if k
                not in {
                    "type",
                    "virtual_ids",
                    "layout_id",
                    "target",
                    "z_order",
                    "blend_mode",
                    "params",
                }
            }
        elif not isinstance(params, dict):
            return await self.invalid_request('"params" must be an object')

        z_order_raw = data.get("z_order")
        z_order = (
            max(0, min(95, int(z_order_raw)))
            if isinstance(z_order_raw, int) and not isinstance(z_order_raw, bool)
            else None
        )
        blend_mode_raw = data.get("blend_mode")
        blend_mode = str(blend_mode_raw) if isinstance(blend_mode_raw, str) else None

        target_vids = resolve_target_virtual_ids(
            self._ledfx,
            virtual_ids=data.get("virtual_ids"),
            layout_id=data.get("layout_id"),
            target=data.get("target"),
        )
        try:
            probe = create_overlay(
                overlay_type,
                oid,
                params,
                z_order=z_order,
                blend_mode=blend_mode,
            )
        except ValueError as exc:
            return await self.invalid_request(str(exc))

        applied: list[str] = []
        for vid in target_vids:
            virtual = self._ledfx.virtuals.get(vid)
            if virtual is None:
                continue
            layer = create_overlay(
                overlay_type,
                oid,
                params,
                z_order=z_order,
                blend_mode=blend_mode,
            )
            if virtual.set_overlay(layer):
                applied.append(vid)

        return await self.bare_request_success(
            {
                "status": "success",
                "overlay_id": oid,
                "overlay": probe.to_dict(),
                "virtual_ids": applied,
            }
        )

    async def delete(self, overlay_id: str, request: web.Request) -> web.Response:
        oid = str(overlay_id or "").strip()
        if not oid:
            return await self.invalid_request("overlay_id is required")

        fade_raw = request.query.get("fade_ms")
        fade_ms: float | None = None
        if fade_raw is not None and fade_raw != "":
            try:
                fade_val = float(fade_raw)
            except ValueError:
                return await self.invalid_request("fade_ms must be a number")
            if not math.isfinite(fade_val):
                return await self.invalid_request("fade_ms must be finite")
            fade_ms = max(0.0, fade_val)

        layout_id = request.query.get("layout_id")
        vids_param = request.query.get("virtual_ids")
        vids_list = (
            [v.strip() for v in vids_param.split(",") if v.strip()]
            if vids_param
            else None
        )
        target_vids = resolve_target_virtual_ids(
            self._ledfx,
            virtual_ids=vids_list,
            layout_id=layout_id,
            target="all",
        )
        released: list[str] = []
        for vid in target_vids:
            virtual = self._ledfx.virtuals.get(vid)
            if virtual is not None and virtual.release_overlay(oid, fade_ms=fade_ms):
                released.append(vid)

        return await self.bare_request_success(
            {
                "status": "success",
                "overlay_id": oid,
                "released": released,
            }
        )
