"""Active WLED mDNS discovery, IP-heal, and 1-click add/provision endpoint."""

from __future__ import annotations

import asyncio
import logging
from json import JSONDecodeError

from aiohttp import web

from ledfx.api import RestEndpoint
from ledfx.devices.wled import WLEDDevice
from ledfx.mdns_manager import heal_wled_device_address

_LOGGER = logging.getLogger(__name__)


class WledDiscoverEndpoint(RestEndpoint):
    """REST endpoint for scanning WLED tubes via mDNS, healing changed IPs, and adding new tubes."""

    ENDPOINT_PATH = "/api/wled/discover"

    async def get(self, request: web.Request) -> web.Response:
        raw_timeout = request.query.get("timeout", "2.5")
        try:
            timeout = float(raw_timeout)
        except ValueError:
            timeout = 2.5

        try:
            devices = await self._ledfx.zeroconf.scan_wled_devices(timeout=timeout)
        except Exception as err:  # noqa: BLE001
            _LOGGER.warning("WLED mDNS scan failed: %s", err)
            return await self.internal_error(f"WLED mDNS scan failed: {err}")

        return await self.request_success(
            data={
                "devices": devices,
                "scan_on_startup": bool(
                    getattr(self._ledfx.config, "scan_on_startup", False)
                ),
            }
        )

    async def post(self, request: web.Request) -> web.Response:
        try:
            body = await request.json()
        except JSONDecodeError:
            return await self.json_decode_error()
        if not isinstance(body, dict):
            return await self.invalid_request("Request body must be a JSON object")

        action = str(body.get("action", "")).strip().lower()

        if action == "heal":
            device_id = str(body.get("device_id", "")).strip()
            address = str(body.get("address", "")).strip()
            if not device_id or not address:
                return await self.invalid_request(
                    "Both 'device_id' and 'address' are required for action='heal'"
                )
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
                online = await heal_wled_device_address(self._ledfx, device, address)
            except ValueError as err:
                return await self.invalid_request(str(err))
            return await self.request_success(
                data={
                    "device_id": device_id,
                    "ip_address": device.config.ip_address,
                    "online": online,
                }
            )

        if action == "heal_all":
            raw_items = body.get("items")
            if not isinstance(raw_items, list) or not raw_items:
                return await self.invalid_request(
                    "'items' must be a non-empty list of {device_id, address}"
                )

            async def _heal_one(item: object) -> dict[str, object]:
                if not isinstance(item, dict):
                    return {"ok": False, "error": "Invalid item"}
                did = str(item.get("device_id", "")).strip()
                addr = str(item.get("address", "")).strip()
                dev = self._ledfx.devices.get(did)
                if dev is None or not isinstance(dev, WLEDDevice) or not addr:
                    return {
                        "device_id": did,
                        "ok": False,
                        "error": "Device not found or invalid address",
                    }
                try:
                    online = await heal_wled_device_address(self._ledfx, dev, addr)
                    return {
                        "device_id": did,
                        "ip_address": dev.config.ip_address,
                        "online": online,
                        "ok": True,
                    }
                except ValueError as err:
                    return {"device_id": did, "ok": False, "error": str(err)}

            results = list(await asyncio.gather(*(_heal_one(it) for it in raw_items)))
            return await self.request_success(data={"results": results})

        if action == "add":
            address = str(body.get("address", "")).strip()
            if not address:
                return await self.invalid_request(
                    "'address' is required for action='add'"
                )
            device_config: dict[str, object] = {"ip_address": address}
            raw_name = body.get("name")
            if isinstance(raw_name, str):
                cleaned_name = raw_name.strip()
                if cleaned_name and cleaned_name.lower() != "wled":
                    device_config["name"] = cleaned_name
            try:
                device = await self._ledfx.devices.add_new_device(
                    "wled", device_config
                )
            except ValueError as err:
                return await self.invalid_request(str(err))

            provisioned = False
            provision_error: str | None = None
            if bool(body.get("provision", False)) and isinstance(device, WLEDDevice):
                try:
                    await device.provision_fresh_tube(
                        device_name=device.config.name,
                        mdns_name=body.get("mdns_name")
                        if isinstance(body.get("mdns_name"), str)
                        else None,
                    )
                    provisioned = True
                except ValueError as err:
                    provision_error = str(err)
                    _LOGGER.warning(
                        "Added WLED device %s but provisioning failed: %s",
                        device.id,
                        err,
                    )

            return await self.request_success(
                data={
                    "device_id": device.id,
                    "name": device.config.name,
                    "ip_address": device.config.ip_address,
                    "online": device.is_online(),
                    "provisioned": provisioned,
                    "provision_error": provision_error,
                }
            )

        return await self.invalid_request(
            f"Unsupported action {action!r}; expected 'heal', 'heal_all', or 'add'"
        )
