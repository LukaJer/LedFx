from __future__ import annotations

import math
from collections.abc import Mapping
from dataclasses import dataclass


@dataclass(frozen=True)
class ScalingRule:
    role: str  # "speed" | "gap" | "decay" | "sens"
    inv: bool = False
    max_mult: float | None = None
    min_mult: float | None = None
    min_clamp: float | None = None
    max_clamp: float | None = None
    skip_if_zero: bool = False


# Exact mirror of KEY_ROLE_DEFAULTS in ledfx_control/energy-scaling.js (Plan A2 Wave 1)
KEY_ROLE_DEFAULTS: dict[str, ScalingRule] = {
    # Motion speed (direct: higher = faster)
    "speed": ScalingRule("speed", inv=False),
    "scroll_per_sec": ScalingRule("speed", inv=False),
    "gradient_speed": ScalingRule("speed", inv=False),
    "roll_speed": ScalingRule("speed", inv=False),
    "base_game_speed": ScalingRule("speed", inv=False),
    "add_speed": ScalingRule("speed", inv=False),
    "wave_speed": ScalingRule("speed", inv=False),
    "element_2_speed": ScalingRule("speed", inv=False),
    "twist_speed": ScalingRule("speed", inv=False),
    "warmup_speed": ScalingRule("speed", inv=False),
    "drift_speed": ScalingRule("speed", inv=False, skip_if_zero=True),
    "idle_speed": ScalingRule("speed", inv=False, skip_if_zero=True),
    "velocity": ScalingRule("speed", inv=False),
    "spawn_rate": ScalingRule("speed", inv=False),
    "flicker_rate": ScalingRule("speed", inv=False, max_mult=1.8),
    "sparkle_rate": ScalingRule("speed", inv=False, max_mult=2.0),
    "strobe_rate": ScalingRule("speed", inv=False, max_mult=1.8),
    "modulation_speed": ScalingRule("speed", inv=False),
    "speed_option_1": ScalingRule("speed", inv=False),
    "attack_speed": ScalingRule("speed", inv=False),
    "hum_speed": ScalingRule("speed", inv=False, skip_if_zero=True),
    "breathe_speed": ScalingRule("speed", inv=False),
    "ring_drift": ScalingRule("speed", inv=False, skip_if_zero=True),
    "twinkle_speed": ScalingRule("speed", inv=False),
    "min_speed": ScalingRule("speed", inv=False, skip_if_zero=True),
    # Period / cooldown gaps (inverse seconds: higher Energy -> shorter gap)
    "step_period": ScalingRule("gap", inv=True),
    "scroll_time": ScalingRule("gap", inv=True),
    "pulse_period": ScalingRule("gap", inv=True),
    "min_beat_gap": ScalingRule("gap", inv=True, min_clamp=0.06),
    "flash_2_min_gap": ScalingRule("gap", inv=True, min_clamp=0.05),
    "min_gap": ScalingRule("gap", inv=True, min_clamp=0.06),
    "element_2_min_gap": ScalingRule("gap", inv=True, min_clamp=0.08),
    "ripple_min_gap": ScalingRule("gap", inv=True, min_clamp=0.12),
    "pulse_min_gap": ScalingRule("gap", inv=True, min_clamp=0.10),
    "min_kick_gap": ScalingRule("gap", inv=True, min_clamp=0.08),
    "min_snare_gap": ScalingRule("gap", inv=True, min_clamp=0.08),
    "hat_min_gap": ScalingRule("gap", inv=True, min_clamp=0.05),
    "kick_cooldown": ScalingRule("gap", inv=True, min_clamp=0.08),
    # Persistence decays (higher = longer tail -> inv=True so Peak = snappier)
    "decay": ScalingRule("decay", inv=True),
    "base_decay": ScalingRule("decay", inv=True),
    "flash_2_decay": ScalingRule("decay", inv=True),
    "element_2_decay": ScalingRule("decay", inv=True),
    "accent_decay": ScalingRule("decay", inv=True),
    "shimmer_decay": ScalingRule("decay", inv=True),
    "bloom_decay": ScalingRule("decay", inv=True),
    "pulse_decay": ScalingRule("decay", inv=True),
    "grain_decay": ScalingRule("decay", inv=True),
    "shadow_decay": ScalingRule("decay", inv=True),
    "spark_decay": ScalingRule("decay", inv=True),
    "spark_2_decay": ScalingRule("decay", inv=True),
    "sparkle_decay": ScalingRule("decay", inv=True),
    "kick_decay": ScalingRule("decay", inv=True),
    "snare_decay": ScalingRule("decay", inv=True),
    "hat_decay": ScalingRule("decay", inv=True),
    "bass_decay": ScalingRule("decay", inv=True),
    "trail_decay": ScalingRule("decay", inv=True),
    "strobe_decay": ScalingRule("decay", inv=True),
    # Rate-based decays (higher = FASTER fade -> inv=False so Peak = snappier)
    "cooldown_speed": ScalingRule("decay", inv=False),
    "release_speed": ScalingRule("decay", inv=False),
    "sag_recovery": ScalingRule("decay", inv=False),
    "strobe_decay_rate": ScalingRule("decay", inv=False),
    "bass_strobe_decay_rate": ScalingRule("decay", inv=False),
    "bass_decay_rate": ScalingRule("decay", inv=False),
    "sparks_decay_rate": ScalingRule("decay", inv=False),
    "decay_per_sec": ScalingRule("decay", inv=False),
    "fade_rate": ScalingRule("decay", inv=False),
    "impulse_decay": ScalingRule("decay", inv=False),
    "peak_decay": ScalingRule("decay", inv=False),
    "spin_decay": ScalingRule("decay", inv=False),
    "beat_decay": ScalingRule("decay", inv=False),
    # Sensitivity / reactivity (direct: higher = more reactive)
    "reactivity": ScalingRule("sens", inv=False),
    "sensitivity": ScalingRule("sens", inv=False),
    "flash_2_sensitivity": ScalingRule("sens", inv=False),
    "element_2_sensitivity": ScalingRule("sens", inv=False),
    "bloom_sensitivity": ScalingRule("sens", inv=False),
    "accent_sensitivity": ScalingRule("sens", inv=False),
    "bass_sensitivity": ScalingRule("sens", inv=False),
    "spark_2_sensitivity": ScalingRule("sens", inv=False),
    "sparkle_sensitivity": ScalingRule("sens", inv=False),
    "multiplier": ScalingRule("sens", inv=False),
    "power_multiplier": ScalingRule("sens", inv=False),
    "spin_multiplier": ScalingRule("sens", inv=False),
    "size_multiplication": ScalingRule("sens", inv=False),
    "speed_multiplication": ScalingRule("sens", inv=False),
    # Threshold / inverse sensitivity (higher = stricter -> inv=True)
    "lows_sensitivity": ScalingRule("sens", inv=True),
    "mids_sensitivity": ScalingRule("sens", inv=True),
    "high_sensitivity": ScalingRule("sens", inv=True),
    "threshold": ScalingRule("sens", inv=True),
    "threshold_lows": ScalingRule("sens", inv=True),
    "threshold_mids": ScalingRule("sens", inv=True),
    "sparkles_threshold": ScalingRule("sens", inv=True),
    "strobe_threshold": ScalingRule("sens", inv=True),
}

# Exact mirror of EFFECT_SCALING_OVERRIDES in ledfx_control/energy-scaling.js
EFFECT_SCALING_OVERRIDES: dict[str, dict[str, ScalingRule | None]] = {
    "strobe": {
        "strobe_decay": ScalingRule("decay", inv=False),
        "beat_decay": ScalingRule("decay", inv=False),
    },
    "tube_kick_strobe": {
        "speed": None,
        "reactivity": None,
        "strobe_decay": ScalingRule("decay", inv=True),
    },
    "scan_multi": {
        "decay": None,
        "trail_decay": ScalingRule("decay", inv=True),
        "multiplier": ScalingRule("sens", inv=False, max_mult=1.4),
    },
    "scan": {
        "multiplier": ScalingRule("sens", inv=False, max_mult=1.4),
    },
    "plasmawled": {
        "speed_multiplication": None,
    },
    "tube_tiktok": {
        "idle_speed": None,
    },
    "tube_monolith_shadow": {
        "high_sensitivity": ScalingRule("sens", inv=False),
        "bass_sensitivity": ScalingRule("sens", inv=False),
        "spark_2_sensitivity": ScalingRule("sens", inv=False),
    },
    "tube_piston": {
        "speed": None,
        "sparkle_sensitivity": ScalingRule("sens", inv=False),
    },
    "tube_ring_beat": {
        "speed": None,
        "reactivity": None,
    },
    "tube_solid_beat": {
        "speed": None,
        "reactivity": None,
    },
    "tube_split_vu": {
        "speed": None,
    },
    "tube_gate": {
        "reactivity": None,
    },
    "pixels": {
        "speed": None,
    },
    "gradient": {
        "gradient_roll": None,
    },
}

NEUTRAL_ENERGY_RANGE: dict[str, float] = {
    "speed_min": 0.18,
    "speed_mid": 0.55,
    "speed_max": 0.92,
    "sens_min": 0.28,
    "sens_mid": 0.58,
    "sens_max": 0.88,
    "decay_min": 0.0,
    "decay_mid": 0.50,
    "decay_max": 1.0,
    "elements_min": 0.0,
    "elements_mid": 0.50,
    "elements_max": 1.0,
    "bri_min": 0.38,
    "bri_mid": 0.69,
    "bri_max": 1.0,
}


def _js_round(value: float) -> int:
    """Match JS Math.round() half-towards-+infinity semantics."""
    return math.floor(value + 0.5)


def _num(val: object) -> float | None:
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        return None
    f = float(val)
    return f if math.isfinite(f) else None


def resolve_scaling_rule(eff_type: str, key: str) -> ScalingRule | None:
    ov = EFFECT_SCALING_OVERRIDES.get(eff_type)
    if ov is not None and key in ov:
        return ov[key]
    return KEY_ROLE_DEFAULTS.get(key)


def scale_around_default(
    prop: Mapping[str, object], val: float, inv: bool
) -> int | float | None:
    if not isinstance(prop, Mapping):
        return None
    pmin = _num(prop.get("minimum"))
    pmax = _num(prop.get("maximum"))
    lo = 0.0 if pmin is None else pmin
    hi = 1.0 if pmax is None else pmax
    if hi <= lo:
        return None
    u = (1.0 - val) if inv else val
    pdef = _num(prop.get("default"))
    default = (lo + (hi - lo) * 0.5) if pdef is None else pdef
    default = max(lo, min(hi, default))
    if u <= 0.5:
        t = u / 0.5
        out = lo + (default - lo) * (t**1.35)
    else:
        t = (u - 0.5) / 0.5
        out = default + (hi - default) * (t**1.5)
    return _js_round(out) if prop.get("type") == "integer" else round(out, 3)


def scale_from_base(
    prop: Mapping[str, object],
    base_val: object,
    val: float,
    inv: bool,
    rule: ScalingRule | None = None,
) -> int | float | None:
    if not isinstance(prop, Mapping):
        return None
    pmin = _num(prop.get("minimum"))
    pmax = _num(prop.get("maximum"))
    lo = 0.0 if pmin is None else pmin
    hi = 1.0 if pmax is None else pmax
    if hi <= lo:
        return None
    b = _num(base_val)
    if b is None:
        pdef = _num(prop.get("default"))
        b = (lo + (hi - lo) * 0.5) if pdef is None else pdef
    b = max(lo, min(hi, b))
    if rule is not None and rule.skip_if_zero and abs(b) < 1e-9:
        return 0
    v = max(0.0, min(1.0, float(val)))
    if abs(v - 0.5) < 1e-4:
        return _js_round(b) if prop.get("type") == "integer" else round(b, 3)
    if b == 0.0:
        return scale_around_default(prop, v, inv)
    up_max = (
        rule.max_mult
        if (rule is not None and rule.max_mult is not None and rule.max_mult > 1.0)
        else 2.8
    )
    down_min = (
        rule.min_mult
        if (
            rule is not None
            and rule.min_mult is not None
            and 0.0 < rule.min_mult < 1.0
        )
        else 0.35
    )
    mult = (
        (up_max ** ((v - 0.5) / 0.5))
        if v >= 0.5
        else ((1.0 / down_min) ** ((v - 0.5) / 0.5))
    )
    raw = (b / mult) if inv else (b * mult)
    eff_min = (
        max(lo, min(b, rule.min_clamp))
        if (rule is not None and rule.min_clamp is not None)
        else lo
    )
    eff_max = (
        min(hi, max(b, rule.max_clamp))
        if (rule is not None and rule.max_clamp is not None)
        else hi
    )
    clamped = max(eff_min, min(eff_max, raw))
    return _js_round(clamped) if prop.get("type") == "integer" else round(clamped, 3)


def build_role_patch(
    eff_type: str,
    roles: tuple[str, ...],
    val: float,
    base_cfg: Mapping[str, object],
    schema_props: Mapping[str, Mapping[str, object]],
) -> dict[str, object]:
    patch: dict[str, object] = {}
    for k, prop in schema_props.items():
        rule = resolve_scaling_rule(eff_type, k)
        if rule is None or rule.role not in roles:
            continue
        scaled = scale_from_base(prop, base_cfg.get(k), val, rule.inv, rule)
        if scaled is not None:
            patch[k] = scaled
    return patch


def build_speed_patch(
    eff_type: str,
    val: float,
    base_cfg: Mapping[str, object],
    schema_props: Mapping[str, Mapping[str, object]],
) -> dict[str, object]:
    return build_role_patch(eff_type, ("speed", "gap"), val, base_cfg, schema_props)


def build_decay_patch(
    eff_type: str,
    val: float,
    base_cfg: Mapping[str, object],
    schema_props: Mapping[str, Mapping[str, object]],
) -> dict[str, object]:
    return build_role_patch(eff_type, ("decay",), val, base_cfg, schema_props)


def build_sens_patch(
    eff_type: str,
    val: float,
    base_cfg: Mapping[str, object],
    schema_props: Mapping[str, Mapping[str, object]],
) -> dict[str, object]:
    return build_role_patch(eff_type, ("sens",), val, base_cfg, schema_props)


def build_elements_patch(
    eff_type: str,
    val: float,
    base_cfg: Mapping[str, object],
    schema_props: Mapping[str, Mapping[str, object]],
) -> dict[str, object]:
    patch: dict[str, object] = {}
    if eff_type == "tube_beat_flash":
        v = max(0.0, min(1.0, float(val)))
        if "flash_count" in schema_props:
            p = schema_props["flash_count"]
            lo = int(_num(p.get("minimum")) or 1)
            hi = int(_num(p.get("maximum")) or 6)
            base_v = _num(base_cfg.get("flash_count"))
            base = (
                base_v
                if base_v is not None
                else (_num(p.get("default")) or 1.0)
            )
            raw = (
                base * (0.4 + 1.2 * v)
                if v <= 0.5
                else base + ((v - 0.5) / 0.5) * max(2.5, base * 2.0)
            )
            patch["flash_count"] = max(lo, min(hi, _js_round(raw)))
        if "flash_2_count" in schema_props:
            p = schema_props["flash_2_count"]
            lo = int(_num(p.get("minimum")) or 1)
            hi = int(_num(p.get("maximum")) or 8)
            base_v = _num(base_cfg.get("flash_2_count"))
            base = (
                base_v
                if base_v is not None
                else (_num(p.get("default")) or 1.0)
            )
            raw = (
                base * (0.33 + 1.34 * v)
                if v <= 0.5
                else base + ((v - 0.5) / 0.5) * max(3.0, base * 1.4)
            )
            patch["flash_2_count"] = max(lo, min(hi, _js_round(raw)))
        return patch
    for k in (
        "flash_count",
        "flash_2_count",
        "bloom_count",
        "element_2_count",
        "hat_count",
        "wave_count",
    ):
        if k in schema_props:
            scaled = scale_from_base(schema_props[k], base_cfg.get(k), val, False)
            if scaled is not None:
                patch[k] = max(1, _js_round(float(scaled)))
    return patch


def build_beat_skip_patch(
    eff_type: str,
    energy: float,
    base_cfg: Mapping[str, object],
    schema_props: Mapping[str, Mapping[str, object]],
    *,
    restore: bool = False,
) -> dict[str, object]:
    p = schema_props.get("beat_skip")
    if not p or p.get("type") != "integer":
        return {}
    lo = int(_num(p.get("minimum")) or 1)
    hi = int(_num(p.get("maximum")) or 4)
    bv = _num(base_cfg.get("beat_skip"))
    raw_base = bv if bv is not None else (_num(p.get("default")) or 1.0)
    base_skip = max(lo, min(hi, _js_round(raw_base)))
    if restore:
        return {"beat_skip": base_skip}
    e = max(0.0, min(1.0, float(energy)))
    skip = base_skip
    if e < 0.18:
        skip = min(hi, max(3, base_skip + 2))
    elif e < 0.38:
        skip = min(hi, base_skip + 1)
    elif e >= 0.88:
        skip = lo
    elif e >= 0.72:
        skip = max(lo, math.ceil(base_skip / 2))
    return {"beat_skip": max(lo, min(hi, int(skip)))}


def build_ambience_patch(
    eff_type: str,
    energy: float,
    base_cfg: Mapping[str, object],
    schema_props: Mapping[str, Mapping[str, object]],
    *,
    baseline: float = 0.0,
    chill_lift: float = 0.65,
    peak_darken: float = 0.70,
    zero_thresh: float = 0.30,
    restore: bool = False,
) -> dict[str, object]:
    patch: dict[str, object] = {}
    e = max(0.0, min(1.0, float(energy)))
    amb_key: str | None = None
    if eff_type != "tube_monolith_shadow":
        if "base_brightness" in schema_props:
            amb_key = "base_brightness"
        elif "ember_brightness" in schema_props:
            amb_key = "ember_brightness"
        elif "idle_glow" in schema_props:
            amb_key = "idle_glow"
        elif "base_level" in schema_props:
            amb_key = "base_level"
        elif "background_brightness" in schema_props:
            bg_raw = base_cfg.get(
                "background_color",
                schema_props.get("background_color", {}).get("default", ""),
            )
            bg_col = str(bg_raw or "").strip().lower()
            if bg_col and bg_col not in ("#000000", "#000", "black"):
                amb_key = "background_brightness"

    if amb_key is not None:
        p = schema_props[amb_key]
        lo = _num(p.get("minimum"))
        hi = _num(p.get("maximum"))
        pmin = 0.0 if lo is None else lo
        pmax = 1.0 if hi is None else hi
        bv = _num(base_cfg.get(amb_key))
        base_val = bv if bv is not None else (_num(p.get("default")) or 0.0)
        if restore:
            patch[amb_key] = round(max(pmin, min(pmax, base_val)), 3)
        else:
            groove = 0.55
            if base_val <= 0.01:
                wake = 0.0
                if zero_thresh > 0.0 and e < zero_thresh:
                    u = (zero_thresh - e) / zero_thresh
                    wake = (u**1.35) * chill_lift * 0.55
                target = wake + max(0.0, baseline)
            elif e < groove:
                chill_t = (groove - e) / groove
                lift = chill_t * chill_lift * max(0.18, 0.72 - base_val * 0.45)
                target = base_val + lift + baseline
            else:
                peak_t = (e - groove) / (1.0 - groove)
                dark_mult = max(0.05, 1.0 - peak_t * peak_darken)
                target = base_val * dark_mult + baseline
            patch[amb_key] = round(max(pmin, min(pmax, target)), 3)

    for fk in ("flash_brightness", "flash_2_brightness"):
        if fk not in schema_props:
            continue
        p = schema_props[fk]
        lo = _num(p.get("minimum"))
        hi = _num(p.get("maximum"))
        pmin = 0.0 if lo is None else lo
        pmax = 1.0 if hi is None else hi
        bv = _num(base_cfg.get(fk))
        base_val = bv if bv is not None else (_num(p.get("default")) or 1.0)
        if restore or e >= 0.55:
            patch[fk] = round(max(pmin, min(pmax, base_val)), 3)
        else:
            chill_t = (0.55 - e) / 0.55
            mult = 1.0 - chill_t * 0.58
            patch[fk] = round(max(pmin, min(pmax, base_val * mult)), 3)

    return patch


def build_break_patch(
    eff_type: str,
    cur_cfg: Mapping[str, object],
    base_cfg: Mapping[str, object],
    schema_props: Mapping[str, Mapping[str, object]],
) -> dict[str, object]:
    patch: dict[str, object] = {}
    patch.update(build_speed_patch(eff_type, 0.25, base_cfg, schema_props))
    patch.update(build_decay_patch(eff_type, 0.20, base_cfg, schema_props))
    patch.update(build_sens_patch(eff_type, 0.30, base_cfg, schema_props))
    cur_bri = _num(cur_cfg.get("brightness"))
    bri = 1.0 if cur_bri is None else cur_bri
    patch["brightness"] = round(max(0.15, bri * 0.55), 4)
    if "flash_count" in schema_props:
        patch["flash_count"] = 1
    if "flash_2_enabled" in schema_props:
        patch["flash_2_enabled"] = False
    return patch


def build_drop_boost_patch(
    eff_type: str,
    cur_cfg: Mapping[str, object],
    base_cfg: Mapping[str, object],
    schema_props: Mapping[str, Mapping[str, object]],
) -> dict[str, object]:
    patch: dict[str, object] = {}
    patch.update(build_speed_patch(eff_type, 1.0, base_cfg, schema_props))
    patch.update(build_decay_patch(eff_type, 1.0, base_cfg, schema_props))
    patch.update(build_sens_patch(eff_type, 1.0, base_cfg, schema_props))
    patch.update(build_elements_patch(eff_type, 1.0, base_cfg, schema_props))
    patch["brightness"] = 1.0
    if "flash_brightness" in schema_props:
        patch["flash_brightness"] = 1.0
    if "flash_2_enabled" in schema_props:
        patch["flash_2_enabled"] = True
    if "flash_2_brightness" in schema_props:
        patch["flash_2_brightness"] = 1.0
    for ck in ("flash_count", "flash_2_count"):
        prop = schema_props.get(ck)
        if prop is not None:
            pmax = _num(prop.get("maximum"))
            if pmax is not None:
                cur = _num(patch.get(ck)) or 2.0
                patch[ck] = int(min(pmax, max(cur, 4.0)))
    return patch


def resolve_range_triplet(
    r: Mapping[str, object], min_k: str, mid_k: str, max_k: str
) -> tuple[float, float, float]:
    lo = _num(r.get(min_k))
    hi = _num(r.get(max_k))
    lo_f = 0.0 if lo is None else lo
    hi_f = 1.0 if hi is None else hi
    raw_mid = _num(r.get(mid_k))
    mid_f = (
        max(lo_f, min(hi_f, raw_mid))
        if raw_mid is not None
        else (lo_f + hi_f) / 2.0
    )
    return lo_f, mid_f, hi_f


def eval_tri_curve(lo: float, mid: float, hi: float, t: float) -> float:
    u = max(0.0, min(1.0, float(t)))
    if u <= 0.5:
        return max(0.0, min(1.0, lo + (mid - lo) * (u * 2.0)))
    return max(0.0, min(1.0, mid + (hi - mid) * ((u - 0.5) * 2.0)))


def get_hype_mapped_values(
    hype: float, energy_range: Mapping[str, object] | None = None
) -> dict[str, float]:
    t = max(0.0, min(100.0, float(hype))) / 100.0
    r: dict[str, object] = {**NEUTRAL_ENERGY_RANGE}
    if energy_range is not None:
        for k, v in energy_range.items():
            if v is not None:
                r[k] = v
    b_lo, b_mid, b_hi = resolve_range_triplet(r, "bri_min", "bri_mid", "bri_max")
    sp_lo, sp_mid, sp_hi = resolve_range_triplet(
        r, "speed_min", "speed_mid", "speed_max"
    )
    sn_lo, sn_mid, sn_hi = resolve_range_triplet(r, "sens_min", "sens_mid", "sens_max")
    d_lo, d_mid, d_hi = resolve_range_triplet(r, "decay_min", "decay_mid", "decay_max")
    e_lo, e_mid, e_hi = resolve_range_triplet(
        r, "elements_min", "elements_mid", "elements_max"
    )
    return {
        "bri": _js_round(eval_tri_curve(b_lo, b_mid, b_hi, t) * 100.0) / 100.0,
        "spd": _js_round(eval_tri_curve(sp_lo, sp_mid, sp_hi, t) * 100.0) / 100.0,
        "sns": _js_round(eval_tri_curve(sn_lo, sn_mid, sn_hi, t) * 100.0) / 100.0,
        "dec": eval_tri_curve(d_lo, d_mid, d_hi, t),
        "elem": eval_tri_curve(e_lo, e_mid, e_hi, t),
    }


def extract_effect_schema_props(effect_cls: type) -> dict[str, dict[str, object]]:
    """Build JSON-schema-style ``{minimum, maximum, default, type, enum}`` map
    from a LedFx Effect class's Pydantic ``Config`` model."""
    config_model_fn = getattr(effect_cls, "config_model", None)
    if not callable(config_model_fn):
        return {}
    model = config_model_fn()
    schema = model.model_json_schema()
    props = schema.get("properties", {})
    if not isinstance(props, dict):
        return {}
    out: dict[str, dict[str, object]] = {}
    for k, raw in props.items():
        if not isinstance(k, str) or not isinstance(raw, dict):
            continue
        item: dict[str, object] = dict(raw)
        # Handle anyOf (e.g. Optional / CoercedFloat)
        if "type" not in item and isinstance(item.get("anyOf"), list):
            for branch in item["anyOf"]:
                if isinstance(branch, dict) and branch.get("type") in (
                    "integer",
                    "number",
                    "string",
                    "boolean",
                ):
                    item["type"] = branch["type"]
                    for mk in ("minimum", "maximum", "enum"):
                        if mk in branch and mk not in item:
                            item[mk] = branch[mk]
                    break
        out[k] = item
    return out
