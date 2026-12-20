from __future__ import annotations

import logging
import math
import re
from json import JSONDecodeError
from typing import TYPE_CHECKING

from aiohttp import web
from pydantic import ValidationError

from ledfx.api import RestEndpoint
from ledfx.configuration.models import ColorPalette, ParametricSlot
from ledfx.errors import ensure_writable

if TYPE_CHECKING:
    from ledfx.core import LedFxCore

_LOGGER = logging.getLogger(__name__)

_HEX_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
_VALID_ALT_KEYS = frozenset({"low", "low_mid", "high_mid", "high"})
_VALID_SLOT_KEYS = frozenset({"bg", "low", "low_mid", "high_mid", "high"})
_VALID_SLOT_MODES = frozenset({"hue", "neutral", "fixed"})


def _clamp_float(val: object, lo: float, hi: float, fallback: float) -> float:
    if isinstance(val, (int, float)) and not isinstance(val, bool):
        f = float(val)
        if math.isfinite(f):
            return max(lo, min(hi, f))
    return fallback


def _normalize_slots(raw_slots: object) -> dict[str, ParametricSlot]:
    out: dict[str, ParametricSlot] = {}
    if not isinstance(raw_slots, dict):
        return out
    for k, v in raw_slots.items():
        ks = str(k)
        if ks not in _VALID_SLOT_KEYS or not isinstance(v, dict):
            continue
        raw_mode = str(v.get("mode", "hue") or "hue").strip().lower()
        mode: str = raw_mode if raw_mode in _VALID_SLOT_MODES else "hue"
        dh = _clamp_float(v.get("dh"), -180.0, 180.0, 0.0)
        s = _clamp_float(v.get("s"), 0.0, 100.0, 75.0)
        l_val = _clamp_float(v.get("l"), 0.0, 100.0, 50.0)
        hex_raw = v.get("hex")
        hex_clean = (
            hex_raw.strip().lower()
            if isinstance(hex_raw, str) and _HEX_RE.match(hex_raw.strip())
            else ""
        )
        out[ks] = ParametricSlot(
            mode=mode,  # type: ignore[arg-type]
            dh=dh,
            s=s,
            l=l_val,
            hex=hex_clean,
        )
    return out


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
        f = float(roll_raw)
        if math.isfinite(f):
            roll_val = f

    raw_kind = str(raw.get("kind", "color") or "color").strip().lower()
    kind = "parametric" if raw_kind == "parametric" else "color"
    default_hue = _clamp_float(raw.get("default_hue"), 0.0, 360.0, 210.0)
    slots = _normalize_slots(raw.get("slots")) if kind == "parametric" else {}

    return ColorPalette(
        name=name,
        kind=kind,  # type: ignore[arg-type]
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
        default_hue=default_hue,
        slots=slots,
    )


def _sort_palettes(items: list[ColorPalette]) -> list[ColorPalette]:
    return sorted(items, key=lambda p: p.name.casefold())


def default_parametric_palettes() -> list[ColorPalette]:
    """Return built-in parametric palette recipes driven by a live Base Hue."""

    def _slot(
        mode: str = "hue",
        dh: float = 0.0,
        s: float = 75.0,
        l_val: float = 50.0,
        hex_val: str = "",
    ) -> ParametricSlot:
        return ParametricSlot(
            mode=mode,  # type: ignore[arg-type]
            dh=dh,
            s=s,
            l=l_val,
            hex=hex_val,
        )

    recipes: list[tuple[str, float, dict[str, ParametricSlot]]] = [
        (
            "Steel",
            215.0,
            {
                "bg": _slot("hue", 0, 65, 14),
                "low": _slot("hue", 0, 72, 34),
                "low_mid": _slot("hue", 0, 80, 48),
                "high_mid": _slot("hue", 4, 78, 68),
                "high": _slot("hue", 6, 48, 88),
            },
        ),
        (
            "Drift",
            185.0,
            {
                "bg": _slot("hue", -14, 72, 13),
                "low": _slot("hue", -8, 82, 34),
                "low_mid": _slot("hue", 0, 88, 48),
                "high_mid": _slot("hue", 24, 88, 64),
                "high": _slot("hue", 44, 82, 82),
            },
        ),
        (
            "Split",
            18.0,
            {
                "bg": _slot("hue", 0, 58, 12),
                "low": _slot("hue", 0, 92, 46),
                "low_mid": _slot("hue", 20, 96, 56),
                "high_mid": _slot("hue", 180, 92, 54),
                "high": _slot("hue", -162, 92, 72),
            },
        ),
        (
            "Triadic",
            275.0,
            {
                "bg": _slot("hue", 0, 62, 14),
                "low": _slot("hue", 0, 88, 46),
                "low_mid": _slot("hue", 45, 92, 56),
                "high_mid": _slot("hue", 130, 92, 62),
                "high": _slot("hue", -135, 90, 74),
            },
        ),
        (
            "Concrete",
            25.0,
            {
                "bg": _slot("neutral", 0, 0, 14),
                "low": _slot("neutral", 0, 0, 34),
                "low_mid": _slot("neutral", 0, 0, 52),
                "high_mid": _slot("hue", 0, 94, 56),
                "high": _slot("hue", 12, 86, 78),
            },
        ),
        (
            "Mania White",
            275.0,
            {
                "bg": _slot("hue", 0, 85, 28),
                "low": _slot("neutral", 0, 0, 100),
                "low_mid": _slot("neutral", 0, 0, 100),
                "high_mid": _slot("neutral", 0, 0, 100),
                "high": _slot("neutral", 0, 0, 100),
            },
        ),
        (
            "Mania Slate",
            310.0,
            {
                "bg": _slot("neutral", 0, 0, 62),
                "low": _slot("hue", 0, 96, 56),
                "low_mid": _slot("hue", 0, 96, 56),
                "high_mid": _slot("hue", -42, 96, 52),
                "high": _slot("hue", -42, 96, 52),
            },
        ),
        (
            "Ember",
            16.0,
            {
                "bg": _slot("hue", -8, 86, 13),
                "low": _slot("hue", 0, 94, 28),
                "low_mid": _slot("hue", 10, 96, 42),
                "high_mid": _slot("hue", 22, 98, 54),
                "high": _slot("hue", 34, 96, 66),
            },
        ),
    ]
    return [
        ColorPalette(
            name=name,
            kind="parametric",
            default_hue=default_hue,
            slots=slots,
            builtin=True,
        )
        for name, default_hue, slots in recipes
    ]


def default_palettes() -> list[ColorPalette]:
    """Return the built-in semantic 4-band + BG color and parametric palettes."""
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
    color_pals = [
        ColorPalette(
            name=name,
            kind="color",
            bg=bg,
            low=low,
            low_mid=low_mid,
            high_mid=high_mid,
            high=high,
            builtin=True,
        )
        for name, bg, low, low_mid, high_mid, high in rows
    ]
    return _sort_palettes(color_pals + default_parametric_palettes())


def ensure_palettes(ledfx: LedFxCore) -> list[ColorPalette]:
    """Ensure `ledfx.config.palettes` is populated with defaults (and parametric recipes)."""
    palettes = list(ledfx.config.palettes)
    changed = False
    if not palettes:
        palettes = default_palettes()
        changed = True
    elif not any(p.kind == "parametric" for p in palettes):
        existing_names = {p.name.casefold() for p in palettes}
        for dp in default_parametric_palettes():
            if dp.name.casefold() not in existing_names:
                palettes.append(dp)
                existing_names.add(dp.name.casefold())
                changed = True
        if changed:
            palettes = _sort_palettes(palettes)
    if changed:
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
