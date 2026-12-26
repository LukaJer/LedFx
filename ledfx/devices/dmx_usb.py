"""Generic USB-to-DMX512 fixture device writing into the shared DMX universe."""

from __future__ import annotations

import logging
from typing_extensions import override

import numpy as np
from pydantic import Field

from ledfx.configuration.fields import CoercedInt
from ledfx.configuration.plugin import TypedConfig
from ledfx.devices import Device
from ledfx.dmx_universe import get_dmx_universe

_LOGGER = logging.getLogger(__name__)


class DmxUsbDevice(Device):
    """DMX512 fixture device backed by the shared USB-DMX universe."""

    class Config(Device.Config):
        pixel_count: CoercedInt = Field(
            1, description="Number of color zones/pixels on this fixture", ge=1, le=170
        )
        start_address: CoercedInt = Field(
            1, description="1-based DMX start address (1..512)", ge=1, le=512
        )
        template_id: str = Field(
            "",
            description="Parent DMX fixture template ID (inherits channel map dynamically)",
        )
        channels: str = Field(
            "r,g,b",
            description="Fallback comma-separated channel map when no parent template is set",
        )

    config = TypedConfig(Config)

    def __init__(self, ledfx, config):
        super().__init__(ledfx, config)
        self._device_type = "DMX512"
        self._universe = get_dmx_universe()
        self._frame_count = 0

    def _resolve_channels(self) -> list[str]:
        tpl_id = (self.config.template_id or "").strip()
        if tpl_id:
            dmx_cfg = getattr(self._ledfx.config, "dmx", None)
            templates = getattr(dmx_cfg, "templates", {}) if dmx_cfg is not None else {}
            tpl = templates.get(tpl_id) if isinstance(templates, dict) else None
            if tpl is not None:
                chs = getattr(tpl, "channels", None)
                if isinstance(chs, list):
                    return [str(c) for c in chs]
        raw = str(self.config.channels or "r,g,b")
        return [c.strip() for c in raw.split(",") if c.strip()]

    def activate(self, *args, **kwargs):
        dmx_cfg = getattr(self._ledfx.config, "dmx", None)
        if dmx_cfg is not None:
            self._universe.configure(
                transport=str(getattr(dmx_cfg, "transport", "sim")),
                com_port=str(getattr(dmx_cfg, "com_port", "")),
                refresh_rate=int(getattr(dmx_cfg, "refresh_rate", 40)),
            )
        else:
            self._universe.configure()
        super().activate(*args, **kwargs)

    @override
    def deactivate(self) -> None:
        try:
            channels = self._resolve_channels()
            self._universe.zero_range(
                int(self.config.start_address),
                len(channels),
            )
        except Exception:
            _LOGGER.debug(
                "Failed to zero DMX channels on deactivate for %s",
                self.name,
                exc_info=True,
            )
        super().deactivate()

    def flush(self, data):
        channels = self._resolve_channels()
        payload = (
            self.condition_output(data, frame_index=self._frame_count)
            if self.has_output_conditioning()
            else data
        )
        self._frame_count += 1
        self._universe.write_fixture_pixels(
            int(self.config.start_address),
            channels,
            payload,
        )
