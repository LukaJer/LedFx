from __future__ import annotations

import logging
from typing import TYPE_CHECKING

from aiohttp import web

from ledfx.api import RestEndpoint
from ledfx.utils import generate_id

if TYPE_CHECKING:
    from ledfx.core import LedFxCore

_LOGGER = logging.getLogger(__name__)


def resolve_target_virtual_ids(
    ledfx: LedFxCore,
    *,
    virtual_ids: object = None,
    layout_id: object = None,
    target: object = None,
) -> list[str]:
    """Resolve overlay target virtuals from explicit IDs, layout ID, or all."""
    if isinstance(virtual_ids, list) and virtual_ids:
        return [
            str(vid)
            for vid in virtual_ids
            if isinstance(vid, str) and ledfx.virtuals.get(vid) is not None
        ]
    if isinstance(layout_id, str) and layout_id.strip():
        raw_lid = layout_id.strip()
        if raw_lid == "__rig__":
            ls = getattr(ledfx, "live_state", None)
            if ls is not None and hasattr(ls, "_resolve_scope_virtual_ids"):
                return list(ls._resolve_scope_virtual_ids("__rig__", include_inactive=False))
            return []
        lid = generate_id(raw_lid)
        profile = ledfx.config.layout_profiles.get(lid)
        if profile is not None:
            return [
                vid
                for vid in profile.virtuals
                if ledfx.virtuals.get(vid) is not None
            ]
        return []
    if target == "all_active":
        return [vid for vid, v in ledfx.virtuals.items() if v.active]
    return list(ledfx.virtuals.keys())


class OverlaysEndpoint(RestEndpoint):
    """List active named overlays across all virtuals."""

    ENDPOINT_PATH = "/api/overlays"

    async def get(self) -> web.Response:
        per_virtual: dict[str, list[dict[str, object]]] = {}
        by_id: dict[str, dict[str, object]] = {}
        for vid, virtual in self._ledfx.virtuals.items():
            items = virtual.list_overlays()
            if items:
                per_virtual[vid] = items
                for item in items:
                    oid = str(item.get("overlay_id") or "")
                    if not oid:
                        continue
                    entry = by_id.setdefault(
                        oid,
                        {
                            **item,
                            "virtual_ids": [],
                        },
                    )
                    vlist = entry.get("virtual_ids")
                    if isinstance(vlist, list) and vid not in vlist:
                        vlist.append(vid)
        return await self.bare_request_success(
            {"status": "success", "overlays": per_virtual, "by_id": by_id}
        )
