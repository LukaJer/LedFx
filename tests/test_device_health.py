"""Unit tests for per-device runtime health telemetry and WLED RSSI/FPS info."""

from __future__ import annotations

import asyncio
import time
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from ledfx.devices import Device
from ledfx.devices.wled import WLEDDevice


class _DummyDevice(Device):
    """Concrete minimal Device subclass for testing base health telemetry."""

    def flush(self, data):
        pass


def _make_fake_ledfx():
    events = SimpleNamespace(fire_event=lambda _ev: None, has_listeners=lambda _t: False)
    return SimpleNamespace(
        events=events,
        config=SimpleNamespace(auto_reconnect_devices=False),
        loop=SimpleNamespace(is_closed=lambda: True),
        thread_executor=None,
        virtuals={},
    )


class TestDeviceHealthTelemetry(unittest.TestCase):
    def test_base_device_health_send_drop_and_offline(self) -> None:
        ledfx = _make_fake_ledfx()
        cfg = _DummyDevice.Config(name="TestTube", refresh_rate=45)
        dev = _DummyDevice(ledfx, cfg)
        dev._id = "testtube"

        initial = dev.get_health()
        self.assertEqual(initial["fps"], 0.0)
        self.assertEqual(initial["target_fps"], 45)
        self.assertEqual(initial["dropped_frames"], 0)
        self.assertIsNone(initial["offline_reason"])
        self.assertIsNone(initial["last_packet_age_s"])

        # Simulate two frames ~25ms apart (~40 fps).
        dev.record_frame_sent()
        dev._last_packet_mono -= 0.025
        dev.record_frame_sent()
        h_live = dev.get_health()
        self.assertGreater(float(h_live["fps"]), 30.0)
        self.assertLess(float(h_live["fps"]), 50.0)
        self.assertIsNotNone(h_live["last_packet_age_s"])

        # Simulate dropped frame + offline transition.
        dev.record_frame_dropped("DDP send error: Network unreachable")
        dev.set_offline(reason="DDP send error: Network unreachable")
        h_off = dev.get_health()
        self.assertEqual(h_off["dropped_frames"], 1)
        self.assertEqual(h_off["offline_reason"], "DDP send error: Network unreachable")
        self.assertIsNotNone(h_off["offline_since"])
        self.assertIsNotNone(h_off["offline_age_s"])

        # Going back online clears offline metadata while keeping cumulative drop count.
        dev._online = True
        dev.mark_online()
        h_back = dev.get_health()
        self.assertIsNone(h_back["offline_reason"])
        self.assertIsNone(h_back["offline_since"])
        self.assertEqual(h_back["dropped_frames"], 1)

    def test_wled_health_aggregates_subdevice(self) -> None:
        ledfx = _make_fake_ledfx()
        cfg = WLEDDevice.Config(
            name="WLEDBB00", ip_address="10.0.0.10", pixel_count=36, refresh_rate=45
        )
        wled_dev = WLEDDevice(ledfx, cfg)
        wled_dev._id = "wledbb00"
        wled_dev._destination = "10.0.0.10"
        wled_dev._online = True

        sub = _DummyDevice(ledfx, _DummyDevice.Config(name="sub", refresh_rate=45))
        sub._online = True
        sub.record_frame_sent()
        sub._last_packet_mono -= 0.022
        sub.record_frame_sent()
        sub.record_frame_dropped("DDP send error: EHOSTUNREACH")
        wled_dev.subdevice = sub

        h = wled_dev.get_health()
        self.assertGreater(float(h["fps"]), 35.0)
        self.assertEqual(h["target_fps"], 45)
        self.assertEqual(h["dropped_frames"], 1)
        self.assertIsNone(h["offline_reason"])

        # When subdevice goes offline, parent reports subdevice offline_reason.
        sub._online = False
        sub._offline_since = time.time() - 5.0
        h_off = wled_dev.get_health()
        self.assertEqual(h_off["offline_reason"], "DDP send error: EHOSTUNREACH")
        self.assertIsNotNone(h_off["offline_age_s"])

    def test_inspect_wled_settings_extracts_wifi_rssi_and_fps(self) -> None:
        ledfx = _make_fake_ledfx()
        cfg = WLEDDevice.Config(
            name="WLEDBB01", ip_address="10.0.0.11", pixel_count=36, refresh_rate=45
        )
        wled_dev = WLEDDevice(ledfx, cfg)
        wled_dev._destination = "10.0.0.11"

        fake_info = {
            "ver": "0.14.4",
            "vid": 2405180,
            "uptime": 3620,
            "leds": {"count": 36, "rgbw": True, "fps": 44},
            "wifi": {"rssi": -58, "signal": 84},
        }
        fake_cfg = {
            "light": {"gc": {"col": True, "bri": False, "val": 2.8}},
            "if": {"live": {"no-gc": True, "maxbri": True, "timeout": 25}},
            "hw": {"led": {"rgbwm": 2, "maxpwr": 0}},
            "wifi": {"sleep": False},
        }

        async def _run() -> dict[str, object]:
            with patch(
                "ledfx.devices.wled.WLED._read_json",
                new=AsyncMock(side_effect=[fake_info, fake_cfg]),
            ):
                return await wled_dev.inspect_wled_settings()

        result = asyncio.run(_run())
        self.assertTrue(result["online"])
        self.assertEqual(result["wifi_rssi"], -58)
        self.assertEqual(result["wifi_signal"], 84)
        self.assertEqual(result["wled_fps"], 44)
        self.assertEqual(result["uptime_s"], 3620)
        self.assertTrue(result["wifi_sleep_disabled"])

    def test_wled_resolve_address_probes_http_for_raw_ip(self) -> None:
        events_fired: list[object] = []
        ledfx = _make_fake_ledfx()
        ledfx.events = SimpleNamespace(
            fire_event=events_fired.append, has_listeners=lambda _t: False
        )
        cfg = WLEDDevice.Config(
            name="WLEDBB02", ip_address="10.135.51.165", pixel_count=36, refresh_rate=45
        )
        wled_dev = WLEDDevice(ledfx, cfg)
        wled_dev._id = "wledbb02"

        # Unreachable raw IP must stay offline even though resolve_destination succeeds.
        async def _run_offline() -> None:
            with (
                patch("ledfx.devices.resolve_destination", return_value="10.135.51.165"),
                patch(
                    "ledfx.devices.wled.WLED._wled_request",
                    new=AsyncMock(side_effect=ValueError("WLED 10.135.51.165: Failed to connect")),
                ),
            ):
                await wled_dev.resolve_address()

        asyncio.run(_run_offline())
        self.assertFalse(wled_dev.is_online())
        self.assertFalse(wled_dev.online)
        self.assertIsNone(wled_dev._destination)
        self.assertEqual(events_fired, [])

        # Once HTTP /json/info responds, the device transitions online and emits an event.
        async def _run_online() -> None:
            with (
                patch("ledfx.devices.resolve_destination", return_value="10.135.51.165"),
                patch(
                    "ledfx.devices.wled.WLED._wled_request",
                    new=AsyncMock(return_value=b'{"ver":"0.14.4"}'),
                ),
            ):
                await wled_dev.resolve_address()

        asyncio.run(_run_online())
        self.assertTrue(wled_dev.is_online())
        self.assertTrue(wled_dev.online)
        self.assertEqual(wled_dev._destination, "10.135.51.165")
        self.assertEqual(len(events_fired), 1)

    def test_wled_online_property_tracks_subdevice(self) -> None:
        ledfx = _make_fake_ledfx()
        cfg = WLEDDevice.Config(
            name="WLEDBB03", ip_address="10.135.51.157", pixel_count=36, refresh_rate=45
        )
        wled_dev = WLEDDevice(ledfx, cfg)
        wled_dev._destination = "10.135.51.157"
        wled_dev._online = True
        sub = _DummyDevice(ledfx, _DummyDevice.Config(name="sub", refresh_rate=45))
        sub._online = False
        wled_dev.subdevice = sub
        self.assertFalse(wled_dev.online)

    def test_wled_discovery_matching_and_ip_heal(self) -> None:
        from ledfx.mdns_manager import (
            find_matching_wled_device,
            heal_wled_device_address,
        )

        ledfx = _make_fake_ledfx()
        saved = {"count": 0}
        entry = SimpleNamespace(config={})
        ledfx.config_store = SimpleNamespace(
            device_entry=lambda did: entry if did == "wledbb00" else None,
            request_save=lambda: saved.__setitem__("count", saved["count"] + 1),
        )
        cfg0 = WLEDDevice.Config(
            name="WLEDBB00", ip_address="10.135.51.59", pixel_count=36, refresh_rate=45
        )
        dev0 = WLEDDevice(ledfx, cfg0)
        dev0._id = "wledbb00"
        dev0._type = "wled"

        cfg8 = WLEDDevice.Config(
            name="WLEDBB08",
            ip_address="wled-bb08.local",
            pixel_count=36,
            refresh_rate=45,
        )
        dev8 = WLEDDevice(ledfx, cfg8)
        dev8._id = "wledbb08"
        dev8._type = "wled"

        devices = {"wledbb00": dev0, "wledbb08": dev8}

        # Exact IP match -> matched
        m_dev, status = find_matching_wled_device(
            devices, ip="10.135.51.59", hostname="wled-bb00.local", wled_name="WLEDBB00"
        )
        self.assertIs(m_dev, dev0)
        self.assertEqual(status, "matched")

        # Exact .local hostname match -> matched
        m_dev, status = find_matching_wled_device(
            devices, ip="10.135.51.99", hostname="wled-bb08.local", wled_name="WLEDBB08"
        )
        self.assertIs(m_dev, dev8)
        self.assertEqual(status, "matched")

        # DHCP IP changed for raw-IP tube -> ip_changed (matched by normalized name/hostname)
        m_dev, status = find_matching_wled_device(
            devices, ip="10.135.51.201", hostname="wled-bb00.local", wled_name="WLEDBB00"
        )
        self.assertIs(m_dev, dev0)
        self.assertEqual(status, "ip_changed")

        # Unknown tube -> new
        m_dev, status = find_matching_wled_device(
            devices, ip="10.135.51.250", hostname="wled-bb10.local", wled_name="WLEDBB10"
        )
        self.assertIsNone(m_dev)
        self.assertEqual(status, "new")

        # Healing updates ip_address in place, persists to config_store, and probes online
        async def _run_heal() -> bool:
            with (
                patch("ledfx.devices.resolve_destination", return_value="10.135.51.201"),
                patch(
                    "ledfx.devices.wled.WLED._wled_request",
                    new=AsyncMock(return_value=b'{"ver":"0.14.4"}'),
                ),
            ):
                return await heal_wled_device_address(ledfx, dev0, "10.135.51.201")

        online = asyncio.run(_run_heal())
        self.assertTrue(online)
        self.assertEqual(dev0.config.ip_address, "10.135.51.201")
        self.assertEqual(entry.config["ip_address"], "10.135.51.201")
        self.assertEqual(saved["count"], 1)


if __name__ == "__main__":
    unittest.main()
