"""4-byte RGBW DDP (Distributed Display Protocol v1, data_type 0x1B) UDP sender.

Encapsulates its own UDP socket to match the lifecycle contract of
``ledfx_senders.DDPSender`` (``send()``, ``close()``, ``closed``).
"""

from __future__ import annotations

import socket
import struct
import threading

import numpy as np
from numpy.typing import NDArray

DDP_FLAGS_VER1: int = 0x40
DDP_FLAGS_PUSH: int = 0x01
DDP_DATA_TYPE_RGBW_8BIT: int = 0x1B  # TTT=3 (RGBW), SSS=3 (8-bit)
# Max payload per UDP datagram: 1440 bytes = 360 RGBW pixels (divisible by 4, fits MTU)
DDP_MAX_PAYLOAD_BYTES: int = 1440
_HEADER_STRUCT = struct.Struct("!BBBBIH")


class DDPRgbwSender:
    """Thread-safe DDP v1 sender emitting 4-byte RGBW frames (data_type=0x1B)."""

    def __init__(
        self,
        pixel_count: int,
        *,
        destination: str,
        port: int = 4048,
        destination_id: int = 1,
    ) -> None:
        channel_count = int(pixel_count) * 4
        if not 1 <= channel_count <= 2**32 - 1:
            raise ValueError("DDP RGBW channel count exceeds 32-bit offset range")
        if not 1 <= int(port) <= 65535:
            raise ValueError("DDP port must be in 1..65535")
        if not 1 <= int(destination_id) <= 255:
            raise ValueError("DDP destination_id must be in 1..255")

        self._pixel_count = int(pixel_count)
        self._channel_count = channel_count
        self._destination = str(destination)
        self._port = int(port)
        self._destination_id = int(destination_id)
        self._target = (self._destination, self._port)
        self._seq = 0
        self._closed = False
        self._lock = threading.Lock()
        self._sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)

    @property
    def closed(self) -> bool:
        return self._closed

    def send(self, frame: NDArray[np.generic]) -> None:
        """Send an (N, 4) RGBW frame as one or more DDP v1 0x1B UDP packets."""
        if frame.dtype == np.uint8:
            arr = np.ascontiguousarray(frame)
        else:
            arr = np.ascontiguousarray(
                np.clip(np.asarray(frame, dtype=np.float64), 0.0, 255.0),
                dtype=np.uint8,
            )

        payload = arr.tobytes()
        expected = self._channel_count
        if len(payload) != expected:
            raise ValueError(
                f"DDP RGBW frame byte length {len(payload)} does not match expected {expected}"
            )

        with self._lock:
            if self._closed:
                raise OSError("DDPRgbwSender is closed")
            # DDP sequence numbers cycle 1..15 (0 means sequence ignored).
            self._seq = (self._seq % 15) + 1
            seq = self._seq
            total = len(payload)
            offset = 0
            while offset < total:
                end = min(offset + DDP_MAX_PAYLOAD_BYTES, total)
                chunk = payload[offset:end]
                flags = DDP_FLAGS_VER1 | (DDP_FLAGS_PUSH if end >= total else 0)
                header = _HEADER_STRUCT.pack(
                    flags,
                    seq,
                    DDP_DATA_TYPE_RGBW_8BIT,
                    self._destination_id,
                    offset,
                    len(chunk),
                )
                self._sock.sendto(header + chunk, self._target)
                offset = end

    def close(self) -> None:
        with self._lock:
            if self._closed:
                return
            self._closed = True
            try:
                self._sock.close()
            except OSError:
                pass
