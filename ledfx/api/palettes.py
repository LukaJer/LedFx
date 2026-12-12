from __future__ import annotations

import logging
import re
from json import JSONDecodeError
from typing import TYPE_CHECKING

from aiohttp import web
from pydantic import ValidationError

from ledfx.api import RestEndpoint
from ledfx.configuration.models import ColorPalette
from ledfx.errors import ensure_writable

if TYPE_CHECKING:
    from ledfx.core import LedFxCore

_LOGGER = logging.getLogger(__name__)

_HEX_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
_VALID_ALT_KEYS = frozenset({"low", "low_mid", "high_mid", "high"})


def _norm_hex(val: object, fallback: str) -> str:
    if isinstance(val, str):
        s = val.strip().lower()
        if _HEX_RE.match(s):
            return s
    return fallback


def _normalize_palette(raw: dict[str, object]) -> ColorPalette:
    """Validate and normalize a raw palette dict into a ColorPalette."""
    raw_name = raw.get("name")
    name = raw_name.strip() if isinstance(raw_name, str) else ""
    if not name:
        raise ValueError("Palette name is required")

    # Backwards-compat: support legacy `colors: [c0, c1, c2, c3]` payloads.
    legacy_colors = raw.get("colors")
    c_list: list[str] = []
    if isinstance(legacy_colors, list):
        for item in legacy_colors:
            if isinstance(item, str) and _HEX_RE.match(item.strip()):
                c_list.append(item.strip().lower())

    def _legacy_pick(idx: int, fallback: str) -> str:
        if not c_list:
            return fallback
        return c_list[min(idx, len(c_list) - 1)]

    bg = _norm_hex(raw.get("bg") or raw.get("bgColor"), _legacy_pick(0, "#090b10"))
    low = _norm_hex(raw.get("low"), _legacy_pick(0, "#c2410c"))
    low_mid = _norm_hex(
        raw.get("low_mid"), _legacy_pick(1 if len(c_list) > 1 else 0, "#ea580c")
    )
    high_mid = _norm_hex(
        raw.get("high_mid"),
        _legacy_pick(2 if len(c_list) > 2 else len(c_list) - 1, "#f0a336"),
    )
    high = _norm_hex(raw.get("high"), _legacy_pick(len(c_list) - 1, "#ffe08a"))

    alt_clean: dict[str, str] = {}
    raw_alt = raw.get("alt")
    if isinstance(raw_alt, dict):
        for k, v in raw_alt.items():
            if k in _VALID_ALT_KEYS and isinstance(v, str) and _HEX_RE.match(v.strip()):
                alt_clean[str(k)] = v.strip().lower()

    roll_raw = raw.get("roll")
    roll_val: float | None = None
    if isinstance(roll_raw, (int, float)) and not isinstance(roll_raw, bool):
        roll_val = float(roll_raw)

    return ColorPalette(
        name=name,
        bg=bg,
        low=low,
        low_mid=low_mid,
        high_mid=high_mid,
        high=high,
        alt=alt_clean,
        group=str(raw.get("group", "") or "").strip(),
        variant_label=str(raw.get("variant_label", "") or "").strip(),
        role_map=str(raw.get("role_map") or raw.get("roleMap") or "normal").strip()
        or "normal",
        roll=roll_val,
        builtin=bool(raw.get("builtin", False)),
    )


def _sort_palettes(items: list[ColorPalette]) -> list[ColorPalette]:
    return sorted(items, key=lambda p: p.name.casefold())


def default_palettes() -> list[ColorPalette]:
    """Return the built-in semantic 4-band + BG palettes (all standalone by default)."""
    rows: list[tuple[str, str, str, str, str, str]] = [
        # (name, bg, low, low_mid, high_mid, high)
        ("Warm Amber", "#240901", "#8a2b06", "#c2410c", "#f0a336", "#ffe08a"),
        ("Cold Steel", "#06101f", "#143866", "#1d4e89", "#5aa9e6", "#c9e4ff"),
        ("Neon Punch", "#1c051a", "#7e22ce", "#c026d3", "#ff2e88", "#ff8ad8"),
        ("Forest", "#062111", "#0f4d28", "#1f7a3f", "#5fbf6b", "#c7f2c1"),
        ("Violet Haze", "#100824", "#3b1475", "#5b21b6", "#8b5cf6", "#ddd6fe"),
        ("Sunset", "#240310", "#7c0a2b", "#b3123f", "#ff5e3a", "#ffb37a"),
        ("Aqua Acid", "#021c1c", "#065f5b", "#0d9488", "#2dd4bf", "#d9f99d"),
        ("Cyberpunk", "#06081f", "#1e3a8a", "#2563eb", "#ec4899", "#22d3ee"),
        ("Crimson Club", "#1a0006", "#6b0f1a", "#991b1b", "#ef4444", "#fecaca"),
        ("Ultraviolet", "#0d021f", "#4c1d95", "#7c3aed", "#d946ef", "#67e8f9"),
        ("Gold Rush", "#170d00", "#633808", "#a16207", "#eab308", "#fef08a"),
        ("Ice Mint", "#051d2e", "#0369a1", "#0284c7", "#38bdf8", "#a7f3d0"),
        ("Lava", "#140300", "#6e2208", "#c2410c", "#f97316", "#fde047"),
        ("Techno White", "#0d0d10", "#3f3f46", "#71717a", "#d4d4d8", "#ffffff"),
        ("Miami", "#121030", "#6d28d9", "#ec4899", "#f472b6", "#2dd4bf"),
        ("Disco", "#160829", "#7c3aed", "#ec4899", "#fbbf24", "#22d3ee"),
        ("Emerald", "#011c16", "#065f46", "#047857", "#10b981", "#a7f3d0"),
        ("Police", "#07091f", "#cc0018", "#ff3b00", "#0044ff", "#00a6ff"),
        ("Fire & Ice", "#080d1a", "#cc1b00", "#ff7700", "#0066ff", "#00d9ff"),
        ("Laser Mint", "#140414", "#cc0066", "#ff4da6", "#00d4aa", "#00ff9d"),
        ("Solar Storm", "#140824", "#d94800", "#ffb700", "#6200ea", "#b347ff"),
        ("Toxic Voltage", "#0c031a", "#5ec400", "#00e676", "#7c00ff", "#d500f9"),
        ("Club Ember", "#1a040c", "#be123c", "#fb7185", "#0284c7", "#38bdf8"),
        ("Berghain Strobe", "#09090b", "#71717a", "#d4d4d8", "#b91c1c", "#ffffff"),
        ("Acid 303", "#021c1c", "#0f766e", "#14b8a6", "#a3e635", "#ecfccb"),
        ("Industrial Steel", "#0f172a", "#334155", "#64748b", "#f97316", "#fbbf24"),
        ("Dark Warehouse", "#09090b", "#3b0764", "#7e22ce", "#e11d48", "#fb7185"),
        ("Cold Laser", "#08121a", "#475569", "#94a3b8", "#06b6d4", "#e2e8f0"),
        ("Sodium Concrete", "#141417", "#3f3f46", "#71717a", "#ea580c", "#fdba74"),
        ("Hardgroove", "#180412", "#b91c1c", "#f97316", "#7c3aed", "#c084fc"),
        ("Subzero Pulse", "#080e1c", "#1e3a8a", "#1d4ed8", "#93c5fd", "#ffffff"),
        ("Deep Ember", "#240300", "#5c0800", "#991b00", "#e83b00", "#ff7a33"),
        ("Campfire", "#2b0500", "#7a0e00", "#b82400", "#ff6a00", "#ffb347"),
        ("Molten Gold", "#290a00", "#8c1e00", "#cc4400", "#ff9900", "#ffe066"),
        ("Smoldering Coal", "#1a0200", "#3d0400", "#7a1200", "#c42400", "#ff5722"),
        ("Sunset Ember", "#260300", "#6b0a00", "#b32400", "#ff4d00", "#ff944d"),
        ("Amber Glow", "#290700", "#731300", "#b83200", "#ff7b00", "#ffc266"),
        ("Nocturne Streetlamp", "#070b14", "#1a2f4b", "#3b5978", "#e8872a", "#ffd7a8"),
        ("Miss You Mist", "#0a0d12", "#2e3b4e", "#52657d", "#7a94a6", "#d9e6f2"),
        ("Vamp Noir", "#090408", "#3b0a1a", "#7a122c", "#b81d3a", "#ff8c42"),
        ("Abyssal Echo", "#020b12", "#063b4d", "#0b6e78", "#12a89d", "#7ef9ff"),
        ("Submerged Moss", "#030f0c", "#0b4236", "#137a5e", "#1fd190", "#c8fff0"),
        ("Midnight Surface", "#050816", "#162c6b", "#245294", "#3a7ca5", "#d6eeff"),
    ]
    return _sort_palettes(
        [
            ColorPalette(
                name=name,
                bg=bg,
                low=low,
                low_mid=low_mid,
                high_mid=high_mid,
                high=high,
                builtin=True,
            )
            for name, bg, low, low_mid, high_mid, high in rows
        ]
    )


def ensure_palettes(ledfx: LedFxCore) -> list[ColorPalette]:
    """Ensure `ledfx.config.palettes` is populated with defaults if empty."""
    palettes = ledfx.config.palettes
    if not palettes:
        palettes = default_palettes()
        ledfx.config.palettes = palettes
        if not ledfx.config_store.read_only:
            ledfx.config_store.request_save()
    return palettes


class PalettesEndpoint(RestEndpoint):
    """REST API for managing semantic 4-band + BG color palettes in config.json."""

    ENDPOINT_PATH = "/api/palettes"

    async def get(self) -> web.Response:
        palettes = ensure_palettes(self._ledfx)
        return await self.bare_request_success(
            {
                "status": "success",
                "palettes": [p.model_dump() for p in palettes],
            }
        )

    async def post(self, request: web.Request) -> web.Response:
        ensure_writable(self._ledfx)
        try:
            data = await request.json()
        except JSONDecodeError:
            return await self.json_decode_error()
        if not isinstance(data, dict):
            return await self.invalid_request("Request body must be a JSON object")

        action = str(data.get("action", "upsert")).strip().lower()
        palettes = list(ensure_palettes(self._ledfx))

        if action == "upsert":
            raw_pal = data.get("palette")
            if not isinstance(raw_pal, dict):
                return await self.invalid_request("Missing 'palette' object")
            prev_name = str(data.get("prev_name", "") or "").strip()
            try:
                pal = _normalize_palette(raw_pal)
            except (ValueError, ValidationError) as exc:
                return await self.invalid_request(str(exc))

            target_names = {pal.name.casefold()}
            if prev_name:
                target_names.add(prev_name.casefold())
            palettes = [p for p in palettes if p.name.casefold() not in target_names]
            palettes.append(pal)
            palettes = _sort_palettes(palettes)
            self._ledfx.config.palettes = palettes
            self._ledfx.config_store.request_save()
            return await self.bare_request_success(
                {
                    "status": "success",
                    "palette": pal.model_dump(),
                    "palettes": [p.model_dump() for p in palettes],
                }
            )

        if action == "delete":
            name = str(data.get("name", "") or "").strip()
            if not name:
                return await self.invalid_request("Missing palette 'name'")
            before = len(palettes)
            palettes = [p for p in palettes if p.name.casefold() != name.casefold()]
            if len(palettes) == before:
                return await self.invalid_request(f"Palette '{name}' not found")
            self._ledfx.config.palettes = palettes
            self._ledfx.config_store.request_save()
            return await self.bare_request_success(
                {
                    "status": "success",
                    "palettes": [p.model_dump() for p in palettes],
                }
            )

        if action == "restore_defaults":
            existing_names = {p.name.casefold() for p in palettes}
            added = 0
            for dp in default_palettes():
                if dp.name.casefold() not in existing_names:
                    palettes.append(dp)
                    existing_names.add(dp.name.casefold())
                    added += 1
            palettes = _sort_palettes(palettes)
            self._ledfx.config.palettes = palettes
            self._ledfx.config_store.request_save()
            return await self.bare_request_success(
                {
                    "status": "success",
                    "added": added,
                    "palettes": [p.model_dump() for p in palettes],
                }
            )

        if action == "bulk_save":
            raw_list = data.get("palettes")
            if not isinstance(raw_list, list):
                return await self.invalid_request("Missing 'palettes' list")
            dedup: dict[str, ColorPalette] = {}
            try:
                for item in raw_list:
                    if not isinstance(item, dict):
                        continue
                    pal = _normalize_palette(item)
                    dedup[pal.name.casefold()] = pal
            except (ValueError, ValidationError) as exc:
                return await self.invalid_request(str(exc))
            palettes = _sort_palettes(list(dedup.values()))
            self._ledfx.config.palettes = palettes
            self._ledfx.config_store.request_save()
            return await self.bare_request_success(
                {
                    "status": "success",
                    "palettes": [p.model_dump() for p in palettes],
                }
            )

        return await self.invalid_request(f"Unknown action '{action}'")
