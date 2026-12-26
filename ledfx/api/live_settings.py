from __future__ import annotations

import logging
import math
from json import JSONDecodeError
from typing import TYPE_CHECKING

from aiohttp import web
from pydantic import ValidationError

from ledfx.api import RestEndpoint
from ledfx.configuration.models import LiveSettingsConfig
from ledfx.errors import ensure_writable

if TYPE_CHECKING:
    from ledfx.core import LedFxCore

_LOGGER = logging.getLogger(__name__)


def _contains_non_finite(val: object) -> bool:
    if isinstance(val, float):
        return not math.isfinite(val)
    if isinstance(val, dict):
        return any(_contains_non_finite(v) for v in val.values())
    if isinstance(val, list):
        return any(_contains_non_finite(v) for v in val)
    return False


class LiveSettingsEndpoint(RestEndpoint):
    """REST API for persisted DJ Live Settings in config.json."""

    ENDPOINT_PATH = "/api/live_settings"

    def __init__(self, ledfx: LedFxCore) -> None:
        super().__init__(ledfx)

    def _current_dict(self) -> dict[str, object]:
        cfg = getattr(self._ledfx.config, "live_settings", None)
        if isinstance(cfg, LiveSettingsConfig):
            return cfg.model_dump()
        return LiveSettingsConfig().model_dump()

    async def get(self) -> web.Response:
        return await self.bare_request_success(
            {"status": "success", "live_settings": self._current_dict()}
        )

    async def put(self, request: web.Request) -> web.Response:
        ensure_writable(self._ledfx)
        try:
            data = await request.json()
        except JSONDecodeError:
            return await self.json_decode_error()
        if not isinstance(data, dict):
            return await self.invalid_request("JSON body must be an object")

        patch_raw = data.get("live_settings", data)
        if not isinstance(patch_raw, dict):
            return await self.invalid_request(
                '"live_settings" must be an object'
            )

        merged = self._current_dict()
        for k, v in patch_raw.items():
            if k == "sceneTriggers" and isinstance(v, dict):
                clean_triggers: dict[str, dict[str, str]] = {}
                for zone_id, entry in v.items():
                    if not isinstance(zone_id, str) or not isinstance(
                        entry, dict
                    ):
                        continue
                    clean_triggers[zone_id] = {
                        "breakScene": str(entry.get("breakScene") or ""),
                        "dropScene": str(entry.get("dropScene") or ""),
                        "hitScene": str(entry.get("hitScene") or ""),
                    }
                merged["sceneTriggers"] = clean_triggers
            elif k == "hitSettings" and isinstance(v, dict):
                if _contains_non_finite(v):
                    return await self.invalid_request(
                        "hitSettings must not contain NaN or Infinity"
                    )
                clean_hits: dict[str, dict[str, object]] = {}
                for zone_id, entry in v.items():
                    if isinstance(zone_id, str) and isinstance(entry, dict):
                        clean_hits[zone_id] = {
                            str(ek): ev
                            for ek, ev in entry.items()
                            if isinstance(ek, str)
                        }
                merged["hitSettings"] = clean_hits
            elif k == "hitSync" and isinstance(v, dict):
                clean_sync: dict[str, bool] = {}
                for zone_id, val in v.items():
                    if not isinstance(zone_id, str):
                        continue
                    if not isinstance(val, bool):
                        return await self.invalid_request(
                            f"hitSync[{zone_id!r}] must be a boolean"
                        )
                    clean_sync[zone_id] = val
                merged["hitSync"] = clean_sync
            elif k in LiveSettingsConfig.model_fields:
                merged[k] = v

        try:
            validated = LiveSettingsConfig.model_validate(merged)
        except ValidationError as exc:
            return await self.invalid_request(str(exc))

        self._ledfx.config.live_settings = validated
        self._ledfx.config_store.request_save()
        live_state = getattr(self._ledfx, "live_state", None)
        if live_state is not None:
            sync_fn = getattr(live_state, "sync_from_live_settings", None)
            if callable(sync_fn):
                sync_fn(broadcast=True)
        _LOGGER.debug("Saved live_settings to config.json")
        return await self.bare_request_success(
            {"status": "success", "live_settings": validated.model_dump()}
        )

    async def post(self, request: web.Request) -> web.Response:
        return await self.put(request)
