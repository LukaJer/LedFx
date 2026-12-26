from __future__ import annotations

import asyncio
import logging
import math
import random
import time
from collections.abc import Callable, Mapping
from typing import TYPE_CHECKING

from ledfx.configuration.fields import VirtualIdStr
from ledfx.configuration.models import LiveSettingsConfig, OneshotParams
from ledfx.configuration.plugin import PluginConfig
from ledfx.effects import DummyEffect
from ledfx.effects.overlays import (
    BuildRiserOverlay,
    DimOverlay,
    SolidHoldOverlay,
    SparkleOverlay,
    StrobeOverlay,
    create_overlay,
)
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
from ledfx.events import Event, LiveStateUpdateEvent
from ledfx.palettes_engine import (
    apply_hue_shift_to_config,
    build_color_patch,
    norm_hue_360,
    normalize_palette_obj,
)
from ledfx.utils import generate_id

if TYPE_CHECKING:
    from ledfx.core import LedFxCore

_LOGGER = logging.getLogger(__name__)

GLOBAL_ZONE = "__all__"

_PREF_FIELDS: frozenset[str] = frozenset(
    {
        "hype",
        "scaleSpeed",
        "scaleSens",
        "scaleDecay",
        "scaleBri",
        "scaleElements",
        "scaleBeatSkip",
        "scaleAmbience",
        "ambBaseline",
        "ambChillLift",
        "ambPeakDarken",
        "ambZeroThresh",
        "breakLatch",
        "filterCycler",
        "cueOnDrop",
        "autoDropFlash",
        "autoBreak",
        "autoDrop",
        "packDriveEnergy",
        "packDrivePalettes",
        "applyBg",
        "keepPalette",
        "paletteCyclePool",
    }
)


def _norm_zone(zone_id: str | None) -> str:
    z = str(zone_id or "").strip()
    return z if z else GLOBAL_ZONE


class LivePerformanceManager:
    """Backend source of truth for DJ live performance state, non-destructive
    effect modifiers, persistent overlays, atomic scene activation, momentary
    Break/Drop/Hit Scene stacks, and Auto Breakdown/Drop reaction.
    """

    def __init__(self, ledfx: LedFxCore) -> None:
        self._ledfx = ledfx
        self._lock = asyncio.Lock()
        self._schema_cache: dict[str, dict[str, dict[str, object]]] = {}

        # Persisted preference state (synced with ledfx.config.live_settings)
        ls = self._live_settings()
        self.energy_active: bool = bool(
            ls.model_fields_set
            & {
                "hype",
                "scaleSpeed",
                "scaleSens",
                "scaleDecay",
                "scaleBri",
                "scaleElements",
                "scaleBeatSkip",
                "scaleAmbience",
                "ambBaseline",
                "ambChillLift",
                "ambPeakDarken",
                "ambZeroThresh",
            }
        )
        self.hype: int = int(ls.hype)
        self.scale_speed: bool = bool(ls.scaleSpeed)
        self.scale_sens: bool = bool(ls.scaleSens)
        self.scale_decay: bool = bool(ls.scaleDecay)
        self.scale_bri: bool = bool(ls.scaleBri)
        self.scale_elements: bool = bool(ls.scaleElements)
        self.scale_beat_skip: bool = bool(ls.scaleBeatSkip)
        self.scale_ambience: bool = bool(ls.scaleAmbience)
        self.amb_baseline: int = int(ls.ambBaseline)
        self.amb_chill_lift: int = int(ls.ambChillLift)
        self.amb_peak_darken: int = int(ls.ambPeakDarken)
        self.amb_zero_thresh: int = int(ls.ambZeroThresh)
        self.break_latch: bool = bool(ls.breakLatch)
        self.filter_cycler: bool = bool(ls.filterCycler)
        self.cue_on_drop: bool = bool(ls.cueOnDrop)
        self.auto_drop_flash: bool = bool(ls.autoDropFlash)
        self.auto_breakdown: bool = bool(ls.autoBreak)
        self.auto_drop: bool = bool(ls.autoDrop)
        self.pack_drive_energy: bool = bool(ls.packDriveEnergy)
        self.pack_drive_palettes: bool = bool(ls.packDrivePalettes)
        self.apply_bg: bool = bool(ls.applyBg)
        self.keep_palette: dict[str, bool] = dict(ls.keepPalette)
        self.palette_cycle_pool: list[str] = list(ls.paletteCyclePool)

        # Ephemeral session RAM state (resets cleanly to safe defaults on reboot)
        self.master_blackout: bool = False
        self.master_whiteout: bool = False
        self.zone_out_mode: dict[str, str] = {}  # zone_id -> "black" | "white"
        self.active_palette: dict[str, str] = {}  # zone_key -> palette name
        self.palette_rot_offset: dict[str, int] = {}  # zone_key -> 0..3 band rotation
        self.param_base_hue: dict[str, int] = {}  # zone_key -> 0..359
        self.hue_shift: dict[str, int] = {}  # zone_key -> -180..180
        self.active_scenes: dict[str, str] = {}  # zone_key -> scene_id
        self.active_holds: dict[str, dict[str, object]] = {}  # hold_key -> info
        self.palette_cyclers: dict[str, dict[str, object]] = {}  # zone_key -> state
        self.scene_cyclers: dict[str, dict[str, object]] = {}  # zone_key -> state
        self.break_active: bool = False
        self.break_zone: str = GLOBAL_ZONE
        self.break_uses_scene: bool = False
        self.auto_break_engaged: bool = False
        self.drop_active: bool = False
        self.drop_zone: str = GLOBAL_ZONE
        self.drop_uses_scene: bool = False
        self.hit_scene_active: dict[str, bool] = {}  # zone_key -> active
        self.queued_scene: dict[str, str] | None = None  # {scene_id, zone_id}
        self.preview_raw_base: bool = False

        # Ordered momentary scene restore snapshots: tag -> bundle
        self._momentary_restores: dict[str, dict[str, object]] = {}

        # Audio reactor + server-side cycler state
        self._graph_unsub: Callable[[], None] | None = None
        self._cycler_task: asyncio.Task[None] | None = None
        self._bg_tasks: set[asyncio.Task[None]] = set()
        self._last_smooth_broadcast_mono: float = 0.0
        self._pal_bass_avg: float = 0.05
        self._last_breakdown_active: bool = False
        self._last_drop_active: bool = False
        self._last_breakdown_at: float = 0.0
        self._last_drop_at: float = 0.0
        self._sync_audio_listener()

    def _spawn_bg(self, coro: object) -> None:
        task: asyncio.Task[None] = asyncio.create_task(coro)  # type: ignore[arg-type]
        self._bg_tasks.add(task)
        task.add_done_callback(self._bg_tasks.discard)

    def stop(self) -> None:
        if self._cycler_task is not None:
            self._cycler_task.cancel()
            self._cycler_task = None
        for task in list(self._bg_tasks):
            task.cancel()
        self._bg_tasks.clear()
        if self._graph_unsub is not None:
            try:
                self._graph_unsub()
            except Exception as exc:
                _LOGGER.debug("LiveState stop graph unsubscribe failed: %s", exc)
            self._graph_unsub = None

    def _live_settings(self) -> LiveSettingsConfig:
        cfg = getattr(self._ledfx.config, "live_settings", None)
        if isinstance(cfg, LiveSettingsConfig):
            return cfg
        return LiveSettingsConfig()

    def _has_audio_palette_cycler(self) -> bool:
        for st in self.palette_cyclers.values():
            if st.get("on") and str(st.get("mode") or "").startswith("audio_"):
                return True
        return False

    def _has_any_active_cycler(self) -> bool:
        for st in self.palette_cyclers.values():
            if st.get("on"):
                return True
        for st in self.scene_cyclers.values():
            if st.get("on"):
                return True
        return False

    def _sync_audio_listener(self) -> None:
        needs_audio = (
            self.auto_breakdown
            or self.auto_drop
            or (self.queued_scene is not None and self.cue_on_drop)
            or self.auto_drop_flash
            or self._has_audio_palette_cycler()
        )
        if needs_audio and self._graph_unsub is None:
            events = getattr(self._ledfx, "events", None)
            if events is not None:
                self._graph_unsub = events.add_listener(
                    self._on_graph_update, Event.GRAPH_UPDATE
                )
        elif not needs_audio and self._graph_unsub is not None:
            try:
                self._graph_unsub()
            except Exception as exc:
                _LOGGER.debug("LiveState audio listener unsubscribe failed: %s", exc)
            self._graph_unsub = None

    def sync_from_live_settings(self, *, broadcast: bool = True) -> None:
        """Pull preference fields updated via PUT /api/live_settings."""
        ls = self._live_settings()
        prev_pack_drive = self.pack_drive_energy
        prev_apply_bg = self.apply_bg
        self.hype = int(ls.hype)
        self.scale_speed = bool(ls.scaleSpeed)
        self.scale_sens = bool(ls.scaleSens)
        self.scale_decay = bool(ls.scaleDecay)
        self.scale_bri = bool(ls.scaleBri)
        self.scale_elements = bool(ls.scaleElements)
        self.scale_beat_skip = bool(ls.scaleBeatSkip)
        self.scale_ambience = bool(ls.scaleAmbience)
        self.amb_baseline = int(ls.ambBaseline)
        self.amb_chill_lift = int(ls.ambChillLift)
        self.amb_peak_darken = int(ls.ambPeakDarken)
        self.amb_zero_thresh = int(ls.ambZeroThresh)
        self.break_latch = bool(ls.breakLatch)
        self.filter_cycler = bool(ls.filterCycler)
        self.cue_on_drop = bool(ls.cueOnDrop)
        self.auto_drop_flash = bool(ls.autoDropFlash)
        self.auto_breakdown = bool(ls.autoBreak)
        self.auto_drop = bool(ls.autoDrop)
        self.pack_drive_energy = bool(ls.packDriveEnergy)
        self.pack_drive_palettes = bool(ls.packDrivePalettes)
        self.apply_bg = bool(ls.applyBg)
        self.keep_palette = dict(ls.keepPalette)
        self.palette_cycle_pool = list(ls.paletteCyclePool)
        self._sync_audio_listener()
        if (
            self.energy_active
            or self.pack_drive_energy
            or prev_pack_drive
            or (self.apply_bg != prev_apply_bg)
        ):
            self.recompose()
        if broadcast:
            self.broadcast()

    def _persist_prefs(self) -> None:
        ls = self._live_settings()
        data = ls.model_dump()
        data.update(
            {
                "hype": self.hype,
                "scaleSpeed": self.scale_speed,
                "scaleSens": self.scale_sens,
                "scaleDecay": self.scale_decay,
                "scaleBri": self.scale_bri,
                "scaleElements": self.scale_elements,
                "scaleBeatSkip": self.scale_beat_skip,
                "scaleAmbience": self.scale_ambience,
                "ambBaseline": self.amb_baseline,
                "ambChillLift": self.amb_chill_lift,
                "ambPeakDarken": self.amb_peak_darken,
                "ambZeroThresh": self.amb_zero_thresh,
                "breakLatch": self.break_latch,
                "filterCycler": self.filter_cycler,
                "cueOnDrop": self.cue_on_drop,
                "autoDropFlash": self.auto_drop_flash,
                "autoBreak": self.auto_breakdown,
                "autoDrop": self.auto_drop,
                "packDriveEnergy": self.pack_drive_energy,
                "packDrivePalettes": self.pack_drive_palettes,
                "applyBg": self.apply_bg,
                "keepPalette": dict(self.keep_palette),
                "paletteCyclePool": list(self.palette_cycle_pool),
            }
        )
        self._ledfx.config.live_settings = LiveSettingsConfig.model_validate(data)
        store = getattr(self._ledfx, "config_store", None)
        if store is not None:
            store.request_save()

    # ---- Layout / Virtual Scope Helpers ------------------------------------

    def _virtual_zones(self, virtual_id: str) -> list[str]:
        """Return enabled layout IDs that include ``virtual_id``."""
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
        profiles = getattr(self._ledfx.config, "layout_profiles", None) or {}
        if z != GLOBAL_ZONE:
            prof = profiles.get(generate_id(z)) or profiles.get(z)
            if prof is not None:
                vids = [
                    vid
                    for vid in (getattr(prof, "virtuals", None) or {}).keys()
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

        # Global scope: virtuals in enabled layouts (excluding disabled-only virtuals)
        enabled_vids: set[str] = set()
        disabled_vids: set[str] = set()
        for prof in profiles.values():
            vids = getattr(prof, "virtuals", None) or {}
            if getattr(prof, "enabled", True):
                enabled_vids.update(vids.keys())
            else:
                disabled_vids.update(vids.keys())
        excluded = disabled_vids - enabled_vids
        out: list[str] = []
        for vid, v in self._ledfx.virtuals.items():
            if vid in excluded:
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
        except Exception as exc:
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

    def _active_energy_range(self) -> Mapping[str, object] | None:
        if not self.pack_drive_energy:
            return None
        pack_id = getattr(self._ledfx.config, "active_genre_pack_id", "") or ""
        packs = getattr(self._ledfx.config, "genre_packs", None) or {}
        pack = packs.get(pack_id)
        if pack is None:
            return None
        er = getattr(pack, "energy_range", None)
        if er is not None and hasattr(er, "model_dump"):
            return er.model_dump()
        if isinstance(er, Mapping):
            return er
        return None

    def _active_effect_feel(self, eff_type: str) -> dict[str, object]:
        if not self.pack_drive_energy:
            return {}
        pack_id = getattr(self._ledfx.config, "active_genre_pack_id", "") or ""
        packs = getattr(self._ledfx.config, "genre_packs", None) or {}
        pack = packs.get(pack_id)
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
        if not self.pack_drive_energy:
            return False
        pack_id = getattr(self._ledfx.config, "active_genre_pack_id", "") or ""
        packs = getattr(self._ledfx.config, "genre_packs", None) or {}
        pack = packs.get(pack_id)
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

    # ---- Deterministic Modifier Composition Pipeline -----------------------

    def has_active_modifiers(self) -> bool:
        if self.preview_raw_base:
            return False
        if self.energy_active and self.hype != 50:
            return True
        if self.energy_active and self.amb_baseline != 0:
            return True
        if any(bool(v) for v in self.active_palette.values()):
            return True
        if any(abs(int(v)) >= 1 for v in self.hue_shift.values()):
            return True
        if self.break_active and not self.break_uses_scene:
            return True
        if self.drop_active and not self.drop_uses_scene:
            return True
        if self._active_pack_has_effect_feel():
            return True
        return False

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
                            int(round(fv))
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
            if self.break_zone == GLOBAL_ZONE or self.break_zone in zones:
                effective.update(
                    build_break_patch(eff_type, effective, scale_base, schema_props)
                )
        elif self.drop_active and not self.drop_uses_scene:
            if self.drop_zone == GLOBAL_ZONE or self.drop_zone in zones:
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

    # ---- Overlay Helpers (Blackout / Whiteout / Hold Pads) -----------------

    def _sync_output_overlays(self) -> None:
        all_vids = list(self._ledfx.virtuals.keys())
        for vid in all_vids:
            v = self._ledfx.virtuals.get(vid)
            if v is None:
                continue
            if self.master_blackout:
                v.set_overlay(
                    SolidHoldOverlay(
                        overlay_id="live:master_blackout",
                        color="#000000",
                        z_order=100,
                        ramp_ms=0.0,
                        fade_ms=0.0,
                    )
                )
            else:
                v.release_overlay("live:master_blackout", fade_ms=0.0)

            if self.master_whiteout:
                v.set_overlay(
                    SolidHoldOverlay(
                        overlay_id="live:master_whiteout",
                        color="#ffffff",
                        z_order=92,
                        ramp_ms=0.0,
                        fade_ms=60.0,
                    )
                )
            else:
                v.release_overlay("live:master_whiteout", fade_ms=60.0)

        # Zone-level output modes
        profiles = getattr(self._ledfx.config, "layout_profiles", None) or {}
        for lid, prof in profiles.items():
            mode = (
                self.zone_out_mode.get(lid)
                or self.zone_out_mode.get(generate_id(lid))
                or "normal"
            )
            vids = list((getattr(prof, "virtuals", None) or {}).keys())
            oid_black = f"live:zone_blackout:{lid}"
            oid_white = f"live:zone_whiteout:{lid}"
            for vid in vids:
                v = self._ledfx.virtuals.get(vid)
                if v is None:
                    continue
                if mode == "black":
                    v.set_overlay(
                        SolidHoldOverlay(
                            overlay_id=oid_black,
                            color="#000000",
                            z_order=98,
                            ramp_ms=0.0,
                            fade_ms=0.0,
                        )
                    )
                else:
                    v.release_overlay(oid_black, fade_ms=0.0)
                if mode == "white":
                    v.set_overlay(
                        SolidHoldOverlay(
                            overlay_id=oid_white,
                            color="#ffffff",
                            z_order=91,
                            ramp_ms=0.0,
                            fade_ms=60.0,
                        )
                    )
                else:
                    v.release_overlay(oid_white, fade_ms=60.0)

    async def set_hold(
        self,
        pad_id: str,
        active: bool,
        *,
        zone_id: str | None = None,
        latched: bool = False,
        params: Mapping[str, object] | None = None,
        toggle: bool = False,
    ) -> dict[str, object]:
        async with self._lock:
            z = _norm_zone(zone_id)
            key = f"{pad_id}:{z}"
            if toggle:
                active = key not in self.active_holds
            oid = f"hold:{pad_id}:{z}"
            p = dict(params) if isinstance(params, Mapping) else {}
            vids = self._resolve_scope_virtual_ids(
                None if z == GLOBAL_ZONE else z, include_inactive=True
            )

            if pad_id == "hit-scene":
                activated = await self._set_hit_scene_locked(
                    active, zone_id=None if z == GLOBAL_ZONE else z
                )
                if active:
                    if activated:
                        self.active_holds[key] = {
                            "pad_id": pad_id,
                            "zone_id": z,
                            "latched": bool(latched),
                            "started_at": time.time(),
                        }
                else:
                    self.active_holds.pop(key, None)
                self.broadcast()
                return self.snapshot()

            if active:
                layer_spec = self._build_hold_overlay_spec(pad_id, p)
                for vid in vids:
                    v = self._ledfx.virtuals.get(vid)
                    if v is None:
                        continue
                    v.set_overlay(
                        create_overlay(
                            layer_spec["type"],  # type: ignore[arg-type]
                            oid,
                            layer_spec["params"],  # type: ignore[arg-type]
                            z_order=layer_spec["z_order"],  # type: ignore[arg-type]
                            blend_mode=layer_spec["blend_mode"],  # type: ignore[arg-type]
                        )
                    )
                hold_info: dict[str, object] = {
                    "pad_id": pad_id,
                    "zone_id": z,
                    "latched": bool(latched),
                    "started_at": time.time(),
                }
                if pad_id == "buildup":
                    spec_params = layer_spec.get("params")
                    bars_val = (
                        float(spec_params.get("bars", 4.0))
                        if isinstance(spec_params, dict)
                        and isinstance(spec_params.get("bars"), (int, float))
                        else 4.0
                    )
                    bpm_val = (
                        float(spec_params.get("bpm", 128.0))
                        if isinstance(spec_params, dict)
                        and isinstance(spec_params.get("bpm"), (int, float))
                        else self._get_effective_bpm(default=128.0)
                    )
                    hold_info["bars"] = bars_val
                    hold_info["bpm"] = bpm_val
                    hold_info["drop_flash"] = bool(p.get("drop_flash", True))
                    hold_info["fire_queue"] = bool(p.get("fire_queue", False))
                self.active_holds[key] = hold_info
            else:
                prev_hold = self.active_holds.get(key)
                buildup_progress = 0.0
                if pad_id == "buildup":
                    for vid in vids:
                        v = self._ledfx.virtuals.get(vid)
                        if v is None:
                            continue
                        for ov in v.list_overlays():
                            if ov.get("overlay_id") == oid:
                                prog = ov.get("progress")
                                if isinstance(prog, (int, float)):
                                    buildup_progress = max(buildup_progress, float(prog))
                    if buildup_progress <= 0.0 and isinstance(prev_hold, dict):
                        started = prev_hold.get("started_at")
                        bars_v = prev_hold.get("bars", 4.0)
                        bpm_v = prev_hold.get("bpm", 128.0)
                        if (
                            isinstance(started, (int, float))
                            and isinstance(bars_v, (int, float))
                            and isinstance(bpm_v, (int, float))
                            and bpm_v > 20.0
                        ):
                            total_s = max(0.25, (60.0 / float(bpm_v)) * (float(bars_v) * 4.0))
                            buildup_progress = min(1.0, max(0.0, (time.time() - float(started)) / total_s))
                raw_fade = p.get("fade_ms")
                fade_ms: float | None = None
                if (
                    isinstance(raw_fade, (int, float))
                    and not isinstance(raw_fade, bool)
                    and math.isfinite(float(raw_fade))
                ):
                    fade_ms = max(0.0, float(raw_fade))
                # Release across all virtuals so newly disabled layouts don't retain stale overlays
                for v in self._ledfx.virtuals.values():
                    if v is not None:
                        v.release_overlay(oid, fade_ms=fade_ms)
                self.active_holds.pop(key, None)

                if pad_id == "buildup" and buildup_progress >= 0.25 and isinstance(prev_hold, dict):
                    scope_z = None if z == GLOBAL_ZONE else z
                    if bool(prev_hold.get("drop_flash", True)):
                        self._trigger_drop_flash_locked(zone_id=scope_z)
                    if bool(prev_hold.get("fire_queue", False)) and self.queued_scene is not None:
                        q = self.queued_scene
                        self.queued_scene = None
                        self._sync_audio_listener()
                        qz = None if q.get("zone_id") in (None, "", GLOBAL_ZONE) else q["zone_id"]
                        self._activate_scene_locked(q["scene_id"], zone_id=qz, persist=True)

            self.broadcast()
            return self.snapshot()

    def _build_hold_overlay_spec(
        self, pad_id: str, params: dict[str, object]
    ) -> dict[str, object]:
        if pad_id == "hold-blackout":
            return {
                "type": "solid_hold",
                "z_order": 99,
                "blend_mode": "alpha",
                "params": {
                    "color": "#000000",
                    "ramp_ms": params.get("ramp_ms", 0.0),
                    "fade_ms": params.get("fade_ms", 80.0),
                },
            }
        if pad_id == "hold-blinder":
            return {
                "type": "solid_hold",
                "z_order": 90,
                "blend_mode": "alpha",
                "params": {
                    "color": params.get("color", "#ffffff"),
                    "brightness": params.get("brightness", 1.0),
                    "ramp_ms": params.get("ramp_ms", 15.0),
                    "fade_ms": params.get("fade_ms", 200.0),
                },
            }
        if pad_id == "hold-dim":
            return {
                "type": "dim",
                "z_order": 85,
                "blend_mode": "multiply",
                "params": {
                    "scale": params.get("scale", 0.25),
                    "ramp_ms": params.get("ramp_ms", 40.0),
                    "fade_ms": params.get("fade_ms", 180.0),
                },
            }
        if pad_id == "hold-strobe":
            return {
                "type": "strobe",
                "z_order": 80,
                "blend_mode": str(params.get("blend_mode", "alpha")),
                "params": {
                    "color": params.get("color", "#ffffff"),
                    "brightness": params.get("brightness", 1.0),
                    "rate_hz": params.get("rate_hz", 12.0),
                    "duty_cycle": params.get("duty_cycle", 0.30),
                    "bpm_sync": bool(params.get("bpm_sync", False)),
                    "bpm_div": params.get("bpm_div", 4.0),
                    "ramp_ms": params.get("ramp_ms", 0.0),
                    "fade_ms": params.get("fade_ms", 50.0),
                },
            }
        if pad_id == "hold-carve-strobe":
            return {
                "type": "strobe",
                "z_order": 80,
                "blend_mode": "carve",
                "params": {
                    "color": "#000000",
                    "brightness": 1.0,
                    "rate_hz": params.get("rate_hz", 10.0),
                    "duty_cycle": params.get("duty_cycle", 0.35),
                    "bpm_sync": bool(params.get("bpm_sync", True)),
                    "bpm_div": params.get("bpm_div", 4.0),
                    "ramp_ms": params.get("ramp_ms", 0.0),
                    "fade_ms": params.get("fade_ms", 40.0),
                },
            }
        if pad_id == "hold-sparkles":
            return {
                "type": "sparkle",
                "z_order": 35,
                "blend_mode": str(params.get("blend_mode", "alpha")),
                "params": {
                    "color": params.get("color", "#ffffff"),
                    "brightness": params.get("brightness", 1.0),
                    "density": params.get("density", 0.35),
                    "decay_ms": params.get("decay_ms", 220.0),
                    "source": params.get("source", "highs"),
                    "granularity": params.get("granularity", "pixel"),
                    "ramp_ms": params.get("ramp_ms", 60.0),
                    "fade_ms": params.get("fade_ms", 240.0),
                },
            }
        if pad_id == "hold-tint":
            return {
                "type": "solid_hold",
                "z_order": 20,
                "blend_mode": str(params.get("blend_mode", "alpha")),
                "params": {
                    "color": params.get("color", "#ff6600"),
                    "brightness": params.get("brightness", 1.0),
                    "opacity": params.get("opacity", 0.45),
                    "ramp_ms": params.get("ramp_ms", 120.0),
                    "fade_ms": params.get("fade_ms", 240.0),
                },
            }
        if pad_id == "buildup":
            raw_bpm = params.get("bpm")
            eff_bpm = (
                float(raw_bpm)
                if isinstance(raw_bpm, (int, float)) and 30.0 <= float(raw_bpm) <= 240.0
                else self._get_effective_bpm(default=128.0)
            )
            return {
                "type": "build_riser",
                "z_order": 55,
                "blend_mode": str(params.get("blend_mode", "alpha")),
                "params": {
                    "color": params.get("color", "#ffffff"),
                    "brightness": params.get("brightness", 1.0),
                    "bars": params.get("bars", 4.0),
                    "bpm": eff_bpm,
                    "pulses": bool(params.get("pulses", True)),
                    "ramp_ms": params.get("ramp_ms", 20.0),
                    "fade_ms": params.get("fade_ms", 180.0),
                },
            }
        return {
            "type": "solid_hold",
            "z_order": 88,
            "blend_mode": "alpha",
            "params": {
                "color": params.get("color", "#ffffff"),
                "brightness": params.get("brightness", 1.0),
                "ramp_ms": params.get("ramp_ms", 10.0),
                "fade_ms": params.get("fade_ms", 120.0),
            },
        }

    # ---- Atomic Scene Activation & Momentary Break / Drop / Hit Stack ------

    def _resolve_scene_target_vids(
        self, scene_id: str, zone_id: str | None
    ) -> set[str]:
        sc = self._ledfx.scenes.get(scene_id)
        if sc is None:
            return set()
        role_map = self._ledfx.scenes._resolve_role_map(layout_id=zone_id)
        active_set: set[str] = set()
        for src_vid, vc in sc.virtuals.items():
            if role_map is not None:
                if src_vid not in role_map:
                    continue
                target_vid = role_map[src_vid]
            else:
                target_vid = src_vid
            action = vc.action or ("activate" if vc.type else "ignore")
            if action not in ("stop", "ignore"):
                active_set.add(target_vid)
        return active_set

    async def activate_scene_atomic(
        self,
        scene_id: str,
        *,
        zone_id: str | None = None,
        keep_palette: bool | None = None,
        persist: bool = True,
    ) -> dict[str, object]:
        async with self._lock:
            self._activate_scene_locked(
                scene_id,
                zone_id=zone_id,
                keep_palette=keep_palette,
                persist=persist,
            )
            self.broadcast()
            return self.snapshot()

    def _activate_scene_locked(
        self,
        scene_id: str,
        *,
        zone_id: str | None = None,
        keep_palette: bool | None = None,
        persist: bool = True,
    ) -> bool:
        sc = self._ledfx.scenes.get(scene_id)
        if sc is None:
            return False

        z_key = _norm_zone(zone_id)
        keep = (
            bool(keep_palette)
            if keep_palette is not None
            else bool(
                self.keep_palette[z_key]
                if z_key in self.keep_palette
                else self.keep_palette.get(GLOBAL_ZONE, False)
            )
        )

        # If NOT keeping palette, clear active palette/hue override BEFORE activating
        # so the very first rendered frame uses the scene's own colors!
        if not keep:
            self.active_palette.pop(z_key, None)
            self.palette_rot_offset.pop(z_key, None)
            self.hue_shift.pop(z_key, None)
            if z_key == GLOBAL_ZONE:
                self.active_palette.clear()
                self.palette_rot_offset.clear()
                self.hue_shift.clear()

        # Stop stale overlapping virtuals in this zone so they don't bleed underneath
        target_vids = self._resolve_scene_target_vids(scene_id, zone_id)
        zone_vids = self._resolve_scope_virtual_ids(zone_id, include_inactive=False)
        for vid in zone_vids:
            if vid not in target_vids:
                try:
                    self._ledfx.virtuals.clear_effect(
                        VirtualIdStr(vid), store=persist
                    )
                except Exception as exc:
                    _LOGGER.debug(
                        "LiveState failed clearing overlapping virtual %s: %s",
                        vid,
                        exc,
                    )

        ok = self._ledfx.scenes.activate(
            scene_id,
            persist=persist,
            layout_id=zone_id,
        )
        if ok:
            self.active_scenes[z_key] = scene_id
        return ok

    def _snapshot_virtuals(self, vids: list[str]) -> dict[str, dict[str, object]]:
        snap: dict[str, dict[str, object]] = {}
        for vid in vids:
            v = self._ledfx.virtuals.get(vid)
            if v is None:
                continue
            eff = v.active_effect
            if eff is not None and not isinstance(eff, DummyEffect) and v.active:
                base = v.base_effect_config or eff.config
                snap[vid] = {
                    "active": True,
                    "type": eff.type,
                    "config": base.as_dict(),
                }
            else:
                snap[vid] = {"active": False, "type": None, "config": None}
        return snap

    def _restore_virtuals(self, snap: dict[str, dict[str, object]]) -> None:
        for vid, item in snap.items():
            if self._ledfx.virtuals.get(vid) is None:
                continue
            if item.get("active") and isinstance(item.get("type"), str):
                eff_type = str(item["type"])
                cfg_raw = item.get("config")
                cfg_dict = cfg_raw if isinstance(cfg_raw, dict) else {}
                try:
                    cfg_model = (
                        self._ledfx.effects.get_class(eff_type)
                        .config_model()
                        .model_validate(cfg_dict)
                    )
                    self._ledfx.virtuals.set_effect(
                        VirtualIdStr(vid),
                        eff_type,
                        cfg_model,
                        store=False,
                    )
                except Exception:
                    _LOGGER.debug(
                        "Failed restoring virtual %s to %s",
                        vid,
                        eff_type,
                        exc_info=True,
                    )
            else:
                try:
                    self._ledfx.virtuals.clear_effect(VirtualIdStr(vid), store=False)
                except Exception as exc:
                    _LOGGER.debug(
                        "LiveState failed clearing restored virtual %s: %s",
                        vid,
                        exc,
                    )

    def _snapshot_momentary(self, vids: list[str]) -> dict[str, object]:
        return {
            "virtuals": self._snapshot_virtuals(vids),
            "active_scenes": dict(self.active_scenes),
            "active_palette": dict(self.active_palette),
            "palette_rot_offset": dict(self.palette_rot_offset),
            "hue_shift": dict(self.hue_shift),
        }

    def _restore_momentary(self, bundle: dict[str, object]) -> None:
        virts = bundle.get("virtuals")
        if isinstance(bundle.get("active_scenes"), dict):
            self.active_scenes = dict(bundle["active_scenes"])  # type: ignore[arg-type]
        if isinstance(bundle.get("active_palette"), dict):
            self.active_palette = dict(bundle["active_palette"])  # type: ignore[arg-type]
        if isinstance(bundle.get("palette_rot_offset"), dict):
            self.palette_rot_offset = dict(bundle["palette_rot_offset"])  # type: ignore[arg-type]
        if isinstance(bundle.get("hue_shift"), dict):
            self.hue_shift = dict(bundle["hue_shift"])  # type: ignore[arg-type]
        if isinstance(virts, dict):
            self._restore_virtuals(virts)  # type: ignore[arg-type]

    def _collect_trigger_jobs(
        self, zone_id: str | None, field: str
    ) -> list[tuple[str | None, str]]:
        ls = self._live_settings()
        triggers = ls.sceneTriggers or {}
        jobs: list[tuple[str | None, str]] = []

        def _scene_valid_for_zone(zid: str | None, sid: str) -> bool:
            if not sid or self._ledfx.scenes.get(sid) is None:
                return False
            if zid is None:
                return True
            z_vids = set(self._resolve_scope_virtual_ids(zid, include_inactive=True))
            if not z_vids:
                return False
            t_vids = self._resolve_scene_target_vids(sid, zid)
            return bool(t_vids & z_vids)

        if zone_id:
            entry = triggers.get(zone_id) or triggers.get(GLOBAL_ZONE)
            sid = getattr(entry, field, "") if entry is not None else ""
            if _scene_valid_for_zone(zone_id, sid):
                jobs.append((zone_id, sid))
            return jobs
        profiles = getattr(self._ledfx.config, "layout_profiles", None) or {}
        for lid, prof in profiles.items():
            if not getattr(prof, "enabled", True):
                continue
            entry = triggers.get(lid) or triggers.get(GLOBAL_ZONE)
            sid = getattr(entry, field, "") if entry is not None else ""
            if _scene_valid_for_zone(lid, sid):
                jobs.append((lid, sid))
        if not jobs:
            entry = triggers.get(GLOBAL_ZONE)
            sid = getattr(entry, field, "") if entry is not None else ""
            if _scene_valid_for_zone(None, sid):
                jobs.append((None, sid))
        return jobs

    async def set_break(
        self, active: bool, *, zone_id: str | None = None, auto: bool = False
    ) -> dict[str, object]:
        async with self._lock:
            self._set_break_locked(active, zone_id=zone_id, auto=auto)
            self.broadcast()
            return self.snapshot()

    def _set_break_locked(
        self, active: bool, *, zone_id: str | None = None, auto: bool = False
    ) -> None:
        if active:
            if self.break_active:
                return
            self.break_active = True
            self.break_zone = _norm_zone(zone_id)
            self.auto_break_engaged = bool(auto)
            jobs = self._collect_trigger_jobs(zone_id, "breakScene")
            if jobs:
                self.break_uses_scene = True
                snap_vids = list(
                    {
                        vid
                        for zid, _ in jobs
                        for vid in self._resolve_scope_virtual_ids(
                            zid, include_inactive=True
                        )
                    }
                )
                self._momentary_restores["break"] = self._snapshot_momentary(snap_vids)
                for zid, sid in jobs:
                    self._activate_scene_locked(sid, zone_id=zid, persist=False)
            else:
                self.break_uses_scene = False
                self.recompose(zone_id=zone_id)
        else:
            if not self.break_active:
                return
            was_scene = self.break_uses_scene
            prev_zone = None if self.break_zone == GLOBAL_ZONE else self.break_zone
            self.break_active = False
            self.break_uses_scene = False
            self.auto_break_engaged = False
            snap = self._momentary_restores.pop("break", None)
            if was_scene and snap:
                self._restore_momentary(snap)
            else:
                self.recompose(zone_id=prev_zone)

    async def set_drop(
        self, active: bool, *, zone_id: str | None = None
    ) -> dict[str, object]:
        async with self._lock:
            self._set_drop_locked(active, zone_id=zone_id)
            self.broadcast()
            return self.snapshot()

    def _set_drop_locked(self, active: bool, *, zone_id: str | None = None) -> None:
        if active:
            if self.drop_active:
                return
            inherited_snap = self._momentary_restores.pop("break", None)
            if self.break_active:
                self.break_active = False
                self.break_uses_scene = False
                self.auto_break_engaged = False

            # If a scene is queued for drop, fire it permanently instead of momentary boost
            if self.queued_scene is not None:
                q = self.queued_scene
                self.queued_scene = None
                self._sync_audio_listener()
                q_zone = None if q.get("zone_id") in (None, "", GLOBAL_ZONE) else q["zone_id"]
                self._activate_scene_locked(q["scene_id"], zone_id=q_zone, persist=True)
                if self.auto_drop_flash:
                    self._trigger_drop_flash_locked(zone_id=q_zone or zone_id)
                return

            self.drop_active = True
            self.drop_zone = _norm_zone(zone_id)
            jobs = self._collect_trigger_jobs(zone_id, "dropScene")
            if jobs:
                self.drop_uses_scene = True
                snap_vids = list(
                    {
                        vid
                        for zid, _ in jobs
                        for vid in self._resolve_scope_virtual_ids(
                            zid, include_inactive=True
                        )
                    }
                )
                if inherited_snap is not None:
                    # Merge any newly targeted virtuals not already in the inherited break snapshot
                    existing_virts = inherited_snap.get("virtuals")
                    if isinstance(existing_virts, dict):
                        missing = [vid for vid in snap_vids if vid not in existing_virts]
                        if missing:
                            existing_virts.update(self._snapshot_virtuals(missing))
                    self._momentary_restores["drop"] = inherited_snap
                else:
                    self._momentary_restores["drop"] = self._snapshot_momentary(snap_vids)
                for zid, sid in jobs:
                    self._activate_scene_locked(sid, zone_id=zid, persist=False)
            else:
                self.drop_uses_scene = False
                if inherited_snap is not None:
                    # Restore pre-break scene first so Drop boost enhances it rather than the Break scene
                    self._restore_momentary(inherited_snap)
                self.recompose(zone_id=zone_id)
            if self.auto_drop_flash:
                self._trigger_drop_flash_locked(zone_id=zone_id)
        else:
            if not self.drop_active:
                return
            prev_zone = None if self.drop_zone == GLOBAL_ZONE else self.drop_zone
            self.drop_active = False
            self.drop_uses_scene = False
            snap = self._momentary_restores.pop("drop", None)
            if snap:
                self._restore_momentary(snap)
            else:
                self.recompose(zone_id=prev_zone)

    async def _set_hit_scene_locked(
        self, active: bool, *, zone_id: str | None = None
    ) -> bool:
        z_key = _norm_zone(zone_id)
        tag = f"hit:{z_key}"
        if active:
            if self.hit_scene_active.get(z_key):
                return True
            jobs = self._collect_trigger_jobs(zone_id, "hitScene")
            if not jobs:
                return False
            snap_vids = list(
                {
                    vid
                    for zid, _ in jobs
                    for vid in self._resolve_scope_virtual_ids(
                        zid, include_inactive=True
                    )
                }
            )
            self._momentary_restores[tag] = self._snapshot_momentary(snap_vids)
            self.hit_scene_active[z_key] = True
            for zid, sid in jobs:
                self._activate_scene_locked(sid, zone_id=zid, persist=False)
            return True
        if not self.hit_scene_active.get(z_key):
            return False
        self.hit_scene_active.pop(z_key, None)
        snap = self._momentary_restores.pop(tag, None)
        if snap:
            self._restore_momentary(snap)
        return True

    def _trigger_drop_flash_locked(
        self, *, zone_id: str | None = None, guard: bool = False
    ) -> None:
        if self.master_blackout:
            return
        if zone_id and self.zone_out_mode.get(zone_id) == "black":
            return
        vids = self._resolve_scope_virtual_ids(zone_id, include_inactive=False)
        params = OneshotParams(
            color="#ffffff",
            ramp_ms=5.0,
            hold_ms=90.0 if guard else 160.0,
            fade_ms=220.0 if guard else 380.0,
            brightness=1.0,
        )
        for vid in vids:
            zones = self._virtual_zones(vid)
            if any(self.zone_out_mode.get(z) == "black" for z in zones):
                continue
            try:
                self._ledfx.virtuals.oneshot(VirtualIdStr(vid), params)
            except Exception as exc:
                _LOGGER.debug(
                    "LiveState drop flash oneshot failed for %s: %s",
                    vid,
                    exc,
                )

    # ---- Audio Graph Reactor (Auto Breakdown / Auto Drop / Cue on Drop) ----

    def _on_graph_update(self, event: Event) -> None:
        graph_id = str(getattr(event, "graph_id", "") or "")
        if graph_id.startswith("melbank_") and graph_id != "melbank_0":
            return
        energy_state = str(getattr(event, "energy_state", "normal") or "normal")
        drop_now = bool(getattr(event, "drop_now", False))
        is_drop = drop_now or energy_state == "drop"
        is_breakdown = (not is_drop) and energy_state == "breakdown"
        now = time.monotonic()

        drop_edge = is_drop and not self._last_drop_active and (now - self._last_drop_at > 1.5)
        self._last_drop_active = is_drop

        will_break_enter = (
            self.auto_breakdown
            and is_breakdown
            and not self._last_breakdown_active
            and not self.break_active
            and (now - self._last_breakdown_at > 3.0)
        )
        will_break_exit = (
            self.auto_breakdown
            and not is_breakdown
            and self.auto_break_engaged
            and self.break_active
        )
        self._last_breakdown_active = is_breakdown

        if will_break_enter:
            self._last_breakdown_at = now
        if drop_edge:
            self._last_drop_at = now

        # Audio-peak Palette Cycler detection (runs in Python without browser dependency)
        audio_pal_zones: list[str] = []
        if self._has_audio_palette_cycler():
            melbank = getattr(event, "melbank", None)
            if melbank is not None and len(melbank) > 0:
                bins = min(10, len(melbank))
                bass = sum(float(melbank[i]) for i in range(bins)) / float(bins)
                is_peak = bass > 0.14 and bass > (self._pal_bass_avg * 1.42)
                self._pal_bass_avg = self._pal_bass_avg * 0.90 + bass * 0.10
                if is_peak:
                    for zk, st in self.palette_cyclers.items():
                        if not st.get("on"):
                            continue
                        if not str(st.get("mode") or "").startswith("audio_"):
                            continue
                        last_pk = float(st.get("last_peak_mono", 0.0) or 0.0)
                        if now - last_pk > 0.36:
                            st["last_peak_mono"] = now
                            audio_pal_zones.append(zk)

        if not (will_break_enter or will_break_exit or drop_edge or audio_pal_zones):
            return

        loop = getattr(self._ledfx, "loop", None)
        if loop is not None and not loop.is_closed():
            if will_break_enter or will_break_exit or drop_edge:
                loop.call_soon_threadsafe(
                    self._spawn_bg,
                    self._handle_audio_transition(
                        will_break_enter=will_break_enter,
                        will_break_exit=will_break_exit,
                        drop_edge=drop_edge,
                    ),
                )
            if audio_pal_zones:
                zones_copy = list(audio_pal_zones)
                loop.call_soon_threadsafe(
                    self._spawn_bg,
                    self._step_audio_palette_cyclers(zones_copy),
                )

    async def _handle_audio_transition(
        self,
        *,
        will_break_enter: bool,
        will_break_exit: bool,
        drop_edge: bool,
    ) -> None:
        async with self._lock:
            changed = False
            if will_break_enter:
                self._set_break_locked(True, auto=True)
                changed = True

            took_over_break = False
            if drop_edge:
                if self.queued_scene is not None and self.cue_on_drop:
                    # Drop scene takes over directly (clear break without restoring stale scene)
                    if self.auto_break_engaged and self.break_active:
                        self.break_active = False
                        self.break_uses_scene = False
                        self.auto_break_engaged = False
                        self._momentary_restores.pop("break", None)
                        took_over_break = True
                    q = self.queued_scene
                    self.queued_scene = None
                    self._sync_audio_listener()
                    q_zone = None if q.get("zone_id") in (None, "", GLOBAL_ZONE) else q["zone_id"]
                    self._activate_scene_locked(q["scene_id"], zone_id=q_zone, persist=True)
                    changed = True
                elif self.auto_drop:
                    jobs = self._collect_trigger_jobs(None, "dropScene")
                    if jobs:
                        if self.auto_break_engaged and self.break_active:
                            self.break_active = False
                            self.break_uses_scene = False
                            self.auto_break_engaged = False
                            self._momentary_restores.pop("break", None)
                            took_over_break = True
                        for zid, sid in jobs:
                            self._activate_scene_locked(sid, zone_id=zid, persist=True)
                        changed = True
            if will_break_exit and not took_over_break:
                self._set_break_locked(False, auto=True)
                changed = True
            if drop_edge and self.auto_drop_flash:
                self._trigger_drop_flash_locked()

            if changed:
                self.broadcast()

    # ---- Server-Side Palette & Scene Cyclers (Plan A3 Phase 4) -------------

    def _get_effective_bpm(self, default: float = 120.0) -> float:
        audio = getattr(self._ledfx, "audio", None)
        if audio is not None:
            for fn_name in ("active_bpm", "_effective_bpm", "detected_bpm"):
                fn = getattr(audio, fn_name, None)
                if callable(fn):
                    try:
                        val = float(fn())
                        if math.isfinite(val) and 30.0 <= val <= 240.0:
                            return val
                    except (TypeError, ValueError):
                        pass
            audio_cfg = getattr(audio, "_config", None)
            cfg_bpm = getattr(audio_cfg, "active_bpm", None)
            if isinstance(cfg_bpm, (int, float)) and not isinstance(cfg_bpm, bool):
                val = float(cfg_bpm)
                if math.isfinite(val) and 30.0 <= val <= 240.0:
                    return val
        return default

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

    @staticmethod
    def _pick_next_idx(length: int, cur_idx: int, rand: bool) -> int:
        if length <= 1:
            return 0
        if not rand:
            return (cur_idx + 1) % length
        nxt = random.randrange(length)
        if nxt == cur_idx:
            nxt = (cur_idx + 1 + random.randrange(length - 1)) % length
        return nxt

    def _scene_interval_s(self, div_raw: object) -> float:
        s = str(div_raw or "16b").strip().lower()
        if s.endswith("s"):
            try:
                sec = float(s[:-1])
                if math.isfinite(sec):
                    return max(1.0, min(3600.0, sec))
            except ValueError:
                pass
            return 16.0
        try:
            beats = float(s.rstrip("b"))
            if not math.isfinite(beats):
                beats = 16.0
        except ValueError:
            beats = 16.0
        bpm = self._get_effective_bpm(default=120.0)
        return max(0.5, min(3600.0, (60.0 / bpm) * max(1.0, beats)))

    def _palette_groups(self, kind_filter: str | None = None) -> list[dict[str, object]]:
        palettes = getattr(self._ledfx.config, "palettes", None) or []
        groups: list[dict[str, object]] = []
        by_key: dict[str, dict[str, object]] = {}
        for p in palettes:
            p_kind = getattr(p, "kind", None) or (
                p.get("kind") if isinstance(p, Mapping) else "color"
            ) or "color"
            if kind_filter and p_kind != kind_filter:
                continue
            name = str(
                getattr(p, "name", None)
                or (p.get("name") if isinstance(p, Mapping) else "")
                or ""
            )
            if not name:
                continue
            grp_name = str(
                getattr(p, "group", None)
                or (p.get("group") if isinstance(p, Mapping) else "")
                or ""
            ).strip()
            gkey = grp_name or name
            entry = by_key.get(gkey)
            if entry is None:
                entry = {"key": gkey, "items": []}
                by_key[gkey] = entry
                groups.append(entry)
            items = entry["items"]
            if isinstance(items, list):
                items.append(p)
        return groups

    def _palette_name(self, pal: object) -> str:
        if isinstance(pal, Mapping):
            return str(pal.get("name") or "")
        return str(getattr(pal, "name", "") or "")

    def _palette_kind(self, pal: object) -> str:
        if isinstance(pal, Mapping):
            return str(pal.get("kind") or "color")
        return str(getattr(pal, "kind", "color") or "color")

    def _palette_default_hue(self, pal: object) -> int:
        raw = (
            pal.get("default_hue")
            if isinstance(pal, Mapping)
            else getattr(pal, "default_hue", 210)
        )
        return norm_hue_360(raw if isinstance(raw, (int, float)) else 210)

    def _get_or_init_pal_cycler(self, z_key: str) -> dict[str, object]:
        st = self.palette_cyclers.get(z_key)
        if st is None:
            st = {
                "on": False,
                "mode": "bpm_pal",
                "div": 1.0,
                "rand": False,
                "pool": None,
                "idx": 0,
                "next_at": 0.0,
                "next_mono": 0.0,
                "smooth_mono": 0.0,
                "smooth_hue_accum": 0.0,
                "last_peak_mono": 0.0,
            }
            self.palette_cyclers[z_key] = st
        return st

    def _get_or_init_scene_cycler(self, z_key: str) -> dict[str, object]:
        st = self.scene_cyclers.get(z_key)
        if st is None:
            st = {
                "on": False,
                "div": "16b",
                "rand": False,
                "pool": None,
                "idx": 0,
                "next_at": 0.0,
                "next_mono": 0.0,
            }
            self.scene_cyclers[z_key] = st
        return st

    def _serialize_cyclers(
        self, cyclers: dict[str, dict[str, object]]
    ) -> dict[str, dict[str, object]]:
        out: dict[str, dict[str, object]] = {}
        for zk, st in cyclers.items():
            raw_pool = st.get("pool")
            item: dict[str, object] = {
                "on": bool(st.get("on", False)),
                "div": st.get("div"),
                "rand": bool(st.get("rand", False)),
                "pool": list(raw_pool) if isinstance(raw_pool, list) else None,
                "nextAtMs": int(round(float(st.get("next_at", 0.0) or 0.0) * 1000.0)),
            }
            if "mode" in st:
                item["mode"] = str(st.get("mode") or "bpm_pal")
            out[zk] = item
        return out

    def _sync_cycler_task(self) -> None:
        active = self._has_any_active_cycler()
        if active:
            if self._cycler_task is None or self._cycler_task.done():
                loop = getattr(self._ledfx, "loop", None)
                if loop is not None and not loop.is_closed():
                    self._cycler_task = loop.create_task(self._cycler_loop())
        elif self._cycler_task is not None:
            self._cycler_task.cancel()
            self._cycler_task = None

    async def set_cycler(
        self, payload: Mapping[str, object], *, zone_id: str | None = None
    ) -> dict[str, object]:
        kind = str(payload.get("kind") or "").strip().lower()
        if kind not in ("palette", "scene"):
            raise ValueError('cycler_set requires kind "palette" or "scene"')
        z_key = _norm_zone(zone_id)
        async with self._lock:
            now_mono = time.monotonic()
            now_wall = time.time()
            if kind == "palette":
                st = self._get_or_init_pal_cycler(z_key)
                was_on = bool(st.get("on", False))
                prev_div = float(st.get("div", 1.0) or 1.0)
                prev_mode = str(st.get("mode") or "bpm_pal")
                if "mode" in payload and isinstance(payload["mode"], str):
                    st["mode"] = payload["mode"].strip() or "bpm_pal"
                if "div" in payload:
                    raw_div = payload["div"]
                    if (
                        isinstance(raw_div, (int, float))
                        and not isinstance(raw_div, bool)
                        and math.isfinite(float(raw_div))
                    ):
                        st["div"] = max(0.25, min(32.0, float(raw_div)))
                if "rand" in payload:
                    st["rand"] = bool(payload["rand"])
                if "pool" in payload:
                    raw_pool = payload["pool"]
                    if raw_pool is None:
                        st["pool"] = None
                    elif isinstance(raw_pool, list):
                        st["pool"] = [
                            str(x) for x in raw_pool if isinstance(x, str)
                        ]
                if "on" in payload:
                    st["on"] = bool(payload["on"])
                if st["on"]:
                    bpm = self._get_effective_bpm(default=120.0)
                    div_f = float(st.get("div", 1.0) or 1.0)
                    interval_s = max(0.15, (60.0 / bpm) * div_f)
                    step_now = bool(payload.get("step_now"))
                    if step_now:
                        if str(st.get("mode") or "") != "param_smooth":
                            self._step_palette_cycler_locked(z_key, st)
                        st["next_mono"] = now_mono + interval_s
                        st["next_at"] = now_wall + interval_s
                        st["smooth_mono"] = now_mono
                        st["smooth_hue_accum"] = 0.0
                    elif (
                        not was_on
                        or div_f != prev_div
                        or str(st.get("mode") or "") != prev_mode
                        or float(st.get("next_mono", 0.0) or 0.0) <= 0.0
                    ):
                        st["next_mono"] = now_mono + interval_s
                        st["next_at"] = now_wall + interval_s
                        st["smooth_mono"] = now_mono
                        st["smooth_hue_accum"] = 0.0
                else:
                    st["next_at"] = 0.0
                    st["next_mono"] = 0.0
                    st["smooth_hue_accum"] = 0.0
            else:
                st = self._get_or_init_scene_cycler(z_key)
                was_on = bool(st.get("on", False))
                prev_div_s = str(st.get("div") or "16b")
                if "div" in payload and payload["div"] is not None:
                    st["div"] = str(payload["div"]).strip() or "16b"
                if "rand" in payload:
                    st["rand"] = bool(payload["rand"])
                if "pool" in payload:
                    raw_pool = payload["pool"]
                    if raw_pool is None:
                        st["pool"] = None
                    elif isinstance(raw_pool, list):
                        st["pool"] = [
                            str(x) for x in raw_pool if isinstance(x, str)
                        ]
                if "on" in payload:
                    st["on"] = bool(payload["on"])
                if st["on"]:
                    interval_s = self._scene_interval_s(st.get("div", "16b"))
                    step_now = bool(payload.get("step_now"))
                    if step_now:
                        self._step_scene_cycler_locked(z_key, st)
                        st["next_mono"] = now_mono + interval_s
                        st["next_at"] = now_wall + interval_s
                    elif (
                        not was_on
                        or str(st.get("div") or "16b") != prev_div_s
                        or float(st.get("next_mono", 0.0) or 0.0) <= 0.0
                    ):
                        st["next_mono"] = now_mono + interval_s
                        st["next_at"] = now_wall + interval_s
                else:
                    st["next_at"] = 0.0
                    st["next_mono"] = 0.0

            self._sync_audio_listener()
            self._sync_cycler_task()
            self.broadcast()
            return self.snapshot()

    def _get_layout_profile(self, z_key: str) -> object | None:
        profiles = getattr(self._ledfx.config, "layout_profiles", None) or {}
        return profiles.get(z_key) or profiles.get(generate_id(z_key))

    def _is_zone_enabled(self, z_key: str) -> bool:
        if z_key == GLOBAL_ZONE:
            return True
        prof = self._get_layout_profile(z_key)
        return prof is not None and bool(getattr(prof, "enabled", True))

    def _set_zone_palette_locked(self, z_key: str, palette_name: str) -> None:
        if z_key == GLOBAL_ZONE:
            self.active_palette.clear()
            self.palette_rot_offset.clear()
        else:
            self.palette_rot_offset.pop(z_key, None)
        if palette_name:
            self.active_palette[z_key] = palette_name
        else:
            self.active_palette.pop(z_key, None)

    def _step_smooth_param_hue_locked(
        self, z_key: str, st: dict[str, object], dt_s: float
    ) -> bool:
        pal_name = self.active_palette.get(z_key) or self.active_palette.get(GLOBAL_ZONE)
        pal = self._find_palette(pal_name) if pal_name else None
        if pal is None or self._palette_kind(pal) != "parametric":
            p_groups = self._palette_groups("parametric")
            if not p_groups:
                return False
            items = p_groups[0]["items"]
            if not isinstance(items, list) or not items:
                return False
            pal = items[0]
            self._set_zone_palette_locked(z_key, self._palette_name(pal))
        bpm = self._get_effective_bpm(default=120.0)
        dt_beats = dt_s / (60.0 / bpm)
        div_f = max(0.5, float(st.get("div", 1.0) or 1.0))
        deg_per_beat = 30.0 / div_f
        accum = float(st.get("smooth_hue_accum", 0.0) or 0.0) + dt_beats * deg_per_beat
        delta = int(math.floor(accum))
        if delta < 1:
            st["smooth_hue_accum"] = accum
            return False
        st["smooth_hue_accum"] = accum - float(delta)
        cur_hue = self.param_base_hue.get(
            z_key, self.param_base_hue.get(GLOBAL_ZONE, self._palette_default_hue(pal))
        )
        next_hue = norm_hue_360(cur_hue + delta)
        if z_key == GLOBAL_ZONE:
            self.param_base_hue.clear()
            self.param_base_hue[GLOBAL_ZONE] = next_hue
        else:
            self.param_base_hue[z_key] = next_hue
        scope = None if z_key == GLOBAL_ZONE else z_key
        self.recompose(zone_id=scope)
        return True

    def _group_matches_pool(
        self, group: dict[str, object], pool_set: set[str]
    ) -> bool:
        if str(group["key"]) in pool_set:
            return True
        items = group.get("items")
        if isinstance(items, list):
            return any(self._palette_name(it) in pool_set for it in items)
        return False

    def _step_palette_cycler_locked(
        self, z_key: str, st: dict[str, object]
    ) -> bool:
        mode = str(st.get("mode") or "bpm_pal")
        rand = bool(st.get("rand", False))
        pool_list = st.get("pool")
        pool_set: set[str] | None = (
            set(pool_list) if isinstance(pool_list, list) else None
        )
        cur_name = self.active_palette.get(z_key) or self.active_palette.get(GLOBAL_ZONE)
        cur_pal = self._find_palette(cur_name) if cur_name else None
        scope = None if z_key == GLOBAL_ZONE else z_key

        if mode in ("bpm_jump45", "bpm_jump90", "bpm_jump137", "audio_jump90"):
            base = (
                cur_pal
                if cur_pal is not None and self._palette_kind(cur_pal) == "parametric"
                else None
            )
            if base is None:
                p_groups = self._palette_groups("parametric")
                if not p_groups:
                    return False
                items = p_groups[0]["items"]
                if not isinstance(items, list) or not items:
                    return False
                base = items[0]
                self._set_zone_palette_locked(z_key, self._palette_name(base))
            base_step = 45 if mode == "bpm_jump45" else (137 if mode == "bpm_jump137" else 90)
            step = random.randint(35, 179) if rand else base_step
            cur_hue = self.param_base_hue.get(
                z_key, self.param_base_hue.get(GLOBAL_ZONE, self._palette_default_hue(base))
            )
            next_hue = norm_hue_360(cur_hue + step)
            if z_key == GLOBAL_ZONE:
                self.param_base_hue.clear()
                self.param_base_hue[GLOBAL_ZONE] = next_hue
            else:
                self.param_base_hue[z_key] = next_hue
            self.recompose(zone_id=scope)
            return True

        if mode in ("bpm_param_rec", "audio_param_rec"):
            groups = self._palette_groups("parametric")
            if pool_set is not None:
                if not pool_set:
                    return False
                groups = [g for g in groups if self._group_matches_pool(g, pool_set)]
            if not groups:
                return False
            idx = self._pick_next_idx(len(groups), int(st.get("idx", 0) or 0), rand)
            st["idx"] = idx
            items = groups[idx]["items"]
            if not isinstance(items, list) or not items:
                return False
            picked = items[0]
            self._set_zone_palette_locked(z_key, self._palette_name(picked))
            if z_key not in self.param_base_hue and GLOBAL_ZONE not in self.param_base_hue:
                self.param_base_hue[z_key] = self._palette_default_hue(picked)
            self.recompose(zone_id=scope)
            return True

        if mode.endswith("_rot"):
            if cur_pal is None:
                c_groups = self._palette_groups("color")
                if c_groups and isinstance(c_groups[0]["items"], list) and c_groups[0]["items"]:
                    self._set_zone_palette_locked(z_key, self._palette_name(c_groups[0]["items"][0]))
                else:
                    return False
            cur_rot = int(
                self.palette_rot_offset.get(
                    z_key, self.palette_rot_offset.get(GLOBAL_ZONE, 0)
                )
            )
            next_rot = (cur_rot + 1) % 4
            if z_key == GLOBAL_ZONE:
                self.palette_rot_offset.clear()
                self.palette_rot_offset[GLOBAL_ZONE] = next_rot
            else:
                self.palette_rot_offset[z_key] = next_rot
            self.recompose(zone_id=scope)
            return True

        if mode.endswith("_var"):
            if cur_pal is None:
                return False
            all_groups = self._palette_groups()
            cur_nm = self._palette_name(cur_pal)
            target_items: list[object] = []
            for g in all_groups:
                items = g["items"]
                if isinstance(items, list) and any(
                    self._palette_name(it) == cur_nm for it in items
                ):
                    target_items = items
                    break
            if len(target_items) <= 1:
                return False
            cur_idx = next(
                (i for i, it in enumerate(target_items) if self._palette_name(it) == cur_nm),
                0,
            )
            nxt_idx = self._pick_next_idx(len(target_items), cur_idx, rand)
            self._set_zone_palette_locked(z_key, self._palette_name(target_items[nxt_idx]))
            self.recompose(zone_id=scope)
            return True

        # Default: bpm_pal / audio_pal — step through color palette groups
        groups = self._palette_groups("color")
        if pool_set is not None:
            if not pool_set:
                return False
            groups = [g for g in groups if self._group_matches_pool(g, pool_set)]
        if not groups:
            return False
        idx = self._pick_next_idx(len(groups), int(st.get("idx", 0) or 0), rand)
        st["idx"] = idx
        items = groups[idx]["items"]
        if not isinstance(items, list) or not items:
            return False
        self._set_zone_palette_locked(z_key, self._palette_name(items[0]))
        self.recompose(zone_id=scope)
        return True

    def _effective_layout_scene_tag(self, z_key: str) -> str:
        prof = self._get_layout_profile(z_key)
        if prof is None:
            return ""
        tag = str(getattr(prof, "scene_tag", "") or "").strip().lower()
        if tag:
            return tag
        parent_id = str(getattr(prof, "parent_layout_id", "") or "").strip()
        if parent_id:
            parent_prof = self._get_layout_profile(parent_id)
            if parent_prof is not None:
                return str(getattr(parent_prof, "scene_tag", "") or "").strip().lower()
        return ""

    def _scene_cycle_candidates(
        self, z_key: str, st: dict[str, object]
    ) -> list[str]:
        pool_list = st.get("pool")
        if isinstance(pool_list, list):
            if len(pool_list) == 0:
                return []
            ids = [
                sid
                for sid in pool_list
                if isinstance(sid, str) and self._ledfx.scenes.get(sid) is not None
            ]
        else:
            ids = list(self._ledfx.scenes.keys())
            if z_key != GLOBAL_ZONE:
                tag = self._effective_layout_scene_tag(z_key)
                zone_vids = set(
                    self._resolve_scope_virtual_ids(z_key, include_inactive=True)
                )
                matched: list[str] = []
                for sid in ids:
                    sc = self._ledfx.scenes.get(sid)
                    if sc is None:
                        continue
                    if tag:
                        sc_tags = [
                            str(t).strip().lower()
                            for t in (getattr(sc, "scene_tags", None) or "").split(",")
                            if str(t).strip()
                        ]
                        if sc_tags and tag not in sc_tags:
                            continue
                    # Ensure the scene actually targets at least one virtual in this zone
                    if zone_vids:
                        t_vids = self._resolve_scene_target_vids(sid, z_key)
                        if not (t_vids & zone_vids):
                            continue
                    matched.append(sid)
                ids = matched
            else:
                profiles = getattr(self._ledfx.config, "layout_profiles", None) or {}
                if profiles:
                    allowed_vids = set(
                        self._resolve_scope_virtual_ids(None, include_inactive=True)
                    )
                    if allowed_vids:
                        filtered_global: list[str] = []
                        for sid in ids:
                            sc = self._ledfx.scenes.get(sid)
                            if sc is None:
                                continue
                            t_vids = self._resolve_scene_target_vids(sid, None)
                            if not t_vids or (t_vids & allowed_vids):
                                filtered_global.append(sid)
                        ids = filtered_global
        if self.filter_cycler and ids:
            tier_tags = (
                {"chill", "ambient", "calm", "breakdown", "slow"}
                if self.hype < 33
                else (
                    {"peak", "drop", "hype", "fast", "intense", "strobe"}
                    if self.hype > 66
                    else {"groove", "mid", "normal"}
                )
            )
            filtered = []
            for sid in ids:
                sc = self._ledfx.scenes.get(sid)
                sc_tags = {
                    str(t).strip().lower()
                    for t in (getattr(sc, "scene_tags", None) or "").split(",")
                    if str(t).strip()
                }
                if sc_tags & tier_tags:
                    filtered.append(sid)
            if filtered:
                ids = filtered
        return ids

    def _step_scene_cycler_locked(
        self, z_key: str, st: dict[str, object]
    ) -> bool:
        ids = self._scene_cycle_candidates(z_key, st)
        if not ids:
            return False
        idx = self._pick_next_idx(
            len(ids), int(st.get("idx", 0) or 0), bool(st.get("rand", False))
        )
        st["idx"] = idx
        scope = None if z_key == GLOBAL_ZONE else z_key
        return self._activate_scene_locked(ids[idx], zone_id=scope, persist=True)

    async def _step_audio_palette_cyclers(self, zone_keys: list[str]) -> None:
        async with self._lock:
            changed = False
            for zk in zone_keys:
                st = self.palette_cyclers.get(zk)
                if st is None or not st.get("on"):
                    continue
                if not self._is_zone_enabled(zk):
                    st["on"] = False
                    changed = True
                    continue
                if self._step_palette_cycler_locked(zk, st):
                    changed = True
            if changed:
                self._sync_audio_listener()
                self._sync_cycler_task()
                self.broadcast()

    async def _cycler_loop(self) -> None:
        try:
            while True:
                await asyncio.sleep(0.05)
                async with self._lock:
                    if not self._has_any_active_cycler():
                        self._cycler_task = None
                        return
                    now_mono = time.monotonic()
                    now_wall = time.time()
                    bpm = self._get_effective_bpm(default=120.0)
                    changed = False
                    smooth_changed = False

                    for zk, st in list(self.palette_cyclers.items()):
                        if not st.get("on"):
                            continue
                        if not self._is_zone_enabled(zk):
                            st["on"] = False
                            self._sync_audio_listener()
                            changed = True
                            continue
                        mode = str(st.get("mode") or "bpm_pal")
                        if mode == "param_smooth":
                            last_s = float(st.get("smooth_mono", 0.0) or 0.0)
                            if now_mono - last_s >= 0.12:
                                dt_s = min(0.5, now_mono - last_s) if last_s > 0 else 0.12
                                st["smooth_mono"] = now_mono
                                if self._step_smooth_param_hue_locked(zk, st, dt_s):
                                    smooth_changed = True
                        elif mode.startswith("bpm"):
                            next_m = float(st.get("next_mono", 0.0) or 0.0)
                            if now_mono >= next_m:
                                div_f = max(0.25, float(st.get("div", 1.0) or 1.0))
                                interval_s = max(0.15, (60.0 / bpm) * div_f)
                                st["next_mono"] = now_mono + interval_s
                                st["next_at"] = now_wall + interval_s
                                if self._step_palette_cycler_locked(zk, st):
                                    changed = True

                    for zk, st in list(self.scene_cyclers.items()):
                        if not st.get("on"):
                            continue
                        if not self._is_zone_enabled(zk):
                            st["on"] = False
                            changed = True
                            continue
                        next_m = float(st.get("next_mono", 0.0) or 0.0)
                        if now_mono >= next_m:
                            interval_s = self._scene_interval_s(st.get("div", "16b"))
                            st["next_mono"] = now_mono + interval_s
                            st["next_at"] = now_wall + interval_s
                            if self._step_scene_cycler_locked(zk, st):
                                changed = True

                    if changed:
                        self.broadcast()
                    elif smooth_changed and (
                        now_mono - self._last_smooth_broadcast_mono >= 0.25
                    ):
                        self._last_smooth_broadcast_mono = now_mono
                        self.broadcast()
        except asyncio.CancelledError:
            return
        except Exception:
            _LOGGER.exception("Server-side cycler loop failed")
            self._cycler_task = None

    # ---- Patch / Action Entry Points & Snapshot Serialization --------------

    async def patch_state(self, patch: Mapping[str, object]) -> dict[str, object]:
        async with self._lock:
            prefs_dirty = False
            needs_recompose = False
            overlays_dirty = False

            def _bool(val: object) -> bool:
                return bool(val)

            def _finite_float(val: object, field: str) -> float:
                if isinstance(val, bool) or not isinstance(val, (int, float)):
                    raise ValueError(f"{field} must be a finite number")
                fv = float(val)
                if not math.isfinite(fv):
                    raise ValueError(f"{field} must be a finite number")
                return fv

            if "hype" in patch:
                self.hype = max(0, min(100, int(round(_finite_float(patch["hype"], "hype")))))
                self.energy_active = True
                prefs_dirty = True
                needs_recompose = True

            bool_map: tuple[tuple[str, str, bool], ...] = (
                ("scaleSpeed", "scale_speed", True),
                ("scaleSens", "scale_sens", True),
                ("scaleDecay", "scale_decay", True),
                ("scaleBri", "scale_bri", True),
                ("scaleElements", "scale_elements", True),
                ("scaleBeatSkip", "scale_beat_skip", True),
                ("scaleAmbience", "scale_ambience", True),
                ("breakLatch", "break_latch", False),
                ("filterCycler", "filter_cycler", False),
                ("cueOnDrop", "cue_on_drop", False),
                ("autoDropFlash", "auto_drop_flash", False),
                ("autoBreak", "auto_breakdown", False),
                ("autoBreakdown", "auto_breakdown", False),
                ("autoDrop", "auto_drop", False),
                ("packDriveEnergy", "pack_drive_energy", True),
                ("packDrivePalettes", "pack_drive_palettes", False),
                ("applyBg", "apply_bg", True),
            )
            for key, attr, triggers_recompose in bool_map:
                if key in patch:
                    setattr(self, attr, _bool(patch[key]))
                    if triggers_recompose and key.startswith("scale"):
                        self.energy_active = True
                    prefs_dirty = True
                    if triggers_recompose:
                        needs_recompose = True

            int_clamps: tuple[tuple[str, str, int, int], ...] = (
                ("ambBaseline", "amb_baseline", -50, 80),
                ("ambChillLift", "amb_chill_lift", 0, 100),
                ("ambPeakDarken", "amb_peak_darken", 0, 100),
                ("ambZeroThresh", "amb_zero_thresh", 10, 45),
            )
            for key, attr, lo, hi in int_clamps:
                if key in patch:
                    fv = _finite_float(patch[key], key)
                    setattr(self, attr, max(lo, min(hi, int(round(fv)))))
                    self.energy_active = True
                    prefs_dirty = True
                    needs_recompose = True

            if "keepPalette" in patch and isinstance(patch["keepPalette"], Mapping):
                for zk, val in patch["keepPalette"].items():
                    if isinstance(zk, str):
                        self.keep_palette[_norm_zone(zk)] = bool(val)
                prefs_dirty = True

            if "paletteCyclePool" in patch and isinstance(patch["paletteCyclePool"], list):
                self.palette_cycle_pool = [
                    str(x) for x in patch["paletteCyclePool"] if isinstance(x, str)
                ]
                prefs_dirty = True

            if "masterBlackout" in patch:
                self.master_blackout = bool(patch["masterBlackout"])
                if self.master_blackout:
                    self.master_whiteout = False
                overlays_dirty = True

            if "masterWhiteout" in patch:
                self.master_whiteout = bool(patch["masterWhiteout"])
                if self.master_whiteout:
                    self.master_blackout = False
                overlays_dirty = True

            if "zoneOutMode" in patch and isinstance(patch["zoneOutMode"], Mapping):
                for zk, mode in patch["zoneOutMode"].items():
                    if not isinstance(zk, str):
                        continue
                    m = str(mode or "normal").lower()
                    if m in ("black", "white"):
                        self.zone_out_mode[zk] = m
                    else:
                        self.zone_out_mode.pop(zk, None)
                overlays_dirty = True

            if "activePalette" in patch and isinstance(patch["activePalette"], Mapping):
                for zk, pname in patch["activePalette"].items():
                    if not isinstance(zk, str):
                        continue
                    norm_z = _norm_zone(zk)
                    self._set_zone_palette_locked(norm_z, str(pname) if pname else "")
                needs_recompose = True

            if "paramBaseHue" in patch and isinstance(patch["paramBaseHue"], Mapping):
                for zk, hue in patch["paramBaseHue"].items():
                    if isinstance(zk, str):
                        hv = _finite_float(hue, f"paramBaseHue.{zk}")
                        norm_z = _norm_zone(zk)
                        if norm_z == GLOBAL_ZONE:
                            self.param_base_hue.clear()
                        self.param_base_hue[norm_z] = norm_hue_360(hv)
                needs_recompose = True

            if "hueShift" in patch and isinstance(patch["hueShift"], Mapping):
                for zk, deg in patch["hueShift"].items():
                    if isinstance(zk, str):
                        dv = _finite_float(deg, f"hueShift.{zk}")
                        norm_z = _norm_zone(zk)
                        val = max(-180, min(180, int(round(dv))))
                        if norm_z == GLOBAL_ZONE:
                            self.hue_shift.clear()
                        if val == 0:
                            self.hue_shift.pop(norm_z, None)
                        else:
                            self.hue_shift[norm_z] = val
                needs_recompose = True

            if "previewRawBase" in patch:
                self.preview_raw_base = bool(patch["previewRawBase"])
                needs_recompose = True

            if "energyActive" in patch:
                self.energy_active = bool(patch["energyActive"])
                needs_recompose = True

            if overlays_dirty:
                self._sync_output_overlays()
            if needs_recompose:
                zone_hint = patch.get("zoneId")
                self.recompose(
                    zone_id=str(zone_hint) if isinstance(zone_hint, str) and zone_hint else None
                )
            if prefs_dirty:
                self._persist_prefs()
            self._sync_audio_listener()
            self.broadcast()
            return self.snapshot()

    async def handle_action(
        self, action: str, payload: Mapping[str, object]
    ) -> dict[str, object]:
        act = str(action or "").strip().lower()
        zone_raw = payload.get("zone_id") or payload.get("zoneId")
        zone_id = str(zone_raw).strip() if isinstance(zone_raw, str) and zone_raw.strip() else None

        if act == "activate_scene":
            sid = str(payload.get("scene_id") or payload.get("sceneId") or "").strip()
            if not sid:
                raise ValueError("scene_id is required")
            kp_raw = payload.get("keep_palette", payload.get("keepPalette"))
            kp = bool(kp_raw) if kp_raw is not None else None
            return await self.activate_scene_atomic(sid, zone_id=zone_id, keep_palette=kp)

        if act in ("hold_start", "hold_end", "hold_toggle"):
            pad_id = str(payload.get("pad_id") or payload.get("padId") or "").strip()
            if not pad_id:
                raise ValueError("pad_id is required")
            params = payload.get("params")
            return await self.set_hold(
                pad_id,
                act == "hold_start",
                zone_id=zone_id,
                latched=bool(payload.get("latched", False)),
                params=params if isinstance(params, Mapping) else None,
                toggle=(act == "hold_toggle"),
            )

        if act == "break_set":
            return await self.set_break(bool(payload.get("active", False)), zone_id=zone_id)

        if act == "drop_set":
            return await self.set_drop(bool(payload.get("active", False)), zone_id=zone_id)

        if act == "hit_scene_set":
            return await self.set_hold(
                "hit-scene",
                bool(payload.get("active", False)),
                zone_id=zone_id,
            )

        if act == "queue_scene":
            sid = str(payload.get("scene_id") or payload.get("sceneId") or "").strip()
            if not sid:
                raise ValueError("scene_id is required")
            async with self._lock:
                self.queued_scene = {"scene_id": sid, "zone_id": zone_id or ""}
                self._sync_audio_listener()
                self.broadcast()
                return self.snapshot()

        if act == "clear_queue":
            async with self._lock:
                self.queued_scene = None
                self._sync_audio_listener()
                self.broadcast()
                return self.snapshot()

        if act == "fire_queue":
            async with self._lock:
                if self.queued_scene is not None:
                    q = self.queued_scene
                    self.queued_scene = None
                    self._sync_audio_listener()
                    qz = q["zone_id"] or None
                    self._activate_scene_locked(q["scene_id"], zone_id=qz, persist=True)
                    self.broadcast()
                return self.snapshot()

        if act == "set_palette":
            pname = str(payload.get("palette_name") or payload.get("paletteName") or "").strip()
            patch_dict: dict[str, object] = {
                "activePalette": {_norm_zone(zone_id): pname},
            }
            if zone_id:
                patch_dict["zoneId"] = zone_id
            bh = payload.get("base_hue", payload.get("baseHue"))
            if isinstance(bh, (int, float)):
                patch_dict["paramBaseHue"] = {_norm_zone(zone_id): norm_hue_360(bh)}
            return await self.patch_state(patch_dict)

        if act == "clear_palette":
            patch_dict = {"activePalette": {_norm_zone(zone_id): ""}}
            if zone_id:
                patch_dict["zoneId"] = zone_id
            return await self.patch_state(patch_dict)

        if act == "set_out_mode":
            mode = str(payload.get("mode") or "normal").lower()
            if zone_id is None:
                return await self.patch_state(
                    {
                        "masterBlackout": mode == "black",
                        "masterWhiteout": mode == "white",
                    }
                )
            return await self.patch_state({"zoneOutMode": {zone_id: mode}})

        if act == "set_preview_raw_base":
            return await self.patch_state(
                {"previewRawBase": bool(payload.get("enabled", False))}
            )

        if act == "drop_flash":
            async with self._lock:
                self._trigger_drop_flash_locked(
                    zone_id=zone_id, guard=bool(payload.get("guard", False))
                )
                return self.snapshot()

        if act == "recompose":
            async with self._lock:
                self.recompose(zone_id=zone_id)
                return self.snapshot()

        if act == "cycler_set":
            return await self.set_cycler(payload, zone_id=zone_id)

        raise ValueError(f"Unknown live_state action: {action!r}")

    def snapshot(self) -> dict[str, object]:
        overlays_by_id: dict[str, dict[str, object]] = {}
        for vid, v in self._ledfx.virtuals.items():
            for ov in v.list_overlays():
                oid = str(ov.get("overlay_id") or "")
                if not oid:
                    continue
                entry = overlays_by_id.setdefault(oid, {**ov, "virtual_ids": []})
                vlist = entry.get("virtual_ids")
                if isinstance(vlist, list) and vid not in vlist:
                    vlist.append(vid)

        return {
            "energyActive": self.energy_active,
            "hype": self.hype,
            "scaleSpeed": self.scale_speed,
            "scaleSens": self.scale_sens,
            "scaleDecay": self.scale_decay,
            "scaleBri": self.scale_bri,
            "scaleElements": self.scale_elements,
            "scaleBeatSkip": self.scale_beat_skip,
            "scaleAmbience": self.scale_ambience,
            "ambBaseline": self.amb_baseline,
            "ambChillLift": self.amb_chill_lift,
            "ambPeakDarken": self.amb_peak_darken,
            "ambZeroThresh": self.amb_zero_thresh,
            "breakLatch": self.break_latch,
            "filterCycler": self.filter_cycler,
            "cueOnDrop": self.cue_on_drop,
            "autoDropFlash": self.auto_drop_flash,
            "autoBreak": self.auto_breakdown,
            "autoDrop": self.auto_drop,
            "packDriveEnergy": self.pack_drive_energy,
            "packDrivePalettes": self.pack_drive_palettes,
            "applyBg": self.apply_bg,
            "keepPalette": dict(self.keep_palette),
            "paletteCyclePool": list(self.palette_cycle_pool),
            "masterBlackout": self.master_blackout,
            "masterWhiteout": self.master_whiteout,
            "zoneOutMode": dict(self.zone_out_mode),
            "activePalette": dict(self.active_palette),
            "paramBaseHue": dict(self.param_base_hue),
            "hueShift": dict(self.hue_shift),
            "activeScenes": dict(self.active_scenes),
            "activeHolds": dict(self.active_holds),
            "paletteCyclers": self._serialize_cyclers(self.palette_cyclers),
            "sceneCyclers": self._serialize_cyclers(self.scene_cyclers),
            "breakActive": self.break_active,
            "dropActive": self.drop_active,
            "hitSceneActive": dict(self.hit_scene_active),
            "queuedScene": dict(self.queued_scene) if self.queued_scene else None,
            "previewRawBase": self.preview_raw_base,
            "hasActiveModifiers": self.has_active_modifiers(),
            "modifierSummary": self.modifier_summary(),
            "overlays": overlays_by_id,
        }

    def broadcast(self) -> None:
        events = getattr(self._ledfx, "events", None)
        if events is not None:
            events.fire_event(LiveStateUpdateEvent(self.snapshot()))
