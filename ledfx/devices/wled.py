import asyncio
import logging
import threading
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from typing import ClassVar, Literal

from pydantic import Field
from typing_extensions import override

import ledfx.devices as device_api
from ledfx.configuration.plugin import TypedConfig
from ledfx.devices import NetworkedDevice
from ledfx.devices.ddp import DDPDevice
from ledfx.devices.e131 import E131Device
from ledfx.devices.native_packet import NativePacketDevice
from ledfx.devices.udp import UDPRealtimeDevice
from ledfx.events import DevicesUpdatedEvent
from ledfx.utils import WLED, wled_support_DDP

_LOGGER = logging.getLogger(__name__)


class WLEDDevice(NetworkedDevice):
    """
    Dedicated WLED device support
    This class fetches its config (px count, etc) from the WLED device
    at launch, and lets the user choose a sync mode to use.
    """

    # The settings setup_subdevice copies into the sender.
    OUTPUT_KEYS = ("sync_mode", "name", "ip_address", "pixel_count", "refresh_rate")

    class Config(NetworkedDevice.Config):
        sync_mode: Literal["DDP", "UDP", "E131"] = Field(
            "DDP",
            description="Streaming protocol to WLED device. Recommended: DDP for 0.13 or later. Use UDP for older versions.",
        )
        timeout: int = Field(
            1,
            description="Time between LedFx effect off and WLED effect activate",
            ge=0,
            le=255,
        )
        create_segments: bool = Field(
            False, description="Import WLED segments into LedFx"
        )
        icon_name: str = Field("wled", description="Icon for the device*")

    config = TypedConfig(Config)

    SYNC_MODES: ClassVar[dict[str, type[NativePacketDevice] | type[E131Device]]] = {
        "UDP": UDPRealtimeDevice,
        "DDP": DDPDevice,
        "E131": E131Device,
    }

    def __init__(self, ledfx, config):
        super().__init__(ledfx, config)
        self.device_lock = threading.RLock()
        self._destination = None
        self._online = False
        self._generation = 0
        self._requested = False
        self._retry_handle: asyncio.TimerHandle | None = None
        self.subdevice: NativePacketDevice | E131Device | None = None

        # moved DEVICE_CONFIGS class var to device_configs instance var as it is manipulated in seperate instances
        # see https://github.com/LedFx/LedFx/pull/237
        self.device_configs: dict[str, dict[str, object]] = {
            "UDP": {
                "name": None,
                "ip_address": None,
                "pixel_count": None,
                "port": 21324,
                "udp_packet_type": "DNRGB",
                "timeout": 1,
                "minimise_traffic": True,
            },
            "DDP": {
                "name": None,
                "port": 4048,
                "ip_address": None,
                "pixel_count": None,
                "destination_id": 1,
            },
            "E131": {
                "name": None,
                "ip_address": None,
                "pixel_count": None,
                "universe": 1,
                "universe_size": 510,
                "channel_offset": 0,
                "packet_priority": 100,
            },
        }

    @override
    def _output_lock(self) -> threading.RLock:
        return self.device_lock

    @override
    @contextmanager
    def _config_update_context(self, config: dict[str, object]) -> Iterator[None]:
        # Device.update_config releases this boundary before virtual callbacks.
        with self.device_lock, super()._config_update_context(config):
            yield

    def config_updated(self, config):
        with self.device_lock:
            if self.subdevice is None or self._output_changed():
                self.setup_subdevice()
                if (
                    self._requested
                    and self._destination is None
                    and getattr(self._ledfx.config, "auto_reconnect_devices", True)
                ):
                    self._schedule_wled_resolution()

    def setup_subdevice(self):
        with self.device_lock:
            device = self.SYNC_MODES[self.config.sync_mode]
            config = self.device_configs[self.config.sync_mode].copy()
            config["name"] = self.config.name
            config["ip_address"] = self.config.ip_address
            config["pixel_count"] = self.pixel_count
            config["refresh_rate"] = self.config.refresh_rate
            candidate = device(self._ledfx, device.Config.model_validate(config))
            if getattr(self, "_id", None) is not None:
                candidate._id = self._id
            candidate._destination = self._destination
            try:
                if self._requested and self._destination is not None:
                    candidate.activate()
            except Exception:
                candidate.deactivate()
                raise
            old = self.subdevice
            self.subdevice = candidate
            self._generation += 1
            self._built_settings = self._output_settings()
            if old is not None:
                old.deactivate()

    def _cancel_retry(self) -> None:
        handle = self._retry_handle
        self._retry_handle = None
        if handle is not None:
            loop = self._ledfx.loop
            if not loop.is_closed():
                loop.call_soon_threadsafe(handle.cancel)

    def _schedule_retry(
        self,
        address: str,
        generation: int,
        success_callback: Callable[[], object] | None = None,
    ) -> None:
        if not getattr(self._ledfx.config, "auto_reconnect_devices", True):
            return
        loop = self._ledfx.loop
        if loop.is_closed():
            return

        def _arm() -> None:
            with self.device_lock:
                if (
                    not self._requested
                    or generation != self._generation
                    or address != self.config.ip_address
                ):
                    return
                if self._retry_handle is not None:
                    self._retry_handle.cancel()
                self._retry_handle = loop.call_later(
                    NativePacketDevice.RETRY_INTERVAL_SECONDS,
                    lambda: (
                        loop.create_task(
                            self.resolve_address(success_callback=success_callback)
                        )
                        if self._requested
                        and generation == self._generation
                        and address == self.config.ip_address
                        else None
                    ),
                )

        loop.call_soon_threadsafe(_arm)

    def _schedule_wled_resolution(self) -> None:
        loop = self._ledfx.loop
        if not loop.is_closed():
            loop.call_soon_threadsafe(
                lambda: loop.create_task(self.resolve_address(success_callback=self.activate))
            )

    @override
    def is_activation_requested(self) -> bool:
        with self.device_lock:
            return self.is_active() or self._requested

    @override
    def is_online(self) -> bool:
        if self._destination is None:
            return False
        if self.subdevice is not None:
            return self._online and self.subdevice.is_online()
        return self._online

    def activate(self):
        with self.device_lock:
            self._requested = True
            if self.subdevice is None:
                self.setup_subdevice()
            elif self._destination is not None:
                self.subdevice.activate()
            super().activate()

    def deactivate(self):
        with self.device_lock:
            self._requested = False
            self._generation += 1
            self._cancel_retry()
            if self.subdevice is not None:
                self.subdevice.deactivate()
            super().deactivate()

    @override
    async def resolve_address(
        self, success_callback: Callable[[], object] | None = None
    ) -> None:
        with self.device_lock:
            address, generation = self.config.ip_address, self._generation
        try:
            destination = await device_api.resolve_destination(
                self._ledfx.loop, self._ledfx.thread_executor, address
            )
        except ValueError as error:
            with self.device_lock:
                if generation == self._generation and address == self.config.ip_address:
                    self._online = False
                    _LOGGER.warning("Device %s: %s", self.name, error)
                    if self._requested:
                        self._schedule_retry(address, generation, success_callback)
            return
        with self.device_lock:
            if generation != self._generation or address != self.config.ip_address:
                return
            self._cancel_retry()
            child = self.subdevice
            if child is not None:
                # Parent ownership precedes child ownership and its sender lock.
                with child.device_lock:
                    previous = child._destination
                    child._destination = destination
                    try:
                        if self._requested and (
                            previous != destination or child._sender is None
                        ):
                            child.activate()
                    except Exception:
                        child._destination = previous
                        raise
                    child._online = True
            self._destination = destination
            self._online = True
            if self._requested and not self.is_active():
                super().activate()
        if success_callback is not None:
            success_callback()

    async def probe_and_connect(self, timeout: float = 1.8) -> bool:
        """Resolve and actively probe the WLED HTTP endpoint to verify reachability."""
        with self.device_lock:
            address, generation = self.config.ip_address, self._generation
        try:
            destination = await device_api.resolve_destination(
                self._ledfx.loop, self._ledfx.thread_executor, address
            )
            if destination is None:
                raise ValueError(f"Could not resolve WLED address: {address}")
            await WLED._wled_request(
                "GET", destination, "json/info", timeout=timeout
            )
        except ValueError as error:
            should_notify = False
            with self.device_lock:
                if generation == self._generation and address == self.config.ip_address:
                    self._generation += 1
                    self._cancel_retry()
                    self._destination = None
                    self._online = False
                    self._requested = False
                    if self.subdevice is not None:
                        with self.subdevice.device_lock:
                            self.subdevice._online = False
                            if self.subdevice.is_active():
                                self.subdevice.deactivate()
                    if self.is_active():
                        super().deactivate()
                    should_notify = True
                    _LOGGER.warning("Device %s probe failed: %s", self.name, error)
            if should_notify:
                self._ledfx.events.fire_event(DevicesUpdatedEvent(self.id))
            return False

        with self.device_lock:
            if generation != self._generation or address != self.config.ip_address:
                return False
            self._cancel_retry()
            child = self.subdevice
            if child is not None:
                with child.device_lock:
                    previous = child._destination
                    child._destination = destination
                    try:
                        if self._requested and (
                            previous != destination or child._sender is None
                        ):
                            child.activate()
                    except Exception:
                        child._destination = previous
                        raise
                    child._online = True
            self._destination = destination
            self._online = True
            if self._requested and not self.is_active():
                super().activate()
        return True

    def flush(self, data):
        with self.device_lock:
            if self.subdevice is not None:
                self.subdevice.flush(data)

    async def add_postamble(self):
        _LOGGER.debug("Doing post creation things for WLED...")
        if self.config.create_segments or self._ledfx.config.create_segments:
            segments = await self.wled.get_segments()
            if not segments:
                return
            isMatrix = segments[0].get("stopY", 0) > 0
            if len(segments) > 1 or isMatrix:
                for seg in segments:
                    if seg["stop"] - seg["start"] > 0:
                        name = seg.get("n", f"Seg-{seg['id']}")
                        rows = seg.get("stopY", 1)
                        if not rows > 1:
                            self.sub_v(
                                name,
                                None,
                                [[seg["start"], rows * (seg["stop"] - 1)]],
                                rows,
                            )

    async def async_initialize(self):
        await super().async_initialize()
        if not self._destination:
            self.setup_subdevice()
            return
        self.wled = WLED(self._destination)
        try:
            wled_config = await self.wled.get_config()

            led_info = wled_config["leds"]
            wled_count = led_info["count"]
            wled_rgbmode = led_info["rgbw"]
            wled_build = wled_config["vid"]

            # Not the firmware name: the stored name is the user's choice.
            self._set_config_values(pixel_count=wled_count, rgbw_led=wled_rgbmode)

            # Currently *assuming* that this PR gets released in 0.13
            # https://github.com/Aircoookie/WLED/pull/1944
            if wled_support_DDP(wled_build):
                _LOGGER.info("WLED Build Supports Sync Setting API: %s", wled_build)
                await self.wled.get_sync_settings()
        except Exception as err:  # noqa: BLE001
            _LOGGER.warning(
                "Device %s: Failed to fetch WLED config from %s: %s",
                self.name,
                self._destination,
                err,
            )
            with self.device_lock:
                self._destination = None
                self._online = False
        finally:
            self.setup_subdevice()
        # self.wled.enable_realtime_gamma()
        # self.wled.set_inactivity_timeout(self.config.timeout)
        # self.wled.first_universe()
        # self.wled.first_dmx_address()
        # self.wled.multirgb_dmx_mode()

        # await self.wled.flush_sync_settings()
