"""Shared USB-to-DMX512 universe manager (ENTTEC DMX USB Pro, Open DMX, and Sim mode)."""

from __future__ import annotations

import logging
import math
import threading
import time
from typing import Any

import numpy as np
import serial
from serial.tools import list_ports

_LOGGER = logging.getLogger(__name__)

DMX_UNIVERSE_SIZE = 512
ENTTEC_PRO_START = 0x7E
ENTTEC_PRO_END = 0xE7
ENTTEC_PRO_SEND_DMX_LABEL = 0x06


def _clamp_u8(val: float) -> int:
    fval = float(val)
    if not math.isfinite(fval):
        return 0
    return max(0, min(255, round(fval)))


def parse_const_channel(ch: str) -> int | None:
    """Return constant byte value if channel spec is 'const:<N>', else None."""
    low = ch.strip().lower()
    if low.startswith("const:"):
        try:
            return _clamp_u8(int(low.split(":", 1)[1].strip()))
        except ValueError:
            return 0
    return None


def list_serial_ports() -> list[dict[str, str]]:
    """List available serial/COM ports for USB-DMX dongles."""
    out: list[dict[str, str]] = []
    try:
        for p in list_ports.comports():
            out.append(
                {
                    "device": str(p.device),
                    "description": str(p.description or p.device),
                }
            )
    except Exception as exc:  # noqa: BLE001
        _LOGGER.debug("Failed to enumerate serial ports: %s", exc)
    return out


class DmxUniverseManager:
    """Thread-safe 512-channel DMX universe with background serial output."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._buffer = bytearray(DMX_UNIVERSE_SIZE)
        self._transport: str = "sim"
        self._com_port: str = ""
        self._refresh_rate: int = 40
        self._connected: bool = False
        self._error: str = ""
        self._serial: serial.Serial | None = None
        self._stop_event = threading.Event()
        self._thread: threading.Thread | None = None
        self._needs_reopen: bool = False

    def configure(
        self,
        transport: str = "sim",
        com_port: str = "",
        refresh_rate: int = 40,
    ) -> None:
        """Update transport/port settings and start or reconfigure the sender thread."""
        transport = transport if transport in ("sim", "enttec_pro", "open_dmx") else "sim"
        refresh_rate = max(10, min(44, int(refresh_rate)))
        with self._lock:
            changed = (
                transport != self._transport
                or com_port != self._com_port
            )
            self._transport = transport
            self._com_port = com_port
            self._refresh_rate = refresh_rate
            if changed:
                self._needs_reopen = True
                self._error = ""
            if transport == "sim":
                self._connected = True
                self._error = ""
        self.start()

    def start(self) -> None:
        with self._lock:
            if self._thread is not None and self._thread.is_alive():
                return
            self._stop_event.clear()
            self._thread = threading.Thread(
                target=self._run_loop, name="dmx-universe-sender", daemon=True
            )
            self._thread.start()

    def stop(self) -> None:
        self._stop_event.set()
        if self._thread is not None and self._thread.is_alive():
            self._thread.join(timeout=1.0)
        self._close_serial()

    def _close_serial(self) -> None:
        ser = self._serial
        self._serial = None
        if ser is not None:
            try:
                ser.close()
            except Exception as exc:  # noqa: BLE001
                _LOGGER.debug("DMX serial close failed: %s", exc)
        with self._lock:
            if self._transport != "sim":
                self._connected = False

    def _open_serial(self, transport: str, com_port: str) -> None:
        self._close_serial()
        if transport == "sim":
            with self._lock:
                self._connected = True
                self._error = ""
            return
        if not com_port:
            with self._lock:
                self._connected = False
                self._error = "No serial port selected"
            return
        try:
            if transport == "enttec_pro":
                self._serial = serial.Serial(
                    port=com_port,
                    baudrate=57600,
                    bytesize=serial.EIGHTBITS,
                    parity=serial.PARITY_NONE,
                    stopbits=serial.STOPBITS_ONE,
                    timeout=0.1,
                    write_timeout=0.1,
                )
            else:  # open_dmx
                self._serial = serial.Serial(
                    port=com_port,
                    baudrate=250000,
                    bytesize=serial.EIGHTBITS,
                    parity=serial.PARITY_NONE,
                    stopbits=serial.STOPBITS_TWO,
                    timeout=0.1,
                    write_timeout=0.1,
                )
            with self._lock:
                self._connected = True
                self._error = ""
            _LOGGER.info("DMX universe opened (%s on %s)", transport, com_port)
        except Exception as exc:  # noqa: BLE001
            self._serial = None
            with self._lock:
                self._connected = False
                self._error = str(exc)
            _LOGGER.warning("DMX universe failed to open %s (%s): %s", com_port, transport, exc)

    def _send_frame(self, transport: str, frame: bytes) -> None:
        if transport == "sim" or self._serial is None:
            return
        try:
            if transport == "enttec_pro":
                # Label 6: 0x7E, 0x06, len_lo, len_hi (513 = 0x0201), start_code (0x00), 512 bytes, 0xE7
                data_len = DMX_UNIVERSE_SIZE + 1
                header = bytes(
                    [
                        ENTTEC_PRO_START,
                        ENTTEC_PRO_SEND_DMX_LABEL,
                        data_len & 0xFF,
                        (data_len >> 8) & 0xFF,
                        0x00,
                    ]
                )
                self._serial.write(header + frame + bytes([ENTTEC_PRO_END]))
            else:  # open_dmx (FTDI RS-485 BREAK + MAB + start code + 512 bytes)
                self._serial.break_condition = True
                time.sleep(0.00012)
                self._serial.break_condition = False
                time.sleep(0.00002)
                self._serial.write(b"\x00" + frame)
        except Exception as exc:  # noqa: BLE001
            with self._lock:
                self._connected = False
                self._error = str(exc)
            self._close_serial()

    def _run_loop(self) -> None:
        last_retry = 0.0
        while not self._stop_event.is_set():
            with self._lock:
                transport = self._transport
                com_port = self._com_port
                refresh_rate = self._refresh_rate
                needs_reopen = self._needs_reopen
                self._needs_reopen = False
                frame = bytes(self._buffer)

            if needs_reopen:
                self._open_serial(transport, com_port)
                last_retry = time.monotonic()
            elif transport != "sim" and self._serial is None and com_port:
                now = time.monotonic()
                if now - last_retry >= 3.0:
                    self._open_serial(transport, com_port)
                    last_retry = now

            if transport != "sim" and self._serial is not None:
                self._send_frame(transport, frame)

            self._stop_event.wait(1.0 / max(10, refresh_rate))

    def set_channel(self, address: int, value: int) -> None:
        """Set a single 1-based DMX channel (1..512) to 0..255."""
        idx = int(address) - 1
        if 0 <= idx < DMX_UNIVERSE_SIZE:
            with self._lock:
                self._buffer[idx] = _clamp_u8(value)

    def zero_range(self, start_address: int, channel_count: int) -> None:
        """Zero a contiguous 1-based DMX channel range."""
        base = max(0, int(start_address) - 1)
        end = min(DMX_UNIVERSE_SIZE, base + max(0, int(channel_count)))
        if base < end:
            with self._lock:
                self._buffer[base:end] = bytes(end - base)

    def blackout(self) -> None:
        """Zero all 512 DMX channels."""
        with self._lock:
            self._buffer[:] = bytes(DMX_UNIVERSE_SIZE)

    def write_fixture_pixels(
        self,
        start_address: int,
        channels: list[str],
        rgb_data: np.ndarray,
    ) -> None:
        """Map an (N, 3) RGB pixel array into the DMX universe starting at 1-based start_address."""
        if not channels:
            return
        ch_count = len(channels)
        base_idx = int(start_address) - 1
        n_pixels = int(rgb_data.shape[0]) if rgb_data.ndim >= 2 else 1
        with self._lock:
            for p_idx in range(n_pixels):
                px = rgb_data[p_idx] if rgb_data.ndim >= 2 else rgb_data
                r = _clamp_u8(px[0])
                g = _clamp_u8(px[1])
                b = _clamp_u8(px[2])
                w = min(r, g, b)
                offset = base_idx + p_idx * ch_count
                for c_idx, ch_raw in enumerate(channels):
                    dmx_idx = offset + c_idx
                    if not (0 <= dmx_idx < DMX_UNIVERSE_SIZE):
                        continue
                    ch = ch_raw.strip().lower()
                    if ch == "r":
                        self._buffer[dmx_idx] = r
                    elif ch == "g":
                        self._buffer[dmx_idx] = g
                    elif ch == "b":
                        self._buffer[dmx_idx] = b
                    elif ch == "w":
                        self._buffer[dmx_idx] = w
                    elif ch == "dimmer":
                        self._buffer[dmx_idx] = 255
                    else:
                        const_val = parse_const_channel(ch)
                        if const_val is not None:
                            self._buffer[dmx_idx] = const_val

    def set_fixture_trigger(
        self,
        start_address: int,
        channels: list[str],
        channel_type: str,
        value: int,
        pixel_count: int = 1,
    ) -> None:
        """Set all channels of a given type (e.g. 'smoke', 'strobe', 'dimmer') on a fixture."""
        target = channel_type.strip().lower()
        val = _clamp_u8(value)
        ch_count = len(channels)
        base_idx = int(start_address) - 1
        with self._lock:
            for p_idx in range(max(1, int(pixel_count))):
                offset = base_idx + p_idx * ch_count
                for c_idx, ch_raw in enumerate(channels):
                    dmx_idx = offset + c_idx
                    if not (0 <= dmx_idx < DMX_UNIVERSE_SIZE):
                        continue
                    if ch_raw.strip().lower() == target:
                        self._buffer[dmx_idx] = val

    def get_snapshot(self, max_channel: int = 64) -> dict[str, Any]:
        """Return universe status and current channel values (1-based dict for active/patched channels)."""
        with self._lock:
            nonzero = {
                str(i + 1): int(v)
                for i, v in enumerate(self._buffer)
                if v > 0 or (i + 1) <= max_channel
            }
            return {
                "transport": self._transport,
                "com_port": self._com_port,
                "refresh_rate": self._refresh_rate,
                "connected": self._connected,
                "error": self._error,
                "channels": nonzero,
            }


_UNIVERSE_SINGLETON: DmxUniverseManager | None = None
_UNIVERSE_LOCK = threading.Lock()


def get_dmx_universe() -> DmxUniverseManager:
    global _UNIVERSE_SINGLETON
    with _UNIVERSE_LOCK:
        if _UNIVERSE_SINGLETON is None:
            _UNIVERSE_SINGLETON = DmxUniverseManager()
        return _UNIVERSE_SINGLETON
