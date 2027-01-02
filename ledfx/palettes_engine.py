from __future__ import annotations

import math
import re
from collections.abc import Mapping

BAND_KEYS: tuple[str, ...] = ("low", "low_mid", "high_mid", "high")
ALL_SLOT_KEYS: tuple[str, ...] = ("bg", "low", "low_mid", "high_mid", "high")
AUTO_ALT_MAP: dict[str, str] = {
    "low": "high_mid",
    "low_mid": "high",
    "high_mid": "low",
    "high": "low_mid",
}
HEX6_RE = re.compile(r"^#[0-9a-f]{6}$", re.IGNORECASE)
HEX6_FIND_RE = re.compile(r"#[0-9a-f]{6}", re.IGNORECASE)
HEX3_RE = re.compile(r"^#([0-9a-f]{3})$", re.IGNORECASE)
RGB_RE = re.compile(
    r"^rgba?\(\s*([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)(?:\s*,\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+))?\s*\)$",
    re.IGNORECASE,
)

BASE_COLOR_TUBE_EFFECTS: frozenset[str] = frozenset(
    {
        "tube_beat_flash",
        "tube_tide",
        "tube_echo",
        "tube_halo",
        "tube_fluorescent",
        "tube_amp_glow",
        "tube_reese_swell",
        "tube_break_relay",
        "tube_band_play",
        "tube_twinkle",
        "tube_interference",
    }
)
NO_BG_EFFECTS: frozenset[str] = frozenset(
    {"tube_monolith_shadow", "singleColor", "filter"}
)


def _js_round(value: float) -> int:
    return math.floor(value + 0.5)


def norm_hex(val: object, fallback: str) -> str:
    if isinstance(val, str):
        s = val.strip().lower()
        if HEX6_RE.match(s):
            return s
    return fallback


def norm_hue_360(deg: object) -> int:
    if isinstance(deg, bool) or not isinstance(deg, (int, float)):
        return 0
    f = float(deg)
    if not math.isfinite(f):
        return 0
    return ((_js_round(f) % 360) + 360) % 360


def _oklch_to_lin_rgb(L: float, C: float, h_deg: float) -> tuple[float, float, float]:
    h_rad = (h_deg * math.pi) / 180.0
    a = C * math.cos(h_rad)
    b = C * math.sin(h_rad)
    l_ = L + 0.3963377774 * a + 0.2158037573 * b
    m_ = L - 0.1055613458 * a - 0.0638541728 * b
    s_ = L - 0.0894841775 * a - 1.2914855480 * b
    l3 = l_ * l_ * l_
    m3 = m_ * m_ * m_
    s3 = s_ * s_ * s_
    return (
        +4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3,
        -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3,
        -0.0041960863 * l3 - 0.7034186147 * m3 + 1.7076147010 * s3,
    )


def oklch_max_chroma(L: float, h_deg: float) -> float:
    if L <= 0.001 or L >= 0.999:
        return 0.0
    lo, hi = 0.0, 0.34
    for _ in range(8):
        mid = (lo + hi) * 0.5
        r, g, b = _oklch_to_lin_rgb(L, mid, h_deg)
        if (
            -1e-4 <= r <= 1.0001
            and -1e-4 <= g <= 1.0001
            and -1e-4 <= b <= 1.0001
        ):
            lo = mid
        else:
            hi = mid
    return lo


def _lin_to_srgb_byte(c: float) -> int:
    clamped = max(0.0, min(1.0, c))
    gamma = (
        12.92 * clamped
        if clamped <= 0.0031308
        else 1.055 * (clamped ** (1.0 / 2.4)) - 0.055
    )
    return max(0, min(255, _js_round(gamma * 255.0)))


def oklch_to_hex(l_pct: float, s_pct: float, h_deg: float) -> str:
    L = max(0.0, min(1.0, float(l_pct) / 100.0))
    s_frac = max(0.0, min(1.0, float(s_pct) / 100.0))
    h = ((float(h_deg) % 360.0) + 360.0) % 360.0
    C = oklch_max_chroma(L, h) * s_frac if s_frac > 0.001 else 0.0
    r_lin, g_lin, b_lin = _oklch_to_lin_rgb(L, C, h)
    return f"#{_lin_to_srgb_byte(r_lin):02x}{_lin_to_srgb_byte(g_lin):02x}{_lin_to_srgb_byte(b_lin):02x}"


def normalize_param_slots(
    raw_slots: object,
) -> dict[str, dict[str, object]]:
    defaults: dict[str, dict[str, object]] = {
        "bg": {"mode": "hue", "dh": 0.0, "s": 100.0, "l": 14.0, "hex": ""},
        "low": {"mode": "hue", "dh": 0.0, "s": 100.0, "l": 34.0, "hex": ""},
        "low_mid": {"mode": "hue", "dh": 0.0, "s": 100.0, "l": 48.0, "hex": ""},
        "high_mid": {"mode": "hue", "dh": 8.0, "s": 100.0, "l": 66.0, "hex": ""},
        "high": {"mode": "hue", "dh": 12.0, "s": 100.0, "l": 84.0, "hex": ""},
    }
    slots_map = raw_slots if isinstance(raw_slots, Mapping) else {}
    out: dict[str, dict[str, object]] = {}
    for k in ALL_SLOT_KEYS:
        d = defaults[k]
        src_obj = slots_map.get(k)
        src = src_obj if isinstance(src_obj, Mapping) else d
        mode_raw = str(src.get("mode", "hue"))
        mode = mode_raw if mode_raw in ("hue", "neutral", "fixed") else "hue"
        dh_raw = src.get("dh", d["dh"])
        s_raw = src.get("s", d["s"])
        l_raw = src.get("l", d["l"])
        dh = (
            max(-180.0, min(180.0, float(dh_raw)))
            if isinstance(dh_raw, (int, float)) and not isinstance(dh_raw, bool)
            else float(d["dh"])  # type: ignore[arg-type]
        )
        s = (
            max(0.0, min(100.0, float(s_raw)))
            if isinstance(s_raw, (int, float)) and not isinstance(s_raw, bool)
            else float(d["s"])  # type: ignore[arg-type]
        )
        l_val = (
            max(0.0, min(100.0, float(l_raw)))
            if isinstance(l_raw, (int, float)) and not isinstance(l_raw, bool)
            else float(d["l"])  # type: ignore[arg-type]
        )
        out[k] = {
            "mode": mode,
            "dh": dh,
            "s": s,
            "l": l_val,
            "hex": norm_hex(src.get("hex"), ""),
        }
    return out


def resolve_parametric_slot_hex(
    slot: Mapping[str, object], base_hue: float
) -> str:
    mode = str(slot.get("mode", "hue"))
    if mode == "fixed":
        return norm_hex(slot.get("hex"), "#ffffff")
    l_raw = slot.get("l", 50.0)
    l_val = float(l_raw) if isinstance(l_raw, (int, float)) else 50.0
    if mode == "neutral":
        return oklch_to_hex(l_val, 0.0, 0.0)
    s_raw = slot.get("s", 75.0)
    dh_raw = slot.get("dh", 0.0)
    s_val = float(s_raw) if isinstance(s_raw, (int, float)) else 75.0
    dh_val = float(dh_raw) if isinstance(dh_raw, (int, float)) else 0.0
    return oklch_to_hex(l_val, s_val, float(base_hue) + dh_val)


def resolve_parametric_palette(
    pal: Mapping[str, object], base_hue: float | None = None
) -> dict[str, object]:
    out = dict(pal)
    if out.get("kind") != "parametric":
        return out
    h = norm_hue_360(
        base_hue
        if base_hue is not None
        else out.get("default_hue", 210)
    )
    slots = normalize_param_slots(out.get("slots"))
    bg = resolve_parametric_slot_hex(slots["bg"], h)
    low = resolve_parametric_slot_hex(slots["low"], h)
    low_mid = resolve_parametric_slot_hex(slots["low_mid"], h)
    high_mid = resolve_parametric_slot_hex(slots["high_mid"], h)
    high = resolve_parametric_slot_hex(slots["high"], h)
    out.update(
        {
            "kind": "parametric",
            "slots": slots,
            "resolved_hue": h,
            "bg": bg,
            "low": low,
            "low_mid": low_mid,
            "high_mid": high_mid,
            "high": high,
            "colors": [low, low_mid, high_mid, high],
        }
    )
    return out


def normalize_palette_obj(
    raw: Mapping[str, object], base_hue: float | None = None
) -> dict[str, object]:
    kind = "parametric" if raw.get("kind") == "parametric" else "color"
    legacy_raw = raw.get("colors")
    legacy = (
        [
            c.strip().lower()
            for c in legacy_raw
            if isinstance(c, str) and HEX6_RE.match(c.strip())
        ]
        if isinstance(legacy_raw, list)
        else []
    )

    def pick(idx: int, fb: str) -> str:
        return legacy[min(idx, len(legacy) - 1)] if legacy else fb

    bg = norm_hex(raw.get("bg") or raw.get("bgColor"), pick(0, "#090b10"))
    low = norm_hex(raw.get("low"), pick(0, "#c2410c"))
    low_mid = norm_hex(
        raw.get("low_mid"), pick(1 if len(legacy) > 1 else 0, "#ea580c")
    )
    high_mid = norm_hex(
        raw.get("high_mid"),
        pick(2 if len(legacy) > 2 else max(0, len(legacy) - 1), "#f0a336"),
    )
    high = norm_hex(raw.get("high"), pick(max(0, len(legacy) - 1), "#ffe08a"))

    alt: dict[str, str] = {}
    alt_raw = raw.get("alt")
    if isinstance(alt_raw, Mapping):
        for k in BAND_KEYS:
            v = alt_raw.get(k)
            if isinstance(v, str) and HEX6_RE.match(v.strip()):
                alt[k] = v.strip().lower()

    default_hue = norm_hue_360(raw.get("default_hue", 210))
    obj: dict[str, object] = {
        "name": str(raw.get("name") or "Custom").strip() or "Custom",
        "kind": kind,
        "bg": bg,
        "low": low,
        "low_mid": low_mid,
        "high_mid": high_mid,
        "high": high,
        "alt": alt,
        "group": str(raw.get("group") or "").strip(),
        "variant_label": str(raw.get("variant_label") or "").strip(),
        "role_map": str(raw.get("role_map") or raw.get("roleMap") or "normal").strip()
        or "normal",
        "default_hue": default_hue,
        "slots": normalize_param_slots(raw.get("slots")) if kind == "parametric" else {},
        "colors": [low, low_mid, high_mid, high],
    }
    if kind == "parametric":
        h = (
            base_hue
            if base_hue is not None
            else (
                float(raw["resolved_hue"])
                if isinstance(raw.get("resolved_hue"), (int, float))
                else float(default_hue)
            )
        )
        return resolve_parametric_palette(obj, h)
    return obj


def to_gradient_string(colors: list[str]) -> str:
    lst = colors if colors else ["#ffffff"]
    n = len(lst)
    stops: list[str] = []
    for i, c in enumerate(lst):
        s = str(c or "").strip()
        r, g, b = 255, 255, 255
        if len(s) >= 7 and s.startswith("#") and HEX6_RE.match(s[:7]):
            r = int(s[1:3], 16)
            g = int(s[3:5], 16)
            b = int(s[5:7], 16)
        elif (m3 := HEX3_RE.match(s)) is not None:
            h3 = m3.group(1)
            r = int(h3[0] * 2, 16)
            g = int(h3[1] * 2, 16)
            b = int(h3[2] * 2, 16)
        elif (mr := RGB_RE.match(s)) is not None:
            r = max(0, min(255, _js_round(float(mr.group(1)))))
            g = max(0, min(255, _js_round(float(mr.group(2)))))
            b = max(0, min(255, _js_round(float(mr.group(3)))))
        pct = "0" if n == 1 else f"{(i / (n - 1)) * 100.0:.2f}"
        stops.append(f"rgb({r}, {g}, {b}) {pct}%")
    return f"linear-gradient(90deg, {', '.join(stops)})"


def band_slot_for_trigger(trigger: object) -> str:
    t = str(trigger or "").lower().strip()
    if t in ("bass", "lows", "low"):
        return "low"
    if t in ("beat", "low_mids", "low_mid"):
        return "low_mid"
    if t in ("high_mids", "high_mid", "mids", "mid"):
        return "high_mid"
    if t in ("highs", "high", "any_onset"):
        return "high"
    return "low_mid"


def _map_band_slot(slot: str, role_map: str) -> str:
    if role_map in ("reverse", "accent"):
        return {
            "low": "high",
            "low_mid": "high_mid",
            "high_mid": "low_mid",
            "high": "low",
        }.get(slot, slot)
    return slot


def _pick_band_color(pal: Mapping[str, object], trigger: object, role_map: str) -> str:
    slot = _map_band_slot(band_slot_for_trigger(trigger), role_map)
    return str(pal.get(slot) or pal.get("low_mid") or "#ffffff")


def _pick_alt_color(pal: Mapping[str, object], trigger: object, role_map: str) -> str:
    slot = _map_band_slot(band_slot_for_trigger(trigger), role_map)
    alt = pal.get("alt")
    if isinstance(alt, Mapping) and alt.get(slot):
        return str(alt[slot])
    auto_slot = AUTO_ALT_MAP.get(slot, "high")
    return str(pal.get(auto_slot) or pal.get("high") or "#ffffff")


def build_color_patch(
    eff_type: str,
    eff_config: Mapping[str, object],
    schema_props: Mapping[str, Mapping[str, object]],
    palette: Mapping[str, object],
    *,
    apply_bg: bool = True,
    base_hue: float | None = None,
    ignore_slot_overrides: bool = False,
) -> dict[str, object]:
    """Exact Python mirror of ``buildColorPatch`` in ``ledfx_control/palettes.js``."""
    pal = normalize_palette_obj(palette, base_hue=base_hue)
    has_keys = set(eff_config.keys()) | set(schema_props.keys())

    def has(k: str) -> bool:
        return k in has_keys

    role_map = str(pal.get("role_map") or "normal")
    c_bg = str(pal["bg"])
    c_low = _pick_band_color(pal, "low", role_map)
    c_low_mid = _pick_band_color(pal, "low_mid", role_map)
    c_high_mid = _pick_band_color(pal, "high_mid", role_map)
    c_high = _pick_band_color(pal, "high", role_map)

    band_colors = (
        [str(pal["high"]), str(pal["high_mid"]), str(pal["low_mid"]), str(pal["low"])]
        if role_map in ("reverse", "accent")
        else [str(pal["low"]), str(pal["low_mid"]), str(pal["high_mid"]), str(pal["high"])]
    )
    grad = to_gradient_string(band_colors)
    patch: dict[str, object] = {}

    if has("gradient"):
        patch["gradient"] = grad
    if has("use_gradient"):
        patch["use_gradient"] = True
    pg_prop = schema_props.get("power_gradient")
    if has("power_gradient") and not (
        isinstance(pg_prop, Mapping) and isinstance(pg_prop.get("enum"), list)
    ):
        patch["power_gradient"] = grad

    if (
        apply_bg
        and has("background_color")
        and eff_type not in BASE_COLOR_TUBE_EFFECTS
        and eff_type not in NO_BG_EFFECTS
    ):
        is_grad_eff = has("gradient") or (
            has("power_gradient")
            and not (
                isinstance(pg_prop, Mapping)
                and isinstance(pg_prop.get("enum"), list)
            )
        )
        bg_bri_raw = eff_config.get(
            "background_brightness",
            schema_props.get("background_brightness", {}).get("default", 1.0),
        )
        bg_bri = (
            float(bg_bri_raw)
            if isinstance(bg_bri_raw, (int, float))
            and not isinstance(bg_bri_raw, bool)
            else 1.0
        )
        if not is_grad_eff or bg_bri > 0.1:
            patch["background_color"] = c_bg

    # Generic / classic effect color fields
    generic_map: tuple[tuple[str, str], ...] = (
        ("color_lows", c_low),
        ("color_mids", c_high_mid),
        ("color_high", c_high),
        ("lows_color", c_low),
        ("mids_color", c_high_mid),
        ("high_color", c_high),
        ("color_low", c_low),
        ("color_min", c_low),
        ("color_max", c_high),
        ("color_peak", c_high),
        ("peak_color", c_high),
        ("sparks_color", c_high),
        ("sparkle_color", c_high),
        ("low_band", c_low),
        ("mid_band", c_high_mid),
        ("high_band", c_high),
        ("color_beat", c_low_mid),
        ("color_bar", _pick_alt_color(pal, "beat", role_map)),
        ("center_color", c_high),
        ("edge_color", c_low),
        ("color_scan", c_low_mid),
        ("strobe_color", c_high),
        ("pixel_color", c_high),
        ("hit_color", c_high),
        ("text_color", c_high),
        ("color", c_low_mid),
        ("flash_color", c_high),
    )
    for k, col in generic_map:
        if has(k):
            patch[k] = col

    if has("color_high_mid"):
        if has("color_mid"):
            patch["color_mid"] = c_low_mid
        patch["color_high_mid"] = c_high_mid
    elif has("color_mid"):
        patch["color_mid"] = c_high_mid

    # Trigger-driven tube effect mappings
    if eff_type == "tube_beat_flash":
        t1 = eff_config.get("trigger_source") or "beat"
        t2 = eff_config.get("flash_2_trigger") or "highs"
        if apply_bg:
            patch["base_color"] = c_bg
        patch["flash_color"] = _pick_band_color(pal, t1, role_map)
        patch["flash_alt_color"] = _pick_alt_color(pal, t1, role_map)
        patch["flash_2_color"] = _pick_band_color(pal, t2, role_map)
    elif eff_type == "tube_tide":
        tb = eff_config.get("audio_band") or "lows"
        ab = eff_config.get("accent_band") or "highs"
        if apply_bg:
            patch["base_color"] = c_bg
        patch["tide_color"] = _pick_band_color(pal, tb, role_map)
        patch["accent_color"] = _pick_band_color(pal, ab, role_map)
    elif eff_type == "tube_echo":
        rt = eff_config.get("ripple_trigger") or "beat"
        bt = eff_config.get("bloom_trigger") or "highs"
        if apply_bg:
            patch["base_color"] = c_bg
        patch["ripple_color"] = _pick_band_color(pal, rt, role_map)
        patch["ripple_alt_color"] = _pick_alt_color(pal, rt, role_map)
        patch["bloom_color"] = _pick_band_color(pal, bt, role_map)
    elif eff_type == "tube_halo":
        hb = eff_config.get("halo_band") or "lows"
        cb = eff_config.get("curtain_band") or "high_mids"
        sb = eff_config.get("shimmer_band") or "highs"
        if apply_bg:
            patch["base_color"] = c_bg
        patch["halo_color"] = _pick_band_color(pal, hb, role_map)
        patch["halo_mid_color"] = _pick_band_color(pal, cb, role_map)
        patch["shimmer_color"] = _pick_band_color(pal, sb, role_map)
    elif eff_type == "tube_fluorescent":
        wb = str(eff_config.get("wave_band") or "bass")
        t1 = eff_config.get("trigger_source") or "highs"
        t2_raw = eff_config.get("element_2_trigger") or "beat"
        t2 = "high_mids" if t2_raw == "continuous" else t2_raw
        if apply_bg:
            patch["base_color"] = c_bg
        patch["wave_color"] = _pick_band_color(
            pal, "low" if wb == "none" else wb, role_map
        )
        patch["tube_color"] = _pick_band_color(pal, t1, role_map)
        if eff_config.get("alt_tube_color"):
            patch["tube_alt_color"] = _pick_alt_color(pal, t1, role_map)
        if eff_config.get("element_2_enabled") is not False:
            same_slot = band_slot_for_trigger(t2) == band_slot_for_trigger(t1)
            patch["element_2_color"] = (
                _pick_alt_color(pal, t2, role_map)
                if same_slot
                else _pick_band_color(pal, t2, role_map)
            )
    elif eff_type == "tube_amp_glow":
        db = eff_config.get("drive_band") or "low_mids"
        if apply_bg:
            patch["ember_color"] = c_bg
        patch["filament_color"] = _pick_band_color(pal, db, role_map)
        patch["bloom_color"] = c_high_mid
        patch["spark_color"] = c_high
    elif eff_type == "tube_reese_swell":
        if apply_bg:
            patch["base_color"] = c_bg
        patch["sub_color"] = c_low
        patch["reese_color"] = c_high_mid
    elif eff_type == "tube_break_relay":
        if apply_bg:
            patch["base_color"] = c_bg
        patch["kick_color"] = c_low_mid
        patch["snare_color"] = c_high_mid
        patch["hat_color"] = c_high
    elif eff_type == "tube_band_play":
        band = eff_config.get("band") or "lows"
        if apply_bg:
            patch["base_color"] = c_bg
        patch["color"] = _pick_band_color(pal, band, role_map)
    elif eff_type == "tube_twinkle":
        if apply_bg:
            patch["base_color"] = c_bg
        patch["ring_color"] = c_low_mid
        patch["ring_alt_color"] = c_high_mid
        patch["twinkle_color"] = c_high
        patch["twinkle_alt_color"] = _pick_alt_color(pal, "high", role_map)
    elif eff_type == "tube_monolith_shadow":
        if apply_bg:
            patch["base_color"] = c_bg
        patch["accent_color"] = _pick_band_color(
            pal, eff_config.get("spark_trigger") or "highs", role_map
        )
        if eff_config.get("spark_2_enabled"):
            patch["spark_2_color"] = _pick_band_color(
                pal, eff_config.get("spark_2_trigger") or "high_mids", role_map
            )
        sc = eff_config.get("shadow_color")
        if sc and str(sc).lower() != "#000000":
            patch["shadow_color"] = _pick_band_color(
                pal, eff_config.get("carve_trigger") or "lows", role_map
            )
    elif eff_type == "tube_interference":
        if apply_bg:
            patch["base_color"] = c_bg
        patch["wave_a_color"] = c_low
        patch["wave_b_color"] = c_high_mid
        patch["pulse_color"] = c_low_mid
        patch["grain_color"] = c_high

    # Per-scene / per-virtual palette_slots overrides
    slot_overrides = (
        eff_config.get("palette_slots")
        if not ignore_slot_overrides
        and isinstance(eff_config.get("palette_slots"), Mapping)
        else None
    )
    if isinstance(slot_overrides, Mapping):
        for color_key, raw_slot in slot_overrides.items():
            if not isinstance(color_key, str) or not has(color_key):
                continue
            slot = str(raw_slot or "").lower().strip()
            if not slot or slot == "auto":
                continue
            if slot in ("fixed", "locked"):
                patch.pop(color_key, None)
            elif slot == "bg":
                if apply_bg:
                    patch[color_key] = c_bg
                else:
                    patch.pop(color_key, None)
            elif slot in ("low", "low_mid", "high_mid", "high"):
                patch[color_key] = _pick_band_color(pal, slot, role_map)

    raw_roll = pal.get("roll")
    if (
        has("gradient_roll")
        and isinstance(raw_roll, (int, float))
        and not isinstance(raw_roll, bool)
        and math.isfinite(float(raw_roll))
    ):
        patch["gradient_roll"] = float(raw_roll)

    return patch


def _hex_to_hsl(hex_str: str) -> tuple[float, float, float]:
    h = norm_hex(hex_str, "#000000")
    r = int(h[1:3], 16) / 255.0
    g = int(h[3:5], 16) / 255.0
    b = int(h[5:7], 16) / 255.0
    mx = max(r, g, b)
    mn = min(r, g, b)
    l_val = (mx + mn) / 2.0
    if mx == mn:
        return (0.0, 0.0, l_val * 100.0)
    d = mx - mn
    s = d / (2.0 - mx - mn) if l_val > 0.5 else d / (mx + mn)
    if mx == r:
        hue = (g - b) / d + (6.0 if g < b else 0.0)
    elif mx == g:
        hue = (b - r) / d + 2.0
    else:
        hue = (r - g) / d + 4.0
    return (hue * 60.0, s * 100.0, l_val * 100.0)


def _hsl_to_hex(h_deg: float, s_pct: float, l_pct: float) -> str:
    h = ((float(h_deg) % 360.0) + 360.0) % 360.0 / 360.0
    s = max(0.0, min(100.0, float(s_pct))) / 100.0
    l_val = max(0.0, min(100.0, float(l_pct))) / 100.0
    if s == 0.0:
        v = max(0, min(255, _js_round(l_val * 255.0)))
        return f"#{v:02x}{v:02x}{v:02x}"
    q = l_val * (1.0 + s) if l_val < 0.5 else l_val + s - l_val * s
    p = 2.0 * l_val - q

    def hue2rgb(t: float) -> float:
        if t < 0.0:
            t += 1.0
        if t > 1.0:
            t -= 1.0
        if t < 1.0 / 6.0:
            return p + (q - p) * 6.0 * t
        if t < 1.0 / 2.0:
            return q
        if t < 2.0 / 3.0:
            return p + (q - p) * (2.0 / 3.0 - t) * 6.0
        return p

    r = max(0, min(255, _js_round(hue2rgb(h + 1.0 / 3.0) * 255.0)))
    g = max(0, min(255, _js_round(hue2rgb(h) * 255.0)))
    b = max(0, min(255, _js_round(hue2rgb(h - 1.0 / 3.0) * 255.0)))
    return f"#{r:02x}{g:02x}{b:02x}"


def shift_hex_hue(hex_str: str, deg: float) -> str:
    if not deg or not isinstance(hex_str, str) or not HEX6_RE.match(hex_str.strip()):
        return hex_str
    h, s, l_val = _hex_to_hsl(hex_str.strip())
    if s < 2.0:
        return hex_str.strip().lower()
    return _hsl_to_hex(h + deg, s, l_val)


def _shift_rgb_match(match: re.Match[str], deg: float) -> str:
    r = max(0, min(255, _js_round(float(match.group(1)))))
    g = max(0, min(255, _js_round(float(match.group(2)))))
    b = max(0, min(255, _js_round(float(match.group(3)))))
    shifted = shift_hex_hue(f"#{r:02x}{g:02x}{b:02x}", deg)
    sr = int(shifted[1:3], 16)
    sg = int(shifted[3:5], 16)
    sb = int(shifted[5:7], 16)
    return f"rgb({sr}, {sg}, {sb})"


_RGB_INLINE_RE = re.compile(
    r"rgb\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*\)",
    re.IGNORECASE,
)


def apply_hue_shift_to_config(
    config: Mapping[str, object],
    deg: float,
) -> dict[str, object]:
    """Rotate hue of non-locked color hex fields and inline gradient strings."""
    if abs(float(deg)) < 0.5:
        return {}
    slot_overrides = config.get("palette_slots")
    locked: set[str] = set()
    if isinstance(slot_overrides, Mapping):
        for k, v in slot_overrides.items():
            if isinstance(k, str) and str(v or "").lower().strip() in (
                "fixed",
                "locked",
            ):
                locked.add(k)

    patch: dict[str, object] = {}
    for k, v in config.items():
        if k in locked or not isinstance(v, str):
            continue
        s = v.strip()
        if HEX6_RE.match(s):
            shifted = shift_hex_hue(s, deg)
            if shifted != s.lower():
                patch[k] = shifted
        elif "gradient(" in s:
            shifted_grad = HEX6_FIND_RE.sub(
                lambda m: shift_hex_hue(m.group(0), deg), s
            )
            shifted_grad = _RGB_INLINE_RE.sub(
                lambda m: _shift_rgb_match(m, deg), shifted_grad
            )
            if shifted_grad != s:
                patch[k] = shifted_grad
    return patch
