"""WLED firmware inspection, safe high-value settings write, and reboot endpoint."""

from __future__ import annotations

from json import JSONDecodeError

from aiohttp import web

from ledfx.api import RestEndpoint
from ledfx.devices.wled import WLEDDevice


class WledInfoEndpoint(RestEndpoint):
    """REST endpoint for WLED /json/info + /json/cfg diagnostics and safe firmware writes."""

    ENDPOINT_PATH = "/api/devices/{device_id}/wled_info"

    async def get(self, device_id: str) -> web.Response:
        device = self._ledfx.devices.get(device_id)
        if device is None:
            return await self.invalid_request(
                f"Device with ID {device_id} not found"
            )
        if not isinstance(device, WLEDDevice):
            return await self.invalid_request(
                f"Device {device_id} is not a WLED device"
            )
        info = await device.inspect_wled_settings()
        return await self.request_success(data=info)

    async def put(self, device_id: str, request: web.Request) -> web.Response:
        device = self._ledfx.devices.get(device_id)
        if device is None:
            return await self.invalid_request(
                f"Device with ID {device_id} not found"
            )
        if not isinstance(device, WLEDDevice):
            return await self.invalid_request(
                f"Device {device_id} is not a WLED device"
            )
        try:
            body = await request.json()
        except JSONDecodeError:
            return await self.json_decode_error()
        if not isinstance(body, dict):
            return await self.invalid_request("Request body must be a JSON object")
        settings = body.get("settings", body)
        if not isinstance(settings, dict):
            return await self.invalid_request("'settings' must be a JSON object")
        try:
            result = await device.apply_wled_settings(settings)
        except ValueError as err:
            return await self.invalid_request(str(err))
        return await self.request_success(data=result)

    async def post(self, device_id: str, request: web.Request) -> web.Response:
        device = self._ledfx.devices.get(device_id)
        if device is None:
            return await self.invalid_request(
                f"Device with ID {device_id} not found"
            )
        if not isinstance(device, WLEDDevice):
            return await self.invalid_request(
                f"Device {device_id} is not a WLED device"
            )
        try:
            body = await request.json()
        except JSONDecodeError:
            return await self.json_decode_error()
        if not isinstance(body, dict):
            return await self.invalid_request("Request body must be a JSON object")
        action = str(body.get("action", "")).strip().lower()
        if action == "reboot":
            try:
                result = await device.reboot_wled()
            except ValueError as err:
                return await self.invalid_request(str(err))
            return await self.request_success(data=result)
        if action == "provision_tube":
            raw_name = body.get("device_name")
            raw_mdns = body.get("mdns_name")
            raw_ma = body.get("max_current_ma", 0)
            if isinstance(raw_ma, bool) or not isinstance(raw_ma, (int, float)):
                return await self.invalid_request(
                    "max_current_ma must be an integer 0..65000"
                )
            try:
                result = await device.provision_fresh_tube(
                    device_name=str(raw_name) if raw_name is not None else None,
                    mdns_name=str(raw_mdns) if raw_mdns is not None else None,
                    max_current_ma=int(raw_ma),
                )
            except ValueError as err:
                return await self.invalid_request(str(err))
            return await self.request_success(data=result)
        return await self.invalid_request(
            f"Unsupported action {action!r}; expected 'reboot' or 'provision_tube'"
        )
