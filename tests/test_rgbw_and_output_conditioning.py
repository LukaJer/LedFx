"""Unit & loopback wire tests for Plan A1: RGBW DDP (0x1B), output gamma, black-crush, and dithering."""

from __future__ import annotations

import asyncio
import socket
import struct
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

import numpy as np
from ledfx_senders import DDPSender

from ledfx.devices.ddp import DDPDevice
from ledfx.devices.dmx_usb import DmxUsbDevice
from ledfx.devices.utils.ddp_rgbw_sender import (
    DDP_DATA_TYPE_RGBW_8BIT,
    DDP_FLAGS_PUSH,
    DDP_FLAGS_VER1,
    DDPRgbwSender,
)
from ledfx.devices.utils.output_conditioning import (
    apply_temporal_dither,
    condition_output_frame,
    extract_rgbw_float,
    has_conditioning_active,
)
from ledfx.devices.wled import WLEDDevice


class TestOutputConditioning(unittest.TestCase):
    def test_bypass_clamps_and_does_not_mutate_input(self) -> None:
        raw = np.array(
            [[-5.0, 0.0, 128.4], [255.0, 260.0, 1.0]], dtype=np.float64
        )
        snapshot = raw.copy()
        self.assertFalse(has_conditioning_active())
        out = condition_output_frame(raw)
        np.testing.assert_array_equal(raw, snapshot)
        self.assertEqual(out.dtype, np.uint8)
        self.assertEqual(out.shape, (2, 3))
        np.testing.assert_array_equal(
            out, np.array([[0, 0, 128], [255, 255, 1]], dtype=np.uint8)
        )

    def test_black_crush_strips_floor_and_secondary_bleed(self) -> None:
        frame = np.array(
            [[255.0, 6.0, 4.0], [7.0, 7.6, 0.0], [128.0, 255.0, 255.0]],
            dtype=np.float64,
        )
        snapshot = frame.copy()
        out = condition_output_frame(frame, black_crush=0.03)
        np.testing.assert_array_equal(frame, snapshot)
        # 0.03 * 255 = 7.65 -> 6, 4, 7, 7.6 all crush cleanly to 0; 255 stays 255
        np.testing.assert_array_equal(out[0], [255, 0, 0])
        np.testing.assert_array_equal(out[1], [0, 0, 0])
        self.assertEqual(int(out[2, 1]), 255)
        self.assertEqual(int(out[2, 2]), 255)
        self.assertLess(int(out[2, 0]), 128)
        self.assertGreater(int(out[2, 0]), 115)

    def test_output_gamma_curve(self) -> None:
        ramp = np.arange(0, 256, dtype=np.float64).reshape(-1, 1)
        frame = np.repeat(ramp, 3, axis=1)
        out = condition_output_frame(frame, output_gamma=2.2)
        self.assertEqual(int(out[0, 0]), 0)
        self.assertEqual(int(out[255, 0]), 255)
        expected_128 = int(255.0 * (128.0 / 255.0) ** 2.2)
        self.assertAlmostEqual(int(out[128, 0]), expected_128, delta=1)
        # Monotonically non-decreasing
        self.assertTrue(np.all(np.diff(out[:, 0].astype(np.int64)) >= 0))

    def test_temporal_dither_preserves_zero_integers_and_fractional_means(self) -> None:
        # True 0.0 stays strictly 0 across all 4 phases
        zeros = np.zeros((12, 3), dtype=np.float64)
        for idx in range(8):
            d = condition_output_frame(zeros, temporal_dither=True, frame_index=idx)
            self.assertEqual(int(d.max()), 0)

        # Exact integers >= 1 stay rock-solid (no flicker)
        solids = np.array([[1.0, 42.0, 255.0]], dtype=np.float64)
        for idx in range(8):
            d = condition_output_frame(solids, temporal_dither=True, frame_index=idx)
            np.testing.assert_array_equal(d[0], [1, 42, 255])

        # Fractional 0.5 averages to exact 0.5 over 4 phases
        half = np.full((4, 3), 0.5, dtype=np.float64)
        frames_half = [
            condition_output_frame(half, temporal_dither=True, frame_index=i)
            for i in range(4)
        ]
        mean_half = np.mean(np.stack(frames_half, axis=0), axis=0)
        np.testing.assert_allclose(mean_half, 0.5, atol=1e-9)

        # Fractional 0.25 averages to exact 0.25 over 4 phases
        quarter = np.full((4, 3), 0.25, dtype=np.float64)
        frames_q = [
            condition_output_frame(quarter, temporal_dither=True, frame_index=i)
            for i in range(4)
        ]
        mean_q = np.mean(np.stack(frames_q, axis=0), axis=0)
        np.testing.assert_allclose(mean_q, 0.25, atol=1e-9)

        # Direct helper sanity check
        d_raw = apply_temporal_dither(np.array([[0.0, 0.5, 1.0]], dtype=np.float64), frame_index=0)
        self.assertEqual(float(d_raw[0, 0]), 0.0)

    def test_rgbw_extraction_modes_and_tints(self) -> None:
        rgb = np.array(
            [[255.0, 255.0, 255.0], [255.0, 0.0, 0.0], [100.0, 150.0, 200.0]],
            dtype=np.float64,
        )

        # Zero mode: pure RGB, W=0
        z = condition_output_frame(rgb, white_mode="Zero")
        self.assertEqual(z.shape, (3, 4))
        np.testing.assert_array_equal(z[0], [255, 255, 255, 0])
        np.testing.assert_array_equal(z[1], [255, 0, 0, 0])

        # Accurate neutral
        acc = condition_output_frame(rgb, white_mode="Accurate", white_tint="neutral")
        np.testing.assert_array_equal(acc[0], [0, 0, 0, 255])
        np.testing.assert_array_equal(acc[1], [255, 0, 0, 0])
        np.testing.assert_array_equal(acc[2], [0, 50, 100, 100])

        # Brighter
        br = condition_output_frame(rgb, white_mode="Brighter")
        np.testing.assert_array_equal(br[0], [255, 255, 255, 255])
        np.testing.assert_array_equal(br[1], [255, 0, 0, 0])
        np.testing.assert_array_equal(br[2], [100, 150, 200, 100])

        # Dual (sub_ratio = 0.65)
        dual = extract_rgbw_float(rgb, white_mode="Dual", white_gain=1.0, white_tint="neutral")
        np.testing.assert_allclose(dual[0], [255.0 * 0.35, 255.0 * 0.35, 255.0 * 0.35, 255.0])

        # Warm 3000K tint leaves residual G/B on pure white
        warm = extract_rgbw_float(
            np.array([[200.0, 200.0, 200.0]], dtype=np.float64),
            white_mode="Accurate",
            white_gain=1.0,
            white_tint="warm_3000k",
        )
        self.assertAlmostEqual(float(warm[0, 0]), 0.0, places=5)
        self.assertAlmostEqual(float(warm[0, 1]), 30.0, places=5)  # 200 * (1 - 0.85)
        self.assertAlmostEqual(float(warm[0, 2]), 70.0, places=5)  # 200 * (1 - 0.65)
        self.assertAlmostEqual(float(warm[0, 3]), 200.0, places=5)

        # white_gain scaling
        half_w = extract_rgbw_float(
            np.array([[200.0, 200.0, 200.0]], dtype=np.float64),
            white_mode="Accurate",
            white_gain=0.5,
            white_tint="neutral",
        )
        np.testing.assert_allclose(half_w[0], [100.0, 100.0, 100.0, 100.0])


class TestDDPRgbwSenderWireFormat(unittest.TestCase):
    def test_single_packet_36px_tube_and_seq_wrap(self) -> None:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as receiver:
            receiver.bind(("127.0.0.1", 0))
            receiver.settimeout(1.0)
            port = receiver.getsockname()[1]

            sender = DDPRgbwSender(36, destination="127.0.0.1", port=port, destination_id=1)
            self.assertFalse(sender.closed)
            try:
                frame = np.zeros((36, 4), dtype=np.uint8)
                frame[:, 0] = 10
                frame[:, 1] = 20
                frame[:, 2] = 30
                frame[:, 3] = 200

                seqs = []
                for _ in range(16):
                    sender.send(frame)
                    pkt = receiver.recvfrom(65535)[0]
                    self.assertEqual(len(pkt), 10 + 144)
                    flags, seq, data_type, dest_id, offset, length = struct.unpack(
                        "!BBBBIH", pkt[:10]
                    )
                    self.assertEqual(flags, DDP_FLAGS_VER1 | DDP_FLAGS_PUSH)
                    self.assertEqual(data_type, DDP_DATA_TYPE_RGBW_8BIT)
                    self.assertEqual(dest_id, 1)
                    self.assertEqual(offset, 0)
                    self.assertEqual(length, 144)
                    self.assertEqual(pkt[10:14], bytes([10, 20, 30, 200]))
                    seqs.append(seq)

                # Sequence rotates 1..15, then wraps back to 1 (never 0)
                self.assertEqual(seqs, list(range(1, 16)) + [1])
            finally:
                sender.close()
            self.assertTrue(sender.closed)
            with self.assertRaises(OSError):
                sender.send(np.zeros((36, 4), dtype=np.uint8))

    def test_multi_packet_chunking_over_360_pixels(self) -> None:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as receiver:
            receiver.bind(("127.0.0.1", 0))
            receiver.settimeout(1.0)
            port = receiver.getsockname()[1]

            sender = DDPRgbwSender(400, destination="127.0.0.1", port=port, destination_id=2)
            try:
                frame = np.full((400, 4), 77, dtype=np.uint8)
                sender.send(frame)
                p1 = receiver.recvfrom(65535)[0]
                p2 = receiver.recvfrom(65535)[0]
                f1, seq1, dt1, dst1, off1, len1 = struct.unpack("!BBBBIH", p1[:10])
                f2, seq2, dt2, dst2, off2, len2 = struct.unpack("!BBBBIH", p2[:10])
                self.assertEqual(f1, DDP_FLAGS_VER1)
                self.assertEqual(f2, DDP_FLAGS_VER1 | DDP_FLAGS_PUSH)
                self.assertEqual(seq1, seq2)
                self.assertEqual(dt1, 0x1B)
                self.assertEqual(dt2, 0x1B)
                self.assertEqual(dst1, 2)
                self.assertEqual(dst2, 2)
                self.assertEqual((off1, len1), (0, 1440))
                self.assertEqual((off2, len2), (1440, 160))
                self.assertEqual(p1[10:] + p2[10:], bytes([77]) * 1600)
            finally:
                sender.close()


class TestWledDdpAndDmxIntegration(unittest.TestCase):
    def _make_wled(self, port: int, **extra: object) -> WLEDDevice:
        core = MagicMock()
        core.virtuals = {}
        cfg_data: dict[str, object] = {
            "name": "WLEDBB00",
            "ip_address": "127.0.0.1",
            "pixel_count": 36,
            "sync_mode": "DDP",
            "rgbw_led": True,
        }
        cfg_data.update(extra)
        d = WLEDDevice(core, WLEDDevice.Config.model_validate(cfg_data))
        d._destination = "127.0.0.1"
        d._virtuals_objs = []
        d.device_configs["DDP"]["port"] = port
        return d

    def test_wled_live_rgb_to_rgbw_switch_and_zero_churn_tuning(self) -> None:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as receiver:
            receiver.bind(("127.0.0.1", 0))
            receiver.settimeout(1.0)
            port = receiver.getsockname()[1]

            wled = self._make_wled(port)
            wled.activate()
            try:
                child = wled.subdevice
                self.assertIsInstance(child, DDPDevice)
                assert isinstance(child, DDPDevice)
                self.assertIsInstance(child._sender, DDPSender)
                self.assertFalse(hasattr(child, "_sock"))

                # Default mode sends standard 3-byte RGB (0x0B)
                frame = np.full((36, 3), 200.0, dtype=np.float64)
                frame_before = frame.copy()
                wled.flush(frame)
                np.testing.assert_array_equal(frame, frame_before)
                pkt_rgb = receiver.recvfrom(65535)[0]
                self.assertEqual(pkt_rgb[2], 0x0B)
                self.assertEqual(len(pkt_rgb), 10 + 108)

                # Switch live to Accurate RGBW: preserves subdevice, swaps sender to DDPRgbwSender
                wled.update_config({"white_mode": "Accurate"})
                self.assertIs(wled.subdevice, child)
                rgbw_sender = child._sender
                self.assertIsInstance(rgbw_sender, DDPRgbwSender)
                wled.flush(frame)
                np.testing.assert_array_equal(frame, frame_before)
                pkt_acc = receiver.recvfrom(65535)[0]
                self.assertEqual(pkt_acc[2], 0x1B)
                self.assertEqual(len(pkt_acc), 10 + 144)
                self.assertEqual(pkt_acc[10:14], bytes([0, 0, 0, 200]))

                # Switching Accurate -> Brighter + gamma + gain + dither keeps exact same sender!
                wled.update_config(
                    {
                        "white_mode": "Brighter",
                        "white_gain": 0.5,
                        "output_gamma": 2.0,
                        "black_crush": 0.02,
                        "temporal_dither": True,
                    }
                )
                self.assertIs(wled.subdevice, child)
                self.assertIs(child._sender, rgbw_sender)
                wled.flush(frame)
                np.testing.assert_array_equal(frame, frame_before)
                pkt_br = receiver.recvfrom(65535)[0]
                self.assertEqual(pkt_br[2], 0x1B)
                # Brighter with gain 0.5 has non-zero R,G,B and W ~= 0.5 * R
                r, _g, _b, w = pkt_br[10:14]
                self.assertGreater(r, 100)
                self.assertAlmostEqual(w, r // 2, delta=2)

                # Switch back to None -> swaps cleanly back to DDPSender
                wled.update_config({"white_mode": "None", "output_gamma": 1.0, "black_crush": 0.0, "temporal_dither": False})
                self.assertIs(wled.subdevice, child)
                self.assertIsInstance(child._sender, DDPSender)
                self.assertTrue(rgbw_sender.closed)
            finally:
                wled.deactivate()

    def test_wled_inspect_settings_double_gamma_and_offline(self) -> None:
        wled = self._make_wled(4048, output_gamma=2.2, white_mode="Accurate")

        async def _fake_read_json(self_wled, endpoint: str, timeout: float = 0.5):
            if endpoint == "json/info":
                return {"ver": "0.14.4", "vid": 2406220, "leds": {"count": 36, "rgbw": True}}
            if endpoint == "json/cfg":
                return {
                    "light": {"gc": {"col": True, "bri": False, "val": 2.8}},
                    "if": {"live": {"no-gc": False, "maxbri": True, "timeout": 25}},
                    "hw": {"led": {"rgbwm": 2, "maxpwr": 3000}},
                    "wifi": {"sleep": False},
                }
            raise AssertionError(f"Unexpected endpoint {endpoint}")

        with patch("ledfx.devices.wled.WLED._read_json", new=_fake_read_json):
            res = asyncio.run(wled.inspect_wled_settings())
        self.assertTrue(res["online"])
        self.assertEqual(res["version"], "0.14.4")
        self.assertTrue(res["rgbw_led"])
        self.assertFalse(res["realtime_gamma_disabled"])
        self.assertTrue(res["force_max_brightness"])
        self.assertEqual(res["realtime_timeout_s"], 2.5)
        self.assertEqual(res["auto_white_mode"], "Accurate")
        self.assertEqual(res["max_current_ma"], 3000)
        self.assertTrue(res["wifi_sleep_disabled"])
        self.assertTrue(res["double_gamma_warning"])
        self.assertTrue(res["auto_white_bypassed"])

        # Offline error returns cleanly
        with patch(
            "ledfx.devices.wled.WLED._read_json",
            new=AsyncMock(side_effect=ValueError("WLED 127.0.0.1: Failed to connect")),
        ):
            res_off = asyncio.run(wled.inspect_wled_settings())
        self.assertFalse(res_off["online"])
        self.assertIn("Failed to connect", str(res_off["error"]))

    def test_wled_apply_settings_and_reboot_allowlisted_payload(self) -> None:
        wled = self._make_wled(4048, output_gamma=2.2, white_mode="Accurate")
        posted: list[tuple[str, str, str, object]] = []

        async def _fake_wled_request(method, ip, endpoint, timeout=0.5, form=None, json_body=None):
            posted.append((method, ip, endpoint, json_body))
            return b'{"success":true}'

        async def _fake_read_json(self_wled, endpoint: str, timeout: float = 0.5):
            if endpoint == "json/info":
                return {"ver": "0.14.4", "vid": 2406220, "leds": {"count": 36, "rgbw": True}}
            return {
                "light": {"gc": {"col": True, "bri": False, "val": 2.4}},
                "if": {"live": {"no-gc": True, "maxbri": True, "timeout": 15}},
                "hw": {"led": {"rgbwm": 0, "maxpwr": 2500}},
                "wifi": {"sleep": False},
            }

        with (
            patch("ledfx.devices.wled.WLED._wled_request", side_effect=_fake_wled_request),
            patch("ledfx.devices.wled.WLED._read_json", new=_fake_read_json),
        ):
            res = asyncio.run(
                wled.apply_wled_settings(
                    {
                        "realtime_gamma_disabled": True,
                        "force_max_brightness": True,
                        "realtime_timeout_s": 1.5,
                        "gamma_color": True,
                        "gamma_brightness": False,
                        "gamma_val": 2.4,
                        "auto_white_mode_id": 0,
                        "max_current_ma": 2500,
                        "wifi_sleep_disabled": True,
                        # Unknown / unsafe keys must be ignored
                        "nw": {"ins": [{"ssid": "hacked"}]},
                    }
                )
            )
            rb = asyncio.run(wled.reboot_wled())

        self.assertEqual(len(posted), 2)
        method, ip, endpoint, body = posted[0]
        self.assertEqual((method, ip, endpoint), ("POST", "127.0.0.1", "json/cfg"))
        self.assertEqual(
            body,
            {
                "if": {"live": {"no-gc": True, "maxbri": True, "timeout": 15}},
                "light": {"gc": {"col": True, "bri": False, "val": 2.4}},
                "hw": {"led": {"rgbwm": 0, "maxpwr": 2500}},
                "wifi": {"sleep": False},
            },
        )
        self.assertNotIn("nw", body)
        self.assertTrue(res["reboot_recommended"])
        self.assertFalse(res["double_gamma_warning"])
        self.assertEqual(posted[1], ("POST", "127.0.0.1", "json/state", {"rb": True}))
        self.assertTrue(rb["rebooted"])

        with self.assertRaises(ValueError):
            asyncio.run(wled.apply_wled_settings({"unknown_key": 123}))

    def test_wled_async_initialize_stays_offline_when_probe_fails(self) -> None:
        wled = self._make_wled(4048)
        wled._destination = None
        wled._online = False
        observed_online_during_probe: list[bool] = []

        async def _failing_get_config(self_wled):
            # Must NOT have prematurely flipped online=True for a raw IP!
            observed_online_during_probe.append(wled.is_online())
            raise ValueError("WLED 127.0.0.1: Failed to connect")

        with (
            patch(
                "ledfx.devices.resolve_destination",
                new=AsyncMock(return_value="127.0.0.1"),
            ),
            patch("ledfx.devices.wled.WLED.get_config", new=_failing_get_config),
        ):
            asyncio.run(wled.async_initialize())

        self.assertEqual(observed_online_during_probe, [False])
        self.assertFalse(wled.is_online())
        self.assertIsNone(wled._destination)
        self.assertGreaterEqual(wled._ledfx.events.fire_event.call_count, 1)

        # Now verify succeeding probe flips online=True and fires event
        wled._ledfx.events.fire_event.reset_mock()

        async def _ok_get_config(self_wled):
            return {"ver": "0.14.4", "vid": 2406220, "leds": {"count": 36, "rgbw": True}}

        with (
            patch(
                "ledfx.devices.resolve_destination",
                new=AsyncMock(return_value="127.0.0.1"),
            ),
            patch("ledfx.devices.wled.WLED.get_config", new=_ok_get_config),
            patch("ledfx.devices.wled.WLED.get_sync_settings", new=AsyncMock()),
        ):
            asyncio.run(wled.async_initialize())

        self.assertTrue(wled.is_online())
        self.assertEqual(wled._destination, "127.0.0.1")
        self.assertGreaterEqual(wled._ledfx.events.fire_event.call_count, 1)
        wled.deactivate()

    def test_dmx_usb_device_applies_output_conditioning_without_mutating(self) -> None:
        core = MagicMock()
        core.config = MagicMock()
        core.config.dmx = MagicMock(templates={})
        dev = DmxUsbDevice(
            core,
            DmxUsbDevice.Config.model_validate(
                {
                    "name": "PAR 1",
                    "pixel_count": 1,
                    "start_address": 1,
                    "channels": "r,g,b",
                    "output_gamma": 2.0,
                    "black_crush": 0.05,
                }
            ),
        )
        captured: list[np.ndarray] = []
        dev._universe = MagicMock()
        dev._universe.write_fixture_pixels.side_effect = (
            lambda addr, chs, data: captured.append(np.array(data))
        )
        frame = np.array([[128.0, 5.0, 255.0]], dtype=np.float64)
        snapshot = frame.copy()
        dev.flush(frame)
        np.testing.assert_array_equal(frame, snapshot)
        self.assertEqual(len(captured), 1)
        out = captured[0]
        # Green=5 is crushed below 0.05*255=12.75 -> 0; Blue=255 -> 255; Red=128 gamma 2.0 < 70
        self.assertEqual(int(out[0, 1]), 0)
        self.assertEqual(int(out[0, 2]), 255)
        self.assertLess(int(out[0, 0]), 70)

    def test_nan_sanitization_ddp_size_guard_and_wled_validation(self) -> None:
        # 1. NaN in one RGB channel must not poison other channels in RGBW extraction
        frame = np.array([[float("nan"), 200.0, 100.0]], dtype=np.float64)
        out = condition_output_frame(frame, white_mode="Accurate")
        self.assertEqual(out.shape, (1, 4))
        self.assertEqual(int(out[0, 0]), 0)
        self.assertEqual(int(out[0, 1]), 200)
        self.assertEqual(int(out[0, 2]), 100)
        self.assertEqual(int(out[0, 3]), 0)

        # 2. DDPDevice.flush() ignores mismatched frame size instead of raising ValueError
        core = MagicMock()
        ddp = DDPDevice(
            core,
            DDPDevice.Config.model_validate(
                {"name": "Tube", "ip_address": "127.0.0.1", "pixel_count": 36, "white_mode": "Accurate"}
            ),
        )
        ddp._sender = MagicMock(spec=DDPRgbwSender)
        ddp.flush(np.zeros((10, 3), dtype=np.float64))  # wrong length (10 vs 36)
        ddp._sender.send.assert_not_called()

        # 3. WLEDDevice.apply_wled_settings rejects bool, NaN, and Infinity with ValueError
        wled = WLEDDevice(
            core,
            WLEDDevice.Config.model_validate(
                {"name": "WLEDBB00", "ip_address": "127.0.0.1", "pixel_count": 36}
            ),
        )
        for bad_payload in (
            {"realtime_timeout_s": True},
            {"realtime_timeout_s": float("nan")},
            {"gamma_val": float("inf")},
            {"auto_white_mode_id": float("inf")},
            {"max_current_ma": float("-inf")},
        ):
            with self.assertRaises(ValueError):
                asyncio.run(wled.apply_wled_settings(bad_payload))


if __name__ == "__main__":
    unittest.main()
