import logging
from typing import Literal

import numpy as np
from ledfx_senders import DDPSender
from numpy.typing import NDArray
from pydantic import Field
from typing_extensions import override

from ledfx.configuration.fields import X_REQUIRED
from ledfx.configuration.plugin import TypedConfig
from ledfx.devices import NetworkedDevice
from ledfx.devices.native_packet import NativePacketDevice
from ledfx.devices.utils.ddp_rgbw_sender import DDPRgbwSender
from ledfx.events import DevicesUpdatedEvent

_LOGGER = logging.getLogger(__name__)


class DDPDevice(NativePacketDevice):
    """DDP device support"""

    class Config(NetworkedDevice.Config):
        pixel_count: int = Field(
            1,
            description="Number of individual pixels",
            ge=1,
            json_schema_extra={X_REQUIRED: True},
        )
        port: int = Field(
            4048,
            description="Port for the UDP device",
            ge=1,
            le=65535,
            json_schema_extra={X_REQUIRED: True},
        )
        destination_id: int = Field(
            1,
            description="DDP destination ID (1=default, 2-249=custom, 250=config, 251=status, 254=DMX, 255=all)",
            ge=1,
            le=255,
        )
        white_mode: Literal["None", "Zero", "Accurate", "Brighter", "Dual"] = Field(
            "None",
            description="RGBW white-channel extraction mode (None = 3-byte RGB 0x0B; others emit 4-byte RGBW 0x1B)",
        )
        white_gain: float = Field(
            1.0,
            ge=0.0,
            le=1.0,
            description="Scale factor applied to extracted W channel when white_mode != None",
        )
        white_tint: Literal["neutral", "warm_3000k", "cool_6000k"] = Field(
            "neutral",
            description="White LED temperature compensation for RGB subtraction in Accurate/Dual modes",
        )

    config = TypedConfig(Config)

    def __init__(self, ledfx, config):
        super().__init__(ledfx, config)
        self._device_type = "DDP"
        self.frame_count = 0
        self.connection_warning = False

    OUTPUT_KEYS = ("ip_address", "pixel_count", "port", "destination_id")

    @override
    def _output_settings(self) -> tuple[object, ...]:
        # Only rebuild the UDP sender when RGB (0x0B) vs RGBW (0x1B) changes,
        # so switching Accurate/Brighter/Zero/Dual or dragging white_gain/gamma is live.
        return (*super()._output_settings(), self.config.white_mode != "None")

    def _validate_configuration(self) -> None:
        channels = 4 if self.config.white_mode != "None" else 3
        if not 1 <= self.config.pixel_count * channels <= 2**32 - 1:
            raise ValueError("DDP channel count exceeds offset range")

    def _make_sender(self, destination: str) -> DDPSender | DDPRgbwSender:
        if self.config.white_mode != "None":
            return DDPRgbwSender(
                self.config.pixel_count,
                destination=destination,
                port=self.config.port,
                destination_id=self.config.destination_id,
            )
        return DDPSender(
            self.config.pixel_count * 3,
            destination=destination,
            port=self.config.port,
            destination_id=self.config.destination_id,
        )

    def flush(self, data: NDArray[np.generic]) -> None:
        event = False
        with self.device_lock:
            if not isinstance(self._sender, (DDPSender, DDPRgbwSender)):
                return
            expected_rgb = self.config.pixel_count * 3
            if data.size != expected_rgb:
                _LOGGER.warning(
                    "DDP device %s: ignoring mismatched frame size (%d values, expected %d)",
                    self.name,
                    data.size,
                    expected_rgb,
                )
                return
            use_rgbw = isinstance(self._sender, DDPRgbwSender)
            white_mode = self.config.white_mode if use_rgbw else "None"
            if use_rgbw or self.has_output_conditioning():
                payload = self.condition_output(
                    data,
                    frame_index=self.frame_count,
                    white_mode=white_mode,
                    white_gain=self.config.white_gain,
                    white_tint=self.config.white_tint,
                )
            else:
                clean = np.nan_to_num(
                    np.asarray(data, dtype=np.float64),
                    copy=True,
                    nan=0.0,
                    posinf=255.0,
                    neginf=0.0,
                )
                payload = np.ascontiguousarray(
                    np.clip(clean, 0.0, 255.0),
                    dtype=np.uint8,
                )
            try:
                self._sender.send(payload)
                self.frame_count += 1
                self.record_frame_sent()
                if self.connection_warning:
                    _LOGGER.info("DDP connection to %s re-established.", self.name)
                    self.connection_warning = False
                    self._online = True
                    self.mark_online()
                    event = True
            except OSError as error:
                # A valid attempted frame advances the native wire sequence too.
                self.frame_count += 1
                self.record_frame_dropped(f"DDP send error: {error}")
                if not self.connection_warning:
                    _LOGGER.warning(
                        "Error in DDP connection to %s: %s", self.name, error
                    )
                    self.connection_warning = True
                    self._online = False
                    self.mark_offline(f"DDP send error: {error}")
                    event = True
                self.trigger_reconnect()
        if event:
            self._ledfx.events.fire_event(DevicesUpdatedEvent(self.id))
