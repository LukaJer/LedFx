"""REST API for USB-to-DMX512 universe, parent fixture templates, and cloned instances."""

from __future__ import annotations

import logging
from json import JSONDecodeError

from aiohttp import web

from ledfx.api import RestEndpoint
from ledfx.configuration.models import (
    DmxConfig,
    DmxFixtureInstance,
    DmxFixtureTemplate,
)
from ledfx.dmx_universe import get_dmx_universe, list_serial_ports
from ledfx.utils import generate_id

_LOGGER = logging.getLogger(__name__)


def _compute_overlaps(
    templates: dict[str, dict], fixtures: dict[str, dict]
) -> list[dict]:
    """Return address overlap warnings between patched DMX fixtures."""
    ranges: list[tuple[str, str, int, int]] = []
    for fid, f in fixtures.items():
        tpl = templates.get(str(f.get("template_id", "")), {})
        ch_len = max(1, len(tpl.get("channels", ["r", "g", "b"])))
        px_cnt = max(1, int(tpl.get("pixel_count", 1)))
        start = int(f.get("start_address", 1))
        end = min(512, start + ch_len * px_cnt - 1)
        ranges.append((fid, str(f.get("name", fid)), start, end))

    overlaps: list[dict] = []
    for i in range(len(ranges)):
        id_a, name_a, s_a, e_a = ranges[i]
        for j in range(i + 1, len(ranges)):
            id_b, name_b, s_b, e_b = ranges[j]
            if s_a <= e_b and s_b <= e_a:
                overlaps.append(
                    {
                        "a_id": id_a,
                        "a_name": name_a,
                        "b_id": id_b,
                        "b_name": name_b,
                        "start": max(s_a, s_b),
                        "end": min(e_a, e_b),
                    }
                )
    return overlaps


class DmxEndpoint(RestEndpoint):
    """Manage USB-to-DMX512 universe, parent templates, fixture clones, and live triggers."""

    ENDPOINT_PATH = "/api/dmx"

    def _get_dmx_dict(self) -> dict:
        dmx_cfg = getattr(self._ledfx.config, "dmx", None)
        if dmx_cfg is not None:
            return dmx_cfg.model_dump() if hasattr(dmx_cfg, "model_dump") else dict(dmx_cfg)
        return DmxConfig().model_dump()

    def _save_dmx_dict(self, dmx_dict: dict) -> dict:
        validated = DmxConfig.model_validate(dmx_dict)
        self._ledfx.config.dmx = validated
        self._ledfx.config_store.request_save()
        return validated.model_dump()

    async def get(self) -> web.Response:
        dmx_dict = self._get_dmx_dict()
        universe = get_dmx_universe()
        templates = dmx_dict.get("templates", {})
        fixtures = dmx_dict.get("fixtures", {})
        max_ch = 32
        for f in fixtures.values():
            tpl = templates.get(str(f.get("template_id", "")), {})
            ch_len = max(1, len(tpl.get("channels", ["r", "g", "b"])))
            px_cnt = max(1, int(tpl.get("pixel_count", 1)))
            max_ch = max(max_ch, min(512, int(f.get("start_address", 1)) + ch_len * px_cnt - 1))
        return await self.request_success(
            data={
                "dmx": dmx_dict,
                "universe": universe.get_snapshot(max_channel=max_ch),
                "serial_ports": list_serial_ports(),
                "overlaps": _compute_overlaps(templates, fixtures),
            }
        )

    async def put(self, request: web.Request) -> web.Response:
        try:
            data = await request.json()
        except JSONDecodeError:
            return await self.json_decode_error()
        dmx_dict = dict(self._get_dmx_dict())
        for k in ("transport", "com_port", "refresh_rate"):
            if k in data:
                dmx_dict[k] = data[k]
        saved = self._save_dmx_dict(dmx_dict)
        universe = get_dmx_universe()
        universe.configure(
            transport=str(saved.get("transport", "sim")),
            com_port=str(saved.get("com_port", "")),
            refresh_rate=int(saved.get("refresh_rate", 40)),
        )
        return await self.request_success(
            data={"dmx": saved, "universe": universe.get_snapshot()}
        )

    async def post(self, request: web.Request) -> web.Response:
        try:
            data = await request.json()
        except JSONDecodeError:
            return await self.json_decode_error()

        action = str(data.get("action", "")).strip().lower()
        dmx_dict = dict(self._get_dmx_dict())
        templates = dict(dmx_dict.get("templates", {}))
        fixtures = dict(dmx_dict.get("fixtures", {}))
        universe = get_dmx_universe()

        if action == "save_template":
            name = str(data.get("name", "")).strip()
            if not name:
                return await self.invalid_request("Template name is required")
            tpl_id = str(data.get("id") or generate_id(name)).strip()
            channels_raw = data.get("channels", ["r", "g", "b"])
            if isinstance(channels_raw, str):
                channels = [c.strip().lower() for c in channels_raw.split(",") if c.strip()]
            elif isinstance(channels_raw, list):
                channels = [str(c).strip().lower() for c in channels_raw if str(c).strip()]
            else:
                channels = ["r", "g", "b"]
            if not channels:
                return await self.invalid_request("At least one channel is required")
            tpl = DmxFixtureTemplate(
                name=name,
                kind=str(data.get("kind", "color")),
                channels=channels,
                pixel_count=int(data.get("pixel_count", 1)),
            ).model_dump()
            templates[tpl_id] = tpl
            dmx_dict["templates"] = templates
            saved = self._save_dmx_dict(dmx_dict)
            return await self.request_success(
                data={
                    "template_id": tpl_id,
                    "dmx": saved,
                    "overlaps": _compute_overlaps(saved["templates"], saved["fixtures"]),
                }
            )

        if action == "delete_template":
            tpl_id = str(data.get("id", "")).strip()
            if tpl_id not in templates:
                return await self.invalid_request(f"Template '{tpl_id}' not found")
            in_use = [f["name"] for f in fixtures.values() if f.get("template_id") == tpl_id]
            if in_use:
                return await self.invalid_request(
                    f"Template is in use by fixtures: {', '.join(in_use)}"
                )
            templates.pop(tpl_id, None)
            dmx_dict["templates"] = templates
            saved = self._save_dmx_dict(dmx_dict)
            return await self.request_success(data={"dmx": saved})

        if action == "save_fixture":
            name = str(data.get("name", "")).strip()
            tpl_id = str(data.get("template_id", "")).strip()
            if not name:
                return await self.invalid_request("Fixture name is required")
            if tpl_id not in templates:
                return await self.invalid_request(f"Parent template '{tpl_id}' not found")
            fid = str(data.get("id") or generate_id(name)).strip()
            start_address = int(data.get("start_address", 1))
            existing = fixtures.get(fid, {})
            device_id = existing.get("device_id")
            tpl = templates[tpl_id]

            # Auto-create a LedFx dmx_usb device + virtual for color fixtures
            if (
                tpl.get("kind") == "color"
                and data.get("create_device", True)
                and not device_id
            ):
                dev_cfg = {
                    "name": name,
                    "pixel_count": int(tpl.get("pixel_count", 1)),
                    "start_address": start_address,
                    "template_id": tpl_id,
                    "channels": ",".join(tpl.get("channels", ["r", "g", "b"])),
                    "refresh_rate": int(dmx_dict.get("refresh_rate", 40)),
                }
                try:
                    device = await self._ledfx.devices.add_new_device("dmx_usb", dev_cfg)
                    device_id = device.id
                except Exception as exc:
                    _LOGGER.warning("Could not auto-create dmx_usb device for %s: %s", name, exc)
            elif device_id and device_id in self._ledfx.devices:
                # Keep linked dmx_usb device start_address & template_id in sync
                try:
                    dev = self._ledfx.devices[device_id]
                    dev.update_config(
                        {
                            "start_address": start_address,
                            "template_id": tpl_id,
                            "channels": ",".join(tpl.get("channels", ["r", "g", "b"])),
                        }
                    )
                except Exception as exc:
                    _LOGGER.debug("Failed to sync linked dmx_usb device %s: %s", device_id, exc)

            inst = DmxFixtureInstance(
                name=name,
                template_id=tpl_id,
                start_address=start_address,
                device_id=device_id,
            ).model_dump()
            fixtures[fid] = inst
            dmx_dict["fixtures"] = fixtures
            saved = self._save_dmx_dict(dmx_dict)
            return await self.request_success(
                data={
                    "fixture_id": fid,
                    "device_id": device_id,
                    "dmx": saved,
                    "overlaps": _compute_overlaps(saved["templates"], saved["fixtures"]),
                }
            )

        if action == "delete_fixture":
            fid = str(data.get("id", "")).strip()
            if fid not in fixtures:
                return await self.invalid_request(f"Fixture '{fid}' not found")
            removed = fixtures.pop(fid)
            dev_id = removed.get("device_id")
            if dev_id and data.get("delete_device", True) and dev_id in self._ledfx.devices:
                try:
                    self._ledfx.devices.destroy(dev_id)
                except Exception as exc:
                    _LOGGER.debug("Failed to destroy linked device %s: %s", dev_id, exc)
            dmx_dict["fixtures"] = fixtures
            saved = self._save_dmx_dict(dmx_dict)
            return await self.request_success(
                data={
                    "dmx": saved,
                    "overlaps": _compute_overlaps(saved["templates"], saved["fixtures"]),
                }
            )

        if action == "group_virtual":
            v_name = str(data.get("name", "DMX Group")).strip() or "DMX Group"
            tpl_filter = str(data.get("template_id", "")).strip()
            sorted_fix = sorted(
                fixtures.values(), key=lambda x: int(x.get("start_address", 1))
            )
            segments = []
            for f in sorted_fix:
                if tpl_filter and f.get("template_id") != tpl_filter:
                    continue
                tpl = templates.get(str(f.get("template_id", "")), {})
                if tpl.get("kind") != "color":
                    continue
                dev_id = f.get("device_id")
                if dev_id and dev_id in self._ledfx.devices:
                    dev = self._ledfx.devices[dev_id]
                    px = max(1, int(getattr(dev, "pixel_count", 1)))
                    segments.append([dev_id, 0, px - 1, False])
            if not segments:
                return await self.invalid_request(
                    "No color DMX fixtures with active devices found to group"
                )
            v_id = generate_id(v_name)
            virtual = self._ledfx.virtuals.create(
                id=v_id,
                config={"name": v_name},
                ledfx=self._ledfx,
            )
            virtual.update_segments(segments)
            self._ledfx.config.virtuals[virtual.id] = {
                "config": dict(virtual.config),
                "segments": segments,
                "is_device": False,
                "auto_generated": False,
            }
            self._ledfx.config_store.request_save()
            return await self.request_success(
                data={"virtual_id": virtual.id, "segments": segments}
            )

        if action == "trigger":
            if data.get("blackout"):
                universe.blackout()
                return await self.request_success(data={"universe": universe.get_snapshot()})
            if "address" in data:
                universe.set_channel(int(data["address"]), int(data.get("value", 0)))
                return await self.request_success(data={"universe": universe.get_snapshot()})
            kind_target = str(data.get("kind", "")).strip().lower()
            if kind_target:
                val = int(data.get("value", 0))
                matched = 0
                for f in fixtures.values():
                    tpl = templates.get(str(f.get("template_id", "")), {})
                    if str(tpl.get("kind", "")).lower() != kind_target:
                        continue
                    chs = list(tpl.get("channels", []))
                    px = int(tpl.get("pixel_count", 1))
                    if kind_target == "strobe":
                        universe.set_fixture_trigger(int(f["start_address"]), chs, "dimmer", 255 if val > 0 else 0, px)
                        universe.set_fixture_trigger(int(f["start_address"]), chs, "strobe", val, px)
                    else:
                        universe.set_fixture_trigger(int(f["start_address"]), chs, kind_target, val, px)
                    matched += 1
                return await self.request_success(
                    data={"matched": matched, "universe": universe.get_snapshot()}
                )
            fid = str(data.get("fixture_id", "")).strip()
            if fid not in fixtures:
                return await self.invalid_request(f"Fixture '{fid}' not found")
            f = fixtures[fid]
            tpl = templates.get(str(f.get("template_id", "")), {})
            ch_type = str(data.get("channel_type", tpl.get("kind", "smoke")))
            val = int(data.get("value", 0))
            universe.set_fixture_trigger(
                int(f["start_address"]),
                list(tpl.get("channels", [])),
                ch_type,
                val,
                int(tpl.get("pixel_count", 1)),
            )
            return await self.request_success(data={"universe": universe.get_snapshot()})

        return await self.invalid_request(f"Unknown DMX action: {action}")
