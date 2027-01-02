import asyncio
import logging
import math
import re
import threading
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from typing import ClassVar, Literal

import numpy as np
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
        rgbw_led: bool = Field(
            False,
            description="Whether the WLED strip has a dedicated white LED channel (SK6812 RGBW)",
        )
        white_mode: Literal["None", "Zero", "Accurate", "Brighter", "Dual"] = Field(
            "None",
            description="RGBW white-channel extraction mode for DDP (None = 3-byte RGB 0x0B; others emit 4-byte RGBW 0x1B)",
        )
        white_gain: float = Field(
            1.0,
            ge=0.0,
            le=1.0,
            description="Scale factor applied to extracted W channel when white_mode != None",
        )
        white_tint: Literal["neutral", "warm_3000k", "cool_6000k"] = Field(
            "neutral",
            description="White LED temperature compensation for Accurate/Dual RGB subtraction",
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
        self._resolving = False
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

    def _subdevice_conditioning_patch(self, sync_mode: str) -> dict[str, object]:
        patch: dict[str, object] = {
            "output_gamma": self.config.output_gamma,
            "black_crush": self.config.black_crush,
            "temporal_dither": self.config.temporal_dither,
        }
        if sync_mode == "DDP":
            patch["white_mode"] = self.config.white_mode
            patch["white_gain"] = self.config.white_gain
            patch["white_tint"] = self.config.white_tint
        return patch

    def _sync_subdevice_conditioning(self) -> None:
        child = self.subdevice
        if child is None:
            return
        patch = self._subdevice_conditioning_patch(self.config.sync_mode)
        with child.device_lock, child.lock:
            old_cfg = child._config
            merged = old_cfg.as_dict() | patch
            validated = type(child).config_model().model_validate(merged)
            child._config = validated
            try:
                child.config_updated(validated)
            except Exception:
                child._config = old_cfg
                raise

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
            else:
                self._sync_subdevice_conditioning()

    def setup_subdevice(self):
        with self.device_lock:
            device = self.SYNC_MODES[self.config.sync_mode]
            config = self.device_configs[self.config.sync_mode].copy()
            config["name"] = self.config.name
            config["ip_address"] = self.config.ip_address
            config["pixel_count"] = self.pixel_count
            config["refresh_rate"] = self.config.refresh_rate
            config.update(self._subdevice_conditioning_patch(self.config.sync_mode))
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

    @property
    @override
    def online(self) -> bool:
        return self.is_online()

    @override
    def get_health(self) -> dict[str, object]:
        base = super().get_health()
        sub = self.subdevice
        if sub is None:
            return base
        sub_h = sub.get_health()
        online = bool(self.is_online())
        reason = None if online else (sub_h.get("offline_reason") or base.get("offline_reason"))
        offline_since = (
            None
            if online
            else (base.get("offline_since") or sub_h.get("offline_since"))
        )
        offline_age = (
            None
            if online
            else (base.get("offline_age_s") if base.get("offline_age_s") is not None else sub_h.get("offline_age_s"))
        )
        return {
            "fps": sub_h.get("fps", 0.0),
            "target_fps": int(self.config.refresh_rate),
            "dropped_frames": sub_h.get("dropped_frames", 0),
            "last_packet_at": sub_h.get("last_packet_at"),
            "last_packet_age_s": sub_h.get("last_packet_age_s"),
            "offline_reason": reason,
            "offline_since": offline_since,
            "offline_age_s": offline_age,
        }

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
            if self._resolving:
                return
            self._resolving = True
            address, generation = self.config.ip_address, self._generation
        try:
            try:
                destination = await device_api.resolve_destination(
                    self._ledfx.loop, self._ledfx.thread_executor, address
                )
                if destination is None:
                    raise ValueError(f"Could not resolve WLED address: {address}")
                # Actively probe WLED HTTP so raw-IP devices on the LAN are never
                # marked online without actually responding.
                await WLED._wled_request(
                    "GET", destination, "json/info", timeout=1.8
                )
            except ValueError as error:
                should_notify = False
                with self.device_lock:
                    if (
                        generation == self._generation
                        and address == self.config.ip_address
                    ):
                        was_online = self._online
                        self._destination = None
                        self._online = False
                        self.mark_offline(str(error))
                        if self.subdevice is not None:
                            with self.subdevice.device_lock:
                                self.subdevice._online = False
                        should_notify = was_online
                        _LOGGER.warning("Device %s: %s", self.name, error)
                        if self._requested:
                            self._schedule_retry(address, generation, success_callback)
                if should_notify:
                    self._ledfx.events.fire_event(DevicesUpdatedEvent(self.id))
                return
            should_notify = False
            activated_here = False
            with self.device_lock:
                if generation != self._generation or address != self.config.ip_address:
                    return
                self._cancel_retry()
                was_online = self._online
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
                self.mark_online()
                should_notify = not was_online
                if self._requested and not self.is_active():
                    super().activate()
                    activated_here = True
            if should_notify:
                self._ledfx.events.fire_event(DevicesUpdatedEvent(self.id))
        finally:
            with self.device_lock:
                self._resolving = False
        if success_callback is not None and not activated_here:
            success_callback()

    async def probe_and_connect(self, timeout: float = 1.8) -> bool:
        """Resolve and actively probe the WLED HTTP endpoint to verify reachability."""
        with self.device_lock:
            # Advance generation so any concurrent resolve_address() task yields to this probe.
            self._generation += 1
            self._cancel_retry()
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
                    self._cancel_retry()
                    was_online = self._online
                    self._destination = None
                    self._online = False
                    self.mark_offline(str(error))
                    if self.subdevice is not None:
                        with self.subdevice.device_lock:
                            self.subdevice._online = False
                            if self.subdevice.is_active():
                                self.subdevice.deactivate()
                    if self.is_active():
                        super().deactivate()
                    if self._requested:
                        self._schedule_retry(address, generation)
                    should_notify = was_online or True
                    _LOGGER.warning("Device %s probe failed: %s", self.name, error)
            if should_notify:
                self._ledfx.events.fire_event(DevicesUpdatedEvent(self.id))
            return False

        should_notify = False
        with self.device_lock:
            if generation != self._generation or address != self.config.ip_address:
                return False
            self._cancel_retry()
            was_online = self._online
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
            self.mark_online()
            should_notify = not was_online
            if self._requested and not self.is_active():
                super().activate()
        if should_notify:
            self._ledfx.events.fire_event(DevicesUpdatedEvent(self.id))
        return True

    async def inspect_wled_settings(self, timeout: float = 2.0) -> dict[str, object]:
        """Read-only fetch of WLED /json/info and /json/cfg for gamma, RGBW, power & live diagnostics."""
        with self.device_lock:
            destination = self._destination
            address = self.config.ip_address
            ledfx_gamma = float(self.config.output_gamma)
            ledfx_white_mode = str(self.config.white_mode)
            sync_mode = str(self.config.sync_mode)

        if not destination:
            try:
                destination = await device_api.resolve_destination(
                    self._ledfx.loop, self._ledfx.thread_executor, address
                )
            except ValueError as err:
                return {
                    "online": False,
                    "ip": None,
                    "error": str(err),
                }

        wled = WLED(destination)
        try:
            info = await wled._read_json("json/info", timeout=timeout)
            cfg = await wled._read_json("json/cfg", timeout=timeout)
        except ValueError as err:
            return {
                "online": False,
                "ip": destination,
                "error": str(err),
            }

        info_dict = info if isinstance(info, dict) else {}
        cfg_dict = cfg if isinstance(cfg, dict) else {}
        leds = info_dict.get("leds") if isinstance(info_dict.get("leds"), dict) else {}
        info_wifi = (
            info_dict.get("wifi") if isinstance(info_dict.get("wifi"), dict) else {}
        )
        light = cfg_dict.get("light") if isinstance(cfg_dict.get("light"), dict) else {}
        gc = light.get("gc") if isinstance(light.get("gc"), dict) else {}
        iface = cfg_dict.get("if") if isinstance(cfg_dict.get("if"), dict) else {}
        live = iface.get("live") if isinstance(iface.get("live"), dict) else {}
        hw = cfg_dict.get("hw") if isinstance(cfg_dict.get("hw"), dict) else {}
        hw_led = hw.get("led") if isinstance(hw.get("led"), dict) else {}
        wifi = cfg_dict.get("wifi") if isinstance(cfg_dict.get("wifi"), dict) else {}

        gamma_color = bool(gc.get("col", True))
        gamma_brightness = bool(gc.get("bri", False))
        raw_gamma_val = gc.get("val", 2.8)
        try:
            gamma_val = float(raw_gamma_val)
        except (TypeError, ValueError):
            gamma_val = 2.8

        realtime_gamma_disabled = bool(live.get("no-gc", False))
        force_max_brightness = bool(live.get("maxbri", False))
        raw_timeout = live.get("timeout", 25)
        try:
            realtime_timeout_s = round(float(raw_timeout) / 10.0, 1)
        except (TypeError, ValueError):
            realtime_timeout_s = 2.5

        raw_rgbwm = hw_led.get("rgbwm", 0)
        try:
            auto_white_id = int(raw_rgbwm)
        except (TypeError, ValueError):
            auto_white_id = 0
        auto_white_names = {
            0: "None",
            1: "Brighter",
            2: "Accurate",
            3: "Dual",
            4: "Max",
        }
        auto_white_mode = auto_white_names.get(auto_white_id, f"Mode {auto_white_id}")

        raw_maxpwr = hw_led.get("maxpwr", 0)
        try:
            max_current_ma = int(raw_maxpwr)
        except (TypeError, ValueError):
            max_current_ma = 0

        # In WLED cfg.json, wifi.sleep == False means Wi-Fi modem sleep is DISABLED.
        wifi_sleep_disabled = not bool(wifi.get("sleep", True))

        rgbw_led = bool(leds.get("rgbw", False))
        double_gamma_warning = bool(
            ledfx_gamma > 1.05 and gamma_color and not realtime_gamma_disabled
        )
        auto_white_bypassed = bool(sync_mode == "DDP" and ledfx_white_mode != "None")

        raw_rssi = info_wifi.get("rssi")
        wifi_rssi: int | None
        try:
            wifi_rssi = int(raw_rssi) if raw_rssi is not None else None
        except (TypeError, ValueError):
            wifi_rssi = None

        raw_signal = info_wifi.get("signal")
        wifi_signal: int | None
        try:
            wifi_signal = int(raw_signal) if raw_signal is not None else None
        except (TypeError, ValueError):
            wifi_signal = None

        raw_wled_fps = leds.get("fps")
        wled_fps: int | None
        try:
            wled_fps = int(raw_wled_fps) if raw_wled_fps is not None else None
        except (TypeError, ValueError):
            wled_fps = None

        raw_uptime = info_dict.get("uptime")
        uptime_s: int | None
        try:
            uptime_s = int(raw_uptime) if raw_uptime is not None else None
        except (TypeError, ValueError):
            uptime_s = None

        return {
            "online": True,
            "ip": destination,
            "version": str(info_dict.get("ver", "")),
            "build": info_dict.get("vid"),
            "led_count": leds.get("count"),
            "rgbw_led": rgbw_led,
            "wifi_rssi": wifi_rssi,
            "wifi_signal": wifi_signal,
            "wled_fps": wled_fps,
            "uptime_s": uptime_s,
            "gamma_color": gamma_color,
            "gamma_brightness": gamma_brightness,
            "gamma_val": gamma_val,
            "realtime_gamma_disabled": realtime_gamma_disabled,
            "force_max_brightness": force_max_brightness,
            "realtime_timeout_s": realtime_timeout_s,
            "auto_white_mode_id": auto_white_id,
            "auto_white_mode": auto_white_mode,
            "max_current_ma": max_current_ma,
            "wifi_sleep_disabled": wifi_sleep_disabled,
            "double_gamma_warning": double_gamma_warning,
            "auto_white_bypassed": auto_white_bypassed,
        }

    async def apply_wled_settings(
        self,
        settings: dict[str, object],
        *,
        timeout: float = 2.5,
    ) -> dict[str, object]:
        """Write an allowlisted subset of high-value settings to WLED via POST /json/cfg.

        Only sends targeted partial sub-objects so Wi-Fi credentials and LED pinouts
        are never touched.
        """
        patch: dict[str, object] = {}
        live_patch: dict[str, object] = {}
        gc_patch: dict[str, object] = {}
        hw_led_patch: dict[str, object] = {}
        wifi_patch: dict[str, object] = {}
        reboot_recommended = False

        if "realtime_gamma_disabled" in settings:
            live_patch["no-gc"] = bool(settings["realtime_gamma_disabled"])
        if "force_max_brightness" in settings:
            live_patch["maxbri"] = bool(settings["force_max_brightness"])
        if "realtime_timeout_s" in settings:
            raw_t = settings["realtime_timeout_s"]
            if (
                isinstance(raw_t, bool)
                or not isinstance(raw_t, (int, float))
                or not math.isfinite(float(raw_t))
            ):
                raise ValueError("realtime_timeout_s must be a finite number")
            sec = max(0.1, min(65.0, float(raw_t)))
            live_patch["timeout"] = round(sec * 10.0)

        if "gamma_color" in settings:
            gc_patch["col"] = bool(settings["gamma_color"])
        if "gamma_brightness" in settings:
            gc_patch["bri"] = bool(settings["gamma_brightness"])
        if "gamma_val" in settings:
            raw_g = settings["gamma_val"]
            if (
                isinstance(raw_g, bool)
                or not isinstance(raw_g, (int, float))
                or not math.isfinite(float(raw_g))
            ):
                raise ValueError("gamma_val must be a finite number")
            gc_patch["val"] = round(max(1.0, min(3.0, float(raw_g))), 1)

        if "auto_white_mode_id" in settings:
            raw_wm = settings["auto_white_mode_id"]
            if (
                isinstance(raw_wm, bool)
                or not isinstance(raw_wm, (int, float))
                or not math.isfinite(float(raw_wm))
            ):
                raise ValueError("auto_white_mode_id must be an integer 0..4")
            wm_id = int(raw_wm)
            if not 0 <= wm_id <= 4:
                raise ValueError("auto_white_mode_id must be in 0..4")
            hw_led_patch["rgbwm"] = wm_id
        if "max_current_ma" in settings:
            raw_ma = settings["max_current_ma"]
            if (
                isinstance(raw_ma, bool)
                or not isinstance(raw_ma, (int, float))
                or not math.isfinite(float(raw_ma))
            ):
                raise ValueError("max_current_ma must be an integer 0..65000")
            ma = max(0, min(65000, int(raw_ma)))
            hw_led_patch["maxpwr"] = ma

        if "wifi_sleep_disabled" in settings:
            # WLED cfg.json stores wifi.sleep = !noWifiSleep
            wifi_patch["sleep"] = not bool(settings["wifi_sleep_disabled"])
            reboot_recommended = True

        if live_patch:
            patch["if"] = {"live": live_patch}
        if gc_patch:
            patch["light"] = {"gc": gc_patch}
        if hw_led_patch:
            patch["hw"] = {"led": hw_led_patch}
        if wifi_patch:
            patch["wifi"] = wifi_patch

        if not patch:
            raise ValueError("No supported WLED firmware settings provided")

        with self.device_lock:
            destination = self._destination
            address = self.config.ip_address

        if not destination:
            destination = await device_api.resolve_destination(
                self._ledfx.loop, self._ledfx.thread_executor, address
            )

        await WLED._wled_request(
            "POST",
            destination,
            "json/cfg",
            timeout=timeout,
            json_body=patch,
        )
        _LOGGER.info(
            "Device %s: Updated WLED firmware settings at %s (sections: %s)",
            self.name,
            destination,
            sorted(patch.keys()),
        )
        fresh = await self.inspect_wled_settings(timeout=timeout)
        fresh["patch_sent"] = patch
        fresh["reboot_recommended"] = reboot_recommended
        return fresh

    async def provision_fresh_tube(
        self,
        *,
        device_name: str | None = None,
        mdns_name: str | None = None,
        max_current_ma: int = 0,
        timeout: float = 2.5,
    ) -> dict[str, object]:
        """Push safe 36px SK6812 RGBW tube defaults + identity to a fresh WLED tube.

        Targets only identity, realtime DDP/gamma flags, LED count/auto-white/ABL,
        and Wi-Fi sleep — never overwrites Wi-Fi credentials or GPIO pinouts.
        """
        clean_name = (device_name or self.name or "WLED Tube").strip()[:32]
        if not clean_name:
            clean_name = "WLED Tube"
        raw_mdns = (mdns_name if mdns_name is not None else clean_name).strip().lower()
        clean_mdns = re.sub(r"[^a-z0-9-]+", "-", raw_mdns).strip("-")[:32]
        if not clean_mdns:
            clean_mdns = "wled-tube"
        ma = max(0, min(65000, int(max_current_ma)))

        patch: dict[str, object] = {
            "id": {"name": clean_name, "mdns": clean_mdns},
            "if": {
                "live": {
                    "en": True,
                    "no-gc": True,
                    "maxbri": True,
                    "timeout": 25,
                }
            },
            "hw": {
                "led": {
                    "total": 36,
                    "rgbwm": 0,
                    "maxpwr": ma,
                }
            },
            "wifi": {"sleep": False},
        }

        with self.device_lock:
            destination = self._destination
            address = self.config.ip_address

        if not destination:
            destination = await device_api.resolve_destination(
                self._ledfx.loop, self._ledfx.thread_executor, address
            )

        await WLED._wled_request(
            "POST",
            destination,
            "json/cfg",
            timeout=timeout,
            json_body=patch,
        )
        _LOGGER.info(
            "Device %s: Provisioned fresh WLED tube defaults at %s (name=%s, mdns=%s, maxpwr=%s)",
            self.name,
            destination,
            clean_name,
            clean_mdns,
            ma,
        )
        fresh = await self.inspect_wled_settings(timeout=timeout)
        fresh["patch_sent"] = patch
        fresh["reboot_recommended"] = True
        return fresh

    async def reboot_wled(self, *, timeout: float = 2.5) -> dict[str, object]:
        """Trigger a reboot on the WLED controller via POST /json/state."""
        with self.device_lock:
            destination = self._destination
            address = self.config.ip_address

        if not destination:
            destination = await device_api.resolve_destination(
                self._ledfx.loop, self._ledfx.thread_executor, address
            )

        await WLED._wled_request(
            "POST",
            destination,
            "json/state",
            timeout=timeout,
            json_body={"rb": True},
        )
        _LOGGER.info("Device %s: Sent reboot command to WLED at %s", self.name, destination)
        return {"rebooted": True, "ip": destination}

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
        # Resolve IP locally first without prematurely marking raw-IP devices online;
        # only publish _destination/_online = True after /json/info responds.
        with self.device_lock:
            address = self.config.ip_address
            self._destination = None
            self._online = False
        try:
            destination = await device_api.resolve_destination(
                self._ledfx.loop, self._ledfx.thread_executor, address
            )
        except ValueError as error:
            _LOGGER.warning("Device %s: %s", self.name, error)
            with self.device_lock:
                if address == self.config.ip_address:
                    self._destination = None
                    self._online = False
                    self.mark_offline(str(error))
                    self.setup_subdevice()
            self._ledfx.events.fire_event(DevicesUpdatedEvent(self.id))
            return

        self.wled = WLED(destination)
        online = False
        init_error: str | None = None
        wled_count: int | None = None
        wled_rgbmode: bool | None = None
        try:
            wled_config = await self.wled.get_config()

            led_info = wled_config["leds"]
            wled_count = int(led_info["count"])
            wled_rgbmode = bool(led_info["rgbw"])
            wled_build = wled_config["vid"]

            # Currently *assuming* that this PR gets released in 0.13
            # https://github.com/Aircoookie/WLED/pull/1944
            if wled_support_DDP(wled_build):
                _LOGGER.info("WLED Build Supports Sync Setting API: %s", wled_build)
                await self.wled.get_sync_settings()
            online = True
        except Exception as err:  # noqa: BLE001
            init_error = str(err)
            _LOGGER.warning(
                "Device %s: Failed to fetch WLED config from %s: %s",
                self.name,
                destination,
                err,
            )
        finally:
            with self.device_lock:
                if address == self.config.ip_address:
                    if online and wled_count is not None and wled_rgbmode is not None:
                        # Not the firmware name: the stored name is the user's choice.
                        self._set_config_values(
                            pixel_count=wled_count, rgbw_led=wled_rgbmode
                        )
                        with self.lock:
                            if (
                                self._pixels is not None
                                and len(self._pixels) != self.pixel_count
                            ):
                                self._pixels = np.zeros((self.pixel_count, 3))
                    self._destination = destination if online else None
                    self._online = online
                    if online:
                        self.mark_online()
                    else:
                        self.mark_offline(init_error or "Unreachable")
                    self.setup_subdevice()
                    if online and self._requested and not self.is_active():
                        super().activate()
            self._ledfx.events.fire_event(DevicesUpdatedEvent(self.id))
        # self.wled.enable_realtime_gamma()
        # self.wled.set_inactivity_timeout(self.config.timeout)
        # self.wled.first_universe()
        # self.wled.first_dmx_address()
        # self.wled.multirgb_dmx_mode()

        # await self.wled.flush_sync_settings()
