import asyncio
import logging
import re
from collections.abc import Mapping

from zeroconf import IPVersion, ServiceStateChange, Zeroconf
from zeroconf.asyncio import (
    AsyncServiceBrowser,
    AsyncServiceInfo,
    AsyncZeroconf,
)

from ledfx.events import Event
from ledfx.utils import WLED, async_fire_and_forget

_LOGGER = logging.getLogger(__name__)


def _normalize_tube_key(value: str | None) -> str:
    """Normalize a WLED name, device ID, or .local hostname for fuzzy matching."""
    if not value:
        return ""
    cleaned = value.strip().lower()
    if cleaned.endswith(".local"):
        cleaned = cleaned[:-6]
    return re.sub(r"[^a-z0-9]+", "", cleaned)


def find_matching_wled_device(
    devices: Mapping[str, object],
    *,
    ip: str | None = None,
    hostname: str | None = None,
    wled_name: str | None = None,
) -> tuple[object | None, str]:
    """Match a discovered WLED service against existing WLED devices.

    Returns ``(device, status)`` where status is ``"matched"``, ``"ip_changed"``,
    or ``"new"`` (with ``device=None``).
    """
    clean_ip = (ip or "").strip().lower()
    clean_host = (hostname or "").strip().rstrip(".").lower()
    candidate_keys = {
        k
        for k in (
            _normalize_tube_key(wled_name),
            _normalize_tube_key(clean_host),
        )
        if k and k != "wled"
    }

    wled_devices = [
        dev for dev in devices.values() if getattr(dev, "type", None) == "wled"
    ]

    # Pass 1: exact configured IP / hostname / live destination match.
    for dev in wled_devices:
        cfg = getattr(dev, "config", None)
        cfg_ip = str(getattr(cfg, "ip_address", "") or "").strip().rstrip(".").lower()
        live_dest = str(getattr(dev, "_destination", "") or "").strip().lower()
        if (
            (clean_ip and (cfg_ip == clean_ip or live_dest == clean_ip))
            or (clean_host and cfg_ip == clean_host)
        ):
            return dev, "matched"

    # Pass 2: match by normalized device ID, configured name, or .local hostname.
    if candidate_keys:
        for dev in wled_devices:
            cfg = getattr(dev, "config", None)
            dev_id = str(getattr(dev, "id", "") or "")
            dev_name = str(getattr(cfg, "name", "") or "")
            cfg_ip = str(getattr(cfg, "ip_address", "") or "").strip().rstrip(".")
            dev_keys = {
                k
                for k in (
                    _normalize_tube_key(dev_id),
                    _normalize_tube_key(dev_name),
                    _normalize_tube_key(cfg_ip) if cfg_ip.lower().endswith(".local") else "",
                )
                if k and k != "wled"
            }
            if candidate_keys & dev_keys:
                return dev, "ip_changed"

    return None, "new"


async def heal_wled_device_address(
    ledfx: object, device: object, new_address: str
) -> bool:
    """Update a WLED device's ip_address in place, persist config, and probe it."""
    clean_addr = new_address.strip().rstrip(".")
    if not clean_addr:
        raise ValueError("Address cannot be empty")
    dev_id = str(getattr(device, "id", ""))
    update_fn = getattr(device, "update_config", None)
    if callable(update_fn):
        update_fn({"ip_address": clean_addr})

    config_store = getattr(ledfx, "config_store", None)
    if config_store is not None:
        entry = config_store.device_entry(dev_id)
        if entry is not None:
            cfg_obj = getattr(device, "config", None)
            as_dict = getattr(cfg_obj, "as_dict", None)
            if callable(as_dict):
                entry.config = as_dict()
        config_store.request_save()

    probe_fn = getattr(device, "probe_and_connect", None)
    if callable(probe_fn):
        return bool(await probe_fn())
    return bool(getattr(device, "is_online", lambda: False)())


class ZeroConfRunner:
    """
    Class responsible for handling zeroconf, WLED discovery and WLED device registration.

    Attributes:
        aiobrowser: The async service browser for zeroconf.
        aiozc: The async zeroconf instance.
        _ledfx: The ledfx instance.

    Methods:
        on_service_state_change: Callback function for service state change.
        async_on_service_state_change: Asynchronous function for handling WLED service state change.
        add_wled_device: Asynchronous function for adding/healing discovered WLED devices.
        scan_wled_devices: Active bounded mDNS scan returning discovered WLED devices.
        discover_wled_devices: Asynchronous function for discovering WLED devices.
        async_close: Asynchronous function for closing zeroconf listener.
    """

    def __init__(self, ledfx):
        self.aiobrowser = None
        self.aiozc = None
        self._closing: set[asyncio.Task[None]] = set()
        self._ledfx = ledfx

        def on_shutdown(e):
            async_fire_and_forget(self.async_close(), self._ledfx.loop)

        self._ledfx.events.add_listener(on_shutdown, Event.LEDFX_SHUTDOWN)

    def on_service_state_change(
        self,
        zeroconf: Zeroconf,
        service_type: str,
        name: str,
        state_change: ServiceStateChange,
    ):
        """
        Callback function for service state change.

        Args:
            zeroconf (Zeroconf): The zeroconf instance.
            service_type (str): The service type.
            name (str): The service name.
            state_change (ServiceStateChange): The state change event.
        """
        # Schedule the coroutine to be run on the event loop
        async_fire_and_forget(
            self.async_on_service_state_change(
                zeroconf=zeroconf,
                service_type=service_type,
                name=name,
                state_change=state_change,
            ),
            self._ledfx.loop,
        )

    async def async_on_service_state_change(
        self,
        zeroconf: Zeroconf,
        service_type: str,
        name: str,
        state_change: ServiceStateChange,
    ):
        """
        Asynchronous function for handling service state change.

        Args:
            zeroconf (Zeroconf): The zeroconf instance.
            service_type (str): The service type.
            name (str): The service name.
            state_change (ServiceStateChange): The state change event.
        """
        _LOGGER.debug(
            "Service %s of type %s state changed: %s",
            name,
            service_type,
            state_change,
        )
        if state_change is not ServiceStateChange.Added:
            return

        async_fire_and_forget(
            self.add_wled_device(zeroconf, service_type, name),
            self._ledfx.loop,
        )

    async def add_wled_device(
        self, zeroconf: Zeroconf, service_type: str, name: str
    ) -> None:
        """
        Asynchronous function for feeding discovered WLED devices to add_new_device,
        or healing an existing matching WLED device whose DHCP IP changed.

        Duplicate detection is handled within add_new_device and find_matching_wled_device.

        Args:
            zeroconf (Zeroconf): The zeroconf instance.
            service_type (str): The service type.
            name (str): The service name.
        """
        info = AsyncServiceInfo(service_type, name)
        # async_request returns False on timeout. An SRV record alone still sets
        # info.server, and add_new_device resolves that hostname itself.
        await info.async_request(zeroconf, 3000)
        if not info.server:
            return

        hostname = str(info.server).rstrip(".")
        addrs = info.parsed_addresses(IPVersion.V4Only)
        ip = addrs[0] if addrs else None
        _LOGGER.info("Found WLED device: %s (ip=%s)", hostname, ip)

        wled_name: str | None = None
        probe_target = ip or hostname
        try:
            wled_info = await WLED(probe_target)._read_json("json/info", timeout=1.5)
            if isinstance(wled_info, dict) and wled_info.get("name"):
                wled_name = str(wled_info["name"])
        except Exception:  # noqa: BLE001
            pass

        matched_dev, status = find_matching_wled_device(
            self._ledfx.devices,
            ip=ip,
            hostname=hostname,
            wled_name=wled_name,
        )
        if matched_dev is not None:
            is_online = bool(getattr(matched_dev, "is_online", lambda: False)())
            if status == "ip_changed" and not is_online:
                target_addr = ip or hostname
                _LOGGER.info(
                    "Auto-healing WLED device %s IP -> %s (mDNS %s)",
                    getattr(matched_dev, "name", getattr(matched_dev, "id", "")),
                    target_addr,
                    hostname,
                )
                try:
                    await heal_wled_device_address(
                        self._ledfx, matched_dev, target_addr
                    )
                except Exception as err:  # noqa: BLE001
                    _LOGGER.warning(
                        "Failed to auto-heal WLED device %s: %s",
                        getattr(matched_dev, "id", ""),
                        err,
                    )
                return
            if status == "matched" and not is_online:
                probe_fn = getattr(matched_dev, "probe_and_connect", None)
                if callable(probe_fn):
                    try:
                        await probe_fn()
                    except Exception:  # noqa: BLE001
                        pass
            return

        device_type = "wled"
        device_config = {"ip_address": hostname}

        def handle_exception(future):
            # Ignore exceptions, these will be raised when a device is found that already exists
            future.exception()

        async_fire_and_forget(
            self._ledfx.devices.add_new_device(device_type, device_config),
            loop=self._ledfx.loop,
            exc_handler=handle_exception,
        )

    async def scan_wled_devices(
        self, timeout: float = 2.5
    ) -> list[dict[str, object]]:
        """Run a bounded active mDNS scan for _wled._tcp.local. devices.

        Does not mutate config or add devices; returns rich metadata + match status
        against existing LedFx WLED devices so the UI can heal drifted IPs or add new tubes.
        """
        clamped_timeout = max(0.5, min(8.0, float(timeout)))
        found_services: dict[str, str] = {}

        def _on_change(
            zeroconf: Zeroconf,
            service_type: str,
            name: str,
            state_change: ServiceStateChange,
        ) -> None:
            if state_change in (
                ServiceStateChange.Added,
                ServiceStateChange.Updated,
            ):
                found_services[name] = service_type

        aiozc = AsyncZeroconf()
        browser: AsyncServiceBrowser | None = None
        resolved_entries: list[tuple[str, str | None]] = []
        try:
            browser = AsyncServiceBrowser(
                aiozc.zeroconf,
                ["_wled._tcp.local."],
                handlers=[_on_change],
            )
            await asyncio.sleep(clamped_timeout)

            service_items = list(found_services.items())
            if service_items:
                async def _resolve_one(
                    svc_name: str, svc_type: str
                ) -> tuple[str, str | None] | None:
                    info = AsyncServiceInfo(svc_type, svc_name)
                    await info.async_request(aiozc.zeroconf, 2000)
                    if not info.server:
                        return None
                    host = str(info.server).rstrip(".")
                    addrs = info.parsed_addresses(IPVersion.V4Only)
                    ip_addr = addrs[0] if addrs else None
                    return (host, ip_addr)

                resolved_raw = await asyncio.gather(
                    *(_resolve_one(n, t) for n, t in service_items),
                    return_exceptions=True,
                )
                seen_keys: set[str] = set()
                for item in resolved_raw:
                    if not isinstance(item, tuple):
                        continue
                    host, ip_addr = item
                    dedup_key = (ip_addr or host).lower()
                    if dedup_key in seen_keys:
                        continue
                    seen_keys.add(dedup_key)
                    resolved_entries.append((host, ip_addr))
        finally:
            await self._close(browser, aiozc)

        async def _enrich(host: str, ip_addr: str | None) -> dict[str, object]:
            target = ip_addr or host
            wled_name: str | None = None
            mac: str | None = None
            ver: str | None = None
            pixel_count: int | None = None
            rgbw_led: bool | None = None
            wifi_rssi: int | None = None
            reachable = False
            try:
                info_json = await WLED(target)._read_json("json/info", timeout=1.5)
                if isinstance(info_json, dict):
                    reachable = True
                    if info_json.get("name"):
                        wled_name = str(info_json["name"])
                    if info_json.get("mac"):
                        mac = str(info_json["mac"])
                    if info_json.get("ver"):
                        ver = str(info_json["ver"])
                    leds = info_json.get("leds")
                    if isinstance(leds, dict):
                        if leds.get("count") is not None:
                            pixel_count = int(leds["count"])
                        if leds.get("rgbw") is not None:
                            rgbw_led = bool(leds["rgbw"])
                    wifi = info_json.get("wifi")
                    if isinstance(wifi, dict) and wifi.get("rssi") is not None:
                        wifi_rssi = int(wifi["rssi"])
            except Exception:  # noqa: BLE001
                pass

            matched_dev, status = find_matching_wled_device(
                self._ledfx.devices,
                ip=ip_addr,
                hostname=host,
                wled_name=wled_name,
            )
            matched_id = str(getattr(matched_dev, "id", "")) if matched_dev else None
            matched_cfg = getattr(matched_dev, "config", None) if matched_dev else None
            matched_name = (
                str(getattr(matched_cfg, "name", "")) if matched_cfg else None
            )
            matched_ip = (
                str(getattr(matched_cfg, "ip_address", "")) if matched_cfg else None
            )
            matched_online = (
                bool(getattr(matched_dev, "is_online", lambda: False)())
                if matched_dev
                else None
            )
            return {
                "hostname": host,
                "ip": ip_addr,
                "reachable": reachable,
                "wled_name": wled_name or host.removesuffix(".local"),
                "mac": mac,
                "ver": ver,
                "pixel_count": pixel_count,
                "rgbw_led": rgbw_led,
                "wifi_rssi": wifi_rssi,
                "status": status,
                "matched_device_id": matched_id,
                "matched_device_name": matched_name,
                "matched_device_ip": matched_ip,
                "matched_device_online": matched_online,
            }

        results = list(
            await asyncio.gather(*(_enrich(h, ip) for h, ip in resolved_entries))
        )
        order = {"ip_changed": 0, "new": 1, "matched": 2}
        results.sort(
            key=lambda r: (
                order.get(str(r.get("status", "")), 9),
                str(r.get("wled_name", "")).lower(),
            )
        )
        return results

    async def discover_wled_devices(self) -> None:
        """
        Asynchronous function for discovering WLED devices.
        """
        previous = self.aiobrowser, self.aiozc
        self.aiozc = AsyncZeroconf()
        services = ["_wled._tcp.local."]
        _LOGGER.info("Browsing for WLED devices...")
        self.aiobrowser = AsyncServiceBrowser(
            self.aiozc.zeroconf,
            services,
            handlers=[self.on_service_state_change],
        )
        # Close the previous scan's instance, or its sockets and thread leak.
        # It is swapped out before the await so overlapping scans can't leak
        # one, and the close is its own task so cancelling this scan can't
        # cut it short.
        task = asyncio.ensure_future(self._close(*previous))
        self._closing.add(task)
        task.add_done_callback(self._closing.discard)
        await asyncio.shield(task)

    async def async_close(self) -> None:
        """
        Asynchronous function for closing zeroconf listener.
        """
        await self._close(self.aiobrowser, self.aiozc)
        if self._closing:
            await asyncio.gather(*self._closing, return_exceptions=True)

    @staticmethod
    async def _close(
        aiobrowser: AsyncServiceBrowser | None, aiozc: AsyncZeroconf | None
    ) -> None:
        if aiobrowser and aiozc:
            _LOGGER.debug("Closing zeroconf listener.")
            try:
                await aiobrowser.async_cancel()
            finally:
                await aiozc.async_close()
            _LOGGER.debug("Zeroconf closed.")
