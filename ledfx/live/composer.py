"""Deterministic live effect modifier composition and zone/scope helpers."""

from __future__ import annotations

import logging
import math
from collections.abc import Mapping

from ledfx.effects import DummyEffect
from ledfx.energy_scaling import (
    build_ambience_patch,
    build_beat_skip_patch,
    build_break_patch,
    build_decay_patch,
    build_drop_boost_patch,
    build_elements_patch,
    build_sens_patch,
    build_speed_patch,
    extract_effect_schema_props,
    get_hype_mapped_values,
)
from ledfx.live._base import GLOBAL_ZONE, RIG_ZONE, _MixinBase, _norm_zone
from ledfx.palettes_engine import (
    apply_hue_shift_to_config,
    build_color_patch,
    normalize_palette_obj,
)
from ledfx.utils import generate_id

_LOGGER = logging.getLogger(__name__)


class ComposerMixin(_MixinBase):
    """Zone/scope resolution, genre pack lookups, and deterministic effect composition."""

    def _virtual_zones(self, virtual_id: str) -> list[str]:
        """Return enabled layout IDs that include ``virtual_id``."""
        if virtual_id in getattr(self, "_rig_virtual_ids", ()):
            return [RIG_ZONE]
        if getattr(self, "_rig_mode_active", False):
            rig_prof = self._get_rig_synthetic_profile()
            if rig_prof is not None and virtual_id in rig_prof.virtuals:
                return [RIG_ZONE]
        profiles = getattr(self._ledfx.config, "layout_profiles", None) or {}
        zones: list[str] = []
        for lid, prof in profiles.items():
            if not getattr(prof, "enabled", True):
                continue
            vids = getattr(prof, "virtuals", None) or {}
            if virtual_id in vids:
                zones.append(lid)
        return zones

    def _resolve_scope_virtual_ids(
        self, zone_id: str | None = None, *, include_inactive: bool = False
    ) -> list[str]:
        z = _norm_zone(zone_id)
        if z == RIG_ZONE:
            rig_prof = self._get_rig_synthetic_profile()
            if rig_prof is None:
                return []
            vids = [
                vid
                for vid in rig_prof.virtuals
                if self._ledfx.virtuals.get(vid) is not None
            ]
            return (
                vids
                if include_inactive
                else [
                    vid
                    for vid in vids
                    if (virt := self._ledfx.virtuals.get(vid)) is not None
                    and virt.active
                ]
            )
        profiles = getattr(self._ledfx.config, "layout_profiles", None) or {}
        if z != GLOBAL_ZONE:
            prof = profiles.get(generate_id(z)) or profiles.get(z)
            if prof is not None:
                vids = [
                    vid
                    for vid in (getattr(prof, "virtuals", None) or {})
                    if self._ledfx.virtuals.get(vid) is not None
                ]
                return (
                    vids
                    if include_inactive
                    else [
                        vid
                        for vid in vids
                        if (virt := self._ledfx.virtuals.get(vid)) is not None
                        and virt.active
                    ]
                )
            return []

        # Global scope: virtuals in enabled layouts (excluding disabled-only virtuals
        # and idle auto-generated rig-* virtuals when not in Whole-Rig mode)
        enabled_vids: set[str] = set()
        disabled_vids: set[str] = set()
        for prof in profiles.values():
            vids = getattr(prof, "virtuals", None) or {}
            if getattr(prof, "enabled", True):
                enabled_vids.update(vids.keys())
            else:
                disabled_vids.update(vids.keys())
        excluded = disabled_vids - enabled_vids
        rig_set = set(getattr(self, "_rig_virtual_ids", ()))
        rig_mode = bool(getattr(self, "_rig_mode_active", False))
        out: list[str] = []
        for vid, v in self._ledfx.virtuals.items():
            if vid in excluded:
                continue
            if vid in rig_set and not rig_mode and not v.active:
                continue
            if include_inactive or v.active:
                out.append(vid)
        return out

    def _get_schema_props(self, eff_type: str) -> dict[str, dict[str, object]]:
        cached = self._schema_cache.get(eff_type)
        if cached is not None:
            return cached
        try:
            cls = self._ledfx.effects.get_class(eff_type)
        except Exception as exc:  # noqa: BLE001
            _LOGGER.debug("LiveState schema lookup failed for %s: %s", eff_type, exc)
            return {}
        props = extract_effect_schema_props(cls)
        self._schema_cache[eff_type] = props
        return props

    def _find_palette(self, name: str) -> dict[str, object] | None:
        if not name:
            return None
        palettes = getattr(self._ledfx.config, "palettes", None) or []
        for p in palettes:
            p_name = getattr(p, "name", None)
            if p_name == name:
                if hasattr(p, "model_dump"):
                    return p.model_dump()
                if isinstance(p, Mapping):
                    return dict(p)
        return None

    def _get_active_genre_pack(self) -> object | None:
        if not self.pack_drive_energy:
            return None
        pack_id = getattr(self._ledfx.config, "active_genre_pack_id", "") or ""
        packs = getattr(self._ledfx.config, "genre_packs", None) or {}
        return packs.get(pack_id)

    def _active_energy_range(self) -> Mapping[str, object] | None:
        pack = self._get_active_genre_pack()
        if pack is None:
            return None
        er = getattr(pack, "energy_range", None)
        if er is not None and hasattr(er, "model_dump"):
            return er.model_dump()
        if isinstance(er, Mapping):
            return er
        return None

    def _active_effect_feel(self, eff_type: str) -> dict[str, object]:
        pack = self._get_active_genre_pack()
        if pack is None:
            return {}
        raw_feel = getattr(pack, "effect_feel", None)
        if raw_feel is None and isinstance(pack, Mapping):
            raw_feel = pack.get("effect_feel")
        if not isinstance(raw_feel, Mapping):
            return {}
        eff_feel = raw_feel.get(eff_type)
        if not isinstance(eff_feel, Mapping):
            return {}
        return dict(eff_feel)

    def _active_pack_has_effect_feel(self) -> bool:
        pack = self._get_active_genre_pack()
        if pack is None:
            return False
        raw_feel = getattr(pack, "effect_feel", None)
        if raw_feel is None and isinstance(pack, Mapping):
            raw_feel = pack.get("effect_feel")
        if not isinstance(raw_feel, Mapping):
            return False
        return any(isinstance(v, Mapping) and bool(v) for v in raw_feel.values())

    def _zone_value(self, mapping: Mapping[str, object], zones: list[str]) -> object:
        for z in zones:
            if z in mapping and mapping[z] not in (None, ""):
                return mapping[z]
        return mapping.get(GLOBAL_ZONE)

    @staticmethod
    def _rotate_normalized_palette(
        pal: dict[str, object], steps: int
    ) -> dict[str, object]:
        k = int(steps) % 4
        if k == 0:
            return pal
        bands = [
            pal.get("low"),
            pal.get("low_mid"),
            pal.get("high_mid"),
            pal.get("high"),
        ]
        rot = bands[k:] + bands[:k]
        out = dict(pal)
        out["low"], out["low_mid"], out["high_mid"], out["high"] = rot
        out["colors"] = [c for c in rot if isinstance(c, str)]
        alt_raw = pal.get("alt")
        if isinstance(alt_raw, Mapping):
            alt_keys = ("low", "low_mid", "high_mid", "high")
            alt_vals = [alt_raw.get(ak) for ak in alt_keys]
            alt_rot = alt_vals[k:] + alt_vals[:k]
            out["alt"] = {
                ak: av
                for ak, av in zip(alt_keys, alt_rot, strict=True)
                if av is not None
            }
        return out

    def has_active_modifiers(self) -> bool:
        if self.preview_raw_base:
            return False
        if self.energy_active and self.hype != 50:
            return True
        if self.energy_active and self.amb_baseline != 0:
            return True
        if self.energy_active and self.scale_ambience and self.hype < 55:
            return True
        if self.energy_active and self.pack_drive_energy and self._get_active_genre_pack() is not None:
            return True
        if any(bool(v) for v in self.active_palette.values()):
            return True
        if any(abs(int(v)) >= 1 for v in self.hue_shift.values()):
            return True
        if self.break_active and not self.break_uses_scene:
            return True
        if self.drop_active and not self.drop_uses_scene:
            return True
        return bool(self._active_pack_has_effect_feel())

    def modifier_summary(self) -> list[str]:
        parts: list[str] = []
        if self.energy_active:
            parts.append(f"Energy {self.hype}%")
        if self._active_pack_has_effect_feel():
            parts.append("Pack Feel")
        pals = [v for v in self.active_palette.values() if v]
        if pals:
            parts.append(f"Palette: {pals[0]}")
        hues = [int(v) for v in self.hue_shift.values() if abs(int(v)) >= 1]
        if hues:
            h = hues[0]
            parts.append(f"Hue {'+' if h > 0 else ''}{h}°")
        if self.break_active:
            parts.append("Break")
        if self.drop_active:
            parts.append("Drop")
        return parts

    def compose_effect_config(
        self,
        virtual_id: str,
        eff_type: str,
        base_config: Mapping[str, object],
    ) -> dict[str, object]:
        """Pure deterministic pipeline: ``(base_config, live_state) -> effective_config``."""
        effective: dict[str, object] = dict(base_config)
        if self.preview_raw_base:
            return effective

        zones = self._virtual_zones(virtual_id)
        schema_props = self._get_schema_props(eff_type)

        # 0. Genre Pack per-effect feel override layer (acts as pack-tuned base)
        scale_base: Mapping[str, object] = base_config
        feel_overrides = self._active_effect_feel(eff_type)
        if feel_overrides:
            merged_base = dict(base_config)
            for k, v in feel_overrides.items():
                if schema_props and k not in schema_props:
                    continue
                prop = schema_props.get(k) if schema_props else None
                prop_type = prop.get("type") if isinstance(prop, Mapping) else None
                if isinstance(v, (int, float)) and not isinstance(v, bool):
                    fv = float(v)
                    if not math.isfinite(fv):
                        continue
                    if prop_type in ("string", "boolean"):
                        continue
                    if isinstance(prop, Mapping):
                        pmin = prop.get("minimum")
                        pmax = prop.get("maximum")
                        if isinstance(pmin, (int, float)):
                            fv = max(float(pmin), fv)
                        if isinstance(pmax, (int, float)):
                            fv = min(float(pmax), fv)
                        v = (
                            round(fv)
                            if prop_type == "integer"
                            else round(fv, 4)
                        )
                elif isinstance(v, bool):
                    if prop_type in ("integer", "number", "string"):
                        continue
                elif isinstance(v, str):
                    if prop_type in ("integer", "number", "boolean"):
                        continue
                else:
                    continue
                merged_base[k] = v
                effective[k] = v
            scale_base = merged_base

        # 1. Master Energy scaling (only when DJ live energy has been engaged)
        if self.energy_active:
            mapped = get_hype_mapped_values(self.hype, self._active_energy_range())
            energy_frac = max(0.0, min(1.0, self.hype / 100.0))
            if self.scale_bri:
                effective["brightness"] = mapped["bri"]
            if self.scale_speed:
                effective.update(
                    build_speed_patch(eff_type, mapped["spd"], scale_base, schema_props)
                )
            if self.scale_sens:
                effective.update(
                    build_sens_patch(eff_type, mapped["sns"], scale_base, schema_props)
                )
            if self.scale_decay:
                effective.update(
                    build_decay_patch(eff_type, mapped["dec"], scale_base, schema_props)
                )
            if self.scale_elements:
                effective.update(
                    build_elements_patch(
                        eff_type, mapped["elem"], scale_base, schema_props
                    )
                )
            if self.scale_beat_skip:
                effective.update(
                    build_beat_skip_patch(
                        eff_type, energy_frac, scale_base, schema_props
                    )
                )
            if self.scale_ambience:
                effective.update(
                    build_ambience_patch(
                        eff_type,
                        energy_frac,
                        scale_base,
                        schema_props,
                        baseline=self.amb_baseline / 100.0,
                        chill_lift=self.amb_chill_lift / 100.0,
                        peak_darken=self.amb_peak_darken / 100.0,
                        zero_thresh=self.amb_zero_thresh / 100.0,
                    )
                )

        # 2. Break / Drop parameter modifier (when not using a full Break/Drop scene)
        if self.break_active and not self.break_uses_scene:
            if (
                self.break_zone == GLOBAL_ZONE
                or self.break_zone in zones
                or any(self._is_scene_linked_to(z, self.break_zone) for z in zones)
            ):
                effective.update(
                    build_break_patch(eff_type, effective, scale_base, schema_props)
                )
        elif (
            self.drop_active
            and not self.drop_uses_scene
            and (
                self.drop_zone == GLOBAL_ZONE
                or self.drop_zone in zones
                or any(self._is_scene_linked_to(z, self.drop_zone) for z in zones)
            )
        ):
            effective.update(
                build_drop_boost_patch(
                    eff_type, effective, scale_base, schema_props
                )
            )

        # 3. Active Palette + OKLCH Parametric Base Hue
        pal_name_obj = self._zone_value(self.active_palette, zones)
        if isinstance(pal_name_obj, str) and pal_name_obj:
            pal_raw = self._find_palette(pal_name_obj)
            if pal_raw is not None:
                base_hue_obj = self._zone_value(self.param_base_hue, zones)
                base_hue = (
                    float(base_hue_obj)
                    if isinstance(base_hue_obj, (int, float))
                    else None
                )
                pal = normalize_palette_obj(pal_raw, base_hue=base_hue)
                rot_obj = self._zone_value(self.palette_rot_offset, zones)
                rot_steps = int(rot_obj) % 4 if isinstance(rot_obj, int) else 0
                if rot_steps:
                    pal = self._rotate_normalized_palette(pal, rot_steps)
                color_patch = build_color_patch(
                    eff_type,
                    effective,
                    schema_props,
                    pal,
                    apply_bg=self.apply_bg,
                    base_hue=base_hue,
                )
                effective.update(color_patch)

        # 4. Live Palette Hue Shift (-180..+180)
        hue_obj = self._zone_value(self.hue_shift, zones)
        if isinstance(hue_obj, (int, float)) and abs(float(hue_obj)) >= 1.0:
            effective.update(apply_hue_shift_to_config(effective, float(hue_obj)))

        # 5. Scene Link follower non-destructive spatial/phase modifiers
        sync_mod = self._get_sync_follower_modifiers(zones)
        if sync_mod is not None:
            if sync_mod.get("invert_flip") and (
                "flip" in effective or "flip" in schema_props
            ):
                effective["flip"] = not bool(effective.get("flip", False))

            if sync_mod.get("invert_mirror_sides"):
                for side_key in ("mirror_sides", "flip_sides"):
                    if side_key in effective or side_key in schema_props:
                        effective[side_key] = not bool(
                            effective.get(side_key, False)
                        )
                dir_val = effective.get("direction")
                if isinstance(dir_val, str):
                    dir_flip = {
                        "in": "out",
                        "out": "in",
                        "left": "right",
                        "right": "left",
                        "up": "down",
                        "down": "up",
                        "cw": "ccw",
                        "ccw": "cw",
                    }
                    flipped = dir_flip.get(dir_val.lower())
                    if flipped is not None:
                        effective["direction"] = flipped

            po_raw = sync_mod.get("phase_offset")
            po = float(po_raw) if isinstance(po_raw, (int, float)) else 0.0
            if po > 0.0:
                for pkey in ("beat_offset", "gradient_roll", "tube_phase_spread"):
                    if pkey not in effective and pkey not in schema_props:
                        continue
                    prop = schema_props.get(pkey) if schema_props else None
                    pmin = (
                        float(prop["minimum"])
                        if isinstance(prop, Mapping)
                        and isinstance(prop.get("minimum"), (int, float))
                        else 0.0
                    )
                    pmax = (
                        float(prop["maximum"])
                        if isinstance(prop, Mapping)
                        and isinstance(prop.get("maximum"), (int, float))
                        else 1.0
                    )
                    span = pmax - pmin
                    if span <= 0.0:
                        continue
                    cur = effective.get(pkey, pmin)
                    base_val = (
                        float(cur)
                        if isinstance(cur, (int, float))
                        and not isinstance(cur, bool)
                        else pmin
                    )
                    shifted = pmin + ((base_val - pmin + po * span) % span)
                    prop_type = (
                        prop.get("type") if isinstance(prop, Mapping) else None
                    )
                    effective[pkey] = (
                        round(shifted)
                        if prop_type == "integer"
                        else round(shifted, 4)
                    )
                    break

        return effective

    def recompose(
        self,
        *,
        zone_id: str | None = None,
        virtual_ids: list[str] | None = None,
    ) -> int:
        """Recompose and apply runtime configs in-place (zero disk writes, zero restarts)."""
        vids = (
            virtual_ids
            if virtual_ids is not None
            else self._resolve_scope_virtual_ids(zone_id, include_inactive=False)
        )
        updated = 0
        for vid in vids:
            virtual = self._ledfx.virtuals.get(vid)
            if virtual is None:
                continue
            eff = virtual.active_effect
            if eff is None or isinstance(eff, DummyEffect):
                continue
            base = virtual.base_effect_config or eff.config
            effective = self.compose_effect_config(vid, eff.type, base.as_dict())
            try:
                if virtual.apply_runtime_effect_config(effective):
                    updated += 1
            except Exception:
                _LOGGER.debug(
                    "LiveState recompose failed for virtual %s (%s)",
                    vid,
                    eff.type,
                    exc_info=True,
                )
        return updated
