from __future__ import annotations

import asyncio
import logging
import math
from collections.abc import Callable, Coroutine, Mapping
from typing import TYPE_CHECKING

from typing_extensions import override

from ledfx.configuration.models import LiveSettingsConfig
from ledfx.events import Event, LiveStateUpdateEvent
from ledfx.live import (
    _PREF_FIELDS,
    GLOBAL_ZONE,
    RIG_ZONE,
    ComposerMixin,
    CyclersMixin,
    HoldsMixin,
    SetupsMixin,
    SyncMixin,
    TriggersMixin,
    _norm_zone,
)
from ledfx.palettes_engine import norm_hue_360

if TYPE_CHECKING:
    from ledfx.configuration.models import LayoutProfile
    from ledfx.core import LedFxCore

_LOGGER = logging.getLogger(__name__)

__all__ = [
    "GLOBAL_ZONE",
    "RIG_ZONE",
    "_PREF_FIELDS",
    "LivePerformanceManager",
    "_norm_zone",
]


class LivePerformanceManager(
    ComposerMixin, HoldsMixin, TriggersMixin, CyclersMixin, SyncMixin, SetupsMixin
):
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
        self.zone_sync: dict[str, dict[str, object]] = {}
        self._mirror_pairs: dict[str, list[tuple[str, str]]] = {}
        self.active_cue_id: str = ""
        self._rig_virtual_ids: list[str] = []
        self._rig_mode_active: bool = False
        self._rig_profile_cache_key: tuple[object, ...] | None = None
        self._rig_profile_cache: LayoutProfile | None = None
        self._suspended_mirrors: dict[str, dict[str, object]] = {}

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

    @override
    def _spawn_bg(self, coro: Coroutine[object, object, None]) -> None:
        task: asyncio.Task[None] = asyncio.create_task(coro)
        self._bg_tasks.add(task)
        task.add_done_callback(self._bg_tasks.discard)

    def stop(self) -> None:
        self._teardown_all_mirrors()
        if self._cycler_task is not None:
            self._cycler_task.cancel()
            self._cycler_task = None
        for task in list(self._bg_tasks):
            task.cancel()
        self._bg_tasks.clear()
        if self._graph_unsub is not None:
            try:
                self._graph_unsub()
            except Exception as exc:  # noqa: BLE001
                _LOGGER.debug("LiveState stop graph unsubscribe failed: %s", exc)
            self._graph_unsub = None

    @override
    def _live_settings(self) -> LiveSettingsConfig:
        cfg = getattr(self._ledfx.config, "live_settings", None)
        if isinstance(cfg, LiveSettingsConfig):
            return cfg
        return LiveSettingsConfig()

    @override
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
            except Exception as exc:  # noqa: BLE001
                _LOGGER.debug("LiveState audio listener unsubscribe failed: %s", exc)
            self._graph_unsub = None

    def sync_from_live_settings(self, *, broadcast: bool = True) -> None:
        """Pull preference fields updated via PUT /api/live_settings."""
        ls = self._live_settings()
        prev_pack_drive = self.pack_drive_energy
        prev_apply_bg = self.apply_bg
        self.hype = int(ls.hype)
        if self.hype != 50:
            self.energy_active = True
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

    # ---- Patch Entry Point (Split by Field Group) --------------------------

    @staticmethod
    def _finite_float(val: object, field: str) -> float:
        if isinstance(val, bool) or not isinstance(val, (int, float)):
            raise ValueError(f"{field} must be a finite number")  # noqa: TRY004
        fv = float(val)
        if not math.isfinite(fv):
            raise ValueError(f"{field} must be a finite number")
        return fv

    def _apply_energy_and_pref_patch_locked(
        self, patch: Mapping[str, object]
    ) -> tuple[bool, bool]:
        prefs_dirty = False
        needs_recompose = False

        if "hype" in patch:
            self.hype = max(
                0, min(100, round(self._finite_float(patch["hype"], "hype")))
            )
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
                prev_val = getattr(self, attr)
                new_val = bool(patch[key])
                setattr(self, attr, new_val)
                if triggers_recompose and key.startswith("scale"):
                    self.energy_active = True
                if (
                    attr == "auto_breakdown"
                    and prev_val
                    and not new_val
                    and self.auto_break_engaged
                    and self.break_active
                ):
                    self.auto_break_engaged = False
                    self._set_break_locked(False)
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
                fv = self._finite_float(patch[key], key)
                setattr(self, attr, max(lo, min(hi, round(fv))))
                self.energy_active = True
                prefs_dirty = True
                needs_recompose = True

        if "keepPalette" in patch and isinstance(patch["keepPalette"], Mapping):
            for zk, val in patch["keepPalette"].items():
                if isinstance(zk, str):
                    nz = _norm_zone(zk)
                    self.keep_palette[nz] = bool(val)
                    if nz != GLOBAL_ZONE:
                        for fid in self._sync_followers_of(nz, mode="scene_link"):
                            self.keep_palette[fid] = bool(val)
            prefs_dirty = True

        if "paletteCyclePool" in patch and isinstance(patch["paletteCyclePool"], list):
            self.palette_cycle_pool = [
                str(x) for x in patch["paletteCyclePool"] if isinstance(x, str)
            ]
            prefs_dirty = True

        return prefs_dirty, needs_recompose

    def _apply_output_mode_patch_locked(self, patch: Mapping[str, object]) -> bool:
        overlays_dirty = False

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

        return overlays_dirty

    def _apply_color_and_preview_patch_locked(
        self, patch: Mapping[str, object]
    ) -> bool:
        needs_recompose = False

        if "activePalette" in patch and isinstance(patch["activePalette"], Mapping):
            for zk, pname in patch["activePalette"].items():
                if not isinstance(zk, str):
                    continue
                norm_z = _norm_zone(zk)
                self._set_zone_palette_locked(norm_z, str(pname) if pname else "")
                self._propagate_scene_link_color_locked(norm_z)
            needs_recompose = True

        if "paramBaseHue" in patch and isinstance(patch["paramBaseHue"], Mapping):
            for zk, hue in patch["paramBaseHue"].items():
                if isinstance(zk, str):
                    hv = self._finite_float(hue, f"paramBaseHue.{zk}")
                    norm_z = _norm_zone(zk)
                    if norm_z == GLOBAL_ZONE:
                        self.param_base_hue.clear()
                    self.param_base_hue[norm_z] = norm_hue_360(hv)
                    self._propagate_scene_link_color_locked(norm_z)
            needs_recompose = True

        if "hueShift" in patch and isinstance(patch["hueShift"], Mapping):
            for zk, deg in patch["hueShift"].items():
                if isinstance(zk, str):
                    dv = self._finite_float(deg, f"hueShift.{zk}")
                    norm_z = _norm_zone(zk)
                    val = max(-180, min(180, round(dv)))
                    if norm_z == GLOBAL_ZONE:
                        self.hue_shift.clear()
                    if val == 0:
                        self.hue_shift.pop(norm_z, None)
                    else:
                        self.hue_shift[norm_z] = val
                    self._propagate_scene_link_color_locked(norm_z)
            needs_recompose = True

        if "previewRawBase" in patch:
            self.preview_raw_base = bool(patch["previewRawBase"])
            needs_recompose = True

        if "energyActive" in patch:
            self.energy_active = bool(patch["energyActive"])
            needs_recompose = True

        return needs_recompose

    async def patch_state(self, patch: Mapping[str, object]) -> dict[str, object]:
        async with self._lock:
            prefs_dirty, recompose_energy = self._apply_energy_and_pref_patch_locked(
                patch
            )
            overlays_dirty = self._apply_output_mode_patch_locked(patch)
            recompose_color = self._apply_color_and_preview_patch_locked(patch)
            needs_recompose = recompose_energy or recompose_color

            if overlays_dirty:
                self._sync_output_overlays()
            if needs_recompose:
                zone_hint = patch.get("zoneId")
                zh = (
                    str(zone_hint)
                    if isinstance(zone_hint, str) and zone_hint
                    else None
                )
                self.recompose(zone_id=zh)
                if zh is not None:
                    for fid in self._sync_followers_of(zh, mode="scene_link"):
                        self.recompose(zone_id=fid)
            if prefs_dirty:
                self._persist_prefs()
            self._sync_audio_listener()
            self.broadcast()
            return self.snapshot()

    # ---- Action Dispatch Table & Handlers ----------------------------------

    async def _action_activate_scene(
        self, _act: str, payload: Mapping[str, object], zone_id: str | None
    ) -> dict[str, object]:
        sid = str(payload.get("scene_id") or payload.get("sceneId") or "").strip()
        if not sid:
            raise ValueError("scene_id is required")
        kp_raw = payload.get("keep_palette", payload.get("keepPalette"))
        kp = bool(kp_raw) if kp_raw is not None else None
        return await self.activate_scene_atomic(sid, zone_id=zone_id, keep_palette=kp)

    async def _action_hold(
        self, act: str, payload: Mapping[str, object], zone_id: str | None
    ) -> dict[str, object]:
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

    async def _action_break_set(
        self, _act: str, payload: Mapping[str, object], zone_id: str | None
    ) -> dict[str, object]:
        return await self.set_break(bool(payload.get("active", False)), zone_id=zone_id)

    async def _action_drop_set(
        self, _act: str, payload: Mapping[str, object], zone_id: str | None
    ) -> dict[str, object]:
        return await self.set_drop(bool(payload.get("active", False)), zone_id=zone_id)

    async def _action_hit_scene_set(
        self, _act: str, payload: Mapping[str, object], zone_id: str | None
    ) -> dict[str, object]:
        return await self.set_hold(
            "hit-scene",
            bool(payload.get("active", False)),
            zone_id=zone_id,
            latched=bool(payload.get("latched", False)),
        )

    async def _action_queue_scene(
        self, _act: str, payload: Mapping[str, object], zone_id: str | None
    ) -> dict[str, object]:
        sid = str(payload.get("scene_id") or payload.get("sceneId") or "").strip()
        if not sid:
            raise ValueError("scene_id is required")
        async with self._lock:
            self.queued_scene = {"scene_id": sid, "zone_id": zone_id or ""}
            self._sync_audio_listener()
            self.broadcast()
            return self.snapshot()

    async def _action_clear_queue(
        self, _act: str, _payload: Mapping[str, object], _zone_id: str | None
    ) -> dict[str, object]:
        async with self._lock:
            self.queued_scene = None
            self._sync_audio_listener()
            self.broadcast()
            return self.snapshot()

    async def _action_fire_queue(
        self, _act: str, _payload: Mapping[str, object], _zone_id: str | None
    ) -> dict[str, object]:
        async with self._lock:
            if self.queued_scene is not None:
                q = self.queued_scene
                self.queued_scene = None
                self._sync_audio_listener()
                qz = (
                    None
                    if q.get("zone_id") in (None, "", GLOBAL_ZONE)
                    else q["zone_id"]
                )
                self._activate_scene_locked(q["scene_id"], zone_id=qz, persist=True)
                self.broadcast()
            return self.snapshot()

    async def _action_set_palette(
        self, _act: str, payload: Mapping[str, object], zone_id: str | None
    ) -> dict[str, object]:
        pname = str(
            payload.get("palette_name") or payload.get("paletteName") or ""
        ).strip()
        patch_dict: dict[str, object] = {
            "activePalette": {_norm_zone(zone_id): pname},
        }
        if zone_id:
            patch_dict["zoneId"] = zone_id
        bh = payload.get("base_hue", payload.get("baseHue"))
        if isinstance(bh, (int, float)):
            patch_dict["paramBaseHue"] = {_norm_zone(zone_id): norm_hue_360(bh)}
        return await self.patch_state(patch_dict)

    async def _action_shift_palette(
        self, _act: str, payload: Mapping[str, object], zone_id: str | None
    ) -> dict[str, object]:
        async with self._lock:
            z_key = _norm_zone(zone_id)
            steps = int(payload.get("steps", 1)) if isinstance(payload.get("steps"), (int, float)) else 1
            if z_key not in self.active_palette and GLOBAL_ZONE in self.active_palette:
                self.active_palette[z_key] = self.active_palette[GLOBAL_ZONE]
            if z_key in self.active_palette and self.active_palette[z_key]:
                cur = int(self.palette_rot_offset.get(z_key, 0))
                self.palette_rot_offset[z_key] = (cur + steps) % 4
                self._recompose_with_sync_locked(z_key)
                self.broadcast()
            return self.snapshot()

    async def _action_clear_palette(
        self, _act: str, _payload: Mapping[str, object], zone_id: str | None
    ) -> dict[str, object]:
        patch_dict: dict[str, object] = {"activePalette": {_norm_zone(zone_id): ""}}
        if zone_id:
            patch_dict["zoneId"] = zone_id
        return await self.patch_state(patch_dict)

    async def _action_set_out_mode(
        self, _act: str, payload: Mapping[str, object], zone_id: str | None
    ) -> dict[str, object]:
        mode = str(payload.get("mode") or "normal").lower()
        if zone_id is None or zone_id == GLOBAL_ZONE:
            return await self.patch_state(
                {
                    "masterBlackout": mode == "black",
                    "masterWhiteout": mode == "white",
                }
            )
        return await self.patch_state({"zoneOutMode": {zone_id: mode}})

    async def _action_set_preview_raw_base(
        self, _act: str, payload: Mapping[str, object], _zone_id: str | None
    ) -> dict[str, object]:
        return await self.patch_state(
            {"previewRawBase": bool(payload.get("enabled", False))}
        )

    async def _action_drop_flash(
        self, _act: str, payload: Mapping[str, object], zone_id: str | None
    ) -> dict[str, object]:
        async with self._lock:
            self._trigger_drop_flash_locked(
                zone_id=zone_id, guard=bool(payload.get("guard", False))
            )
            return self.snapshot()

    async def _action_recompose(
        self, _act: str, _payload: Mapping[str, object], zone_id: str | None
    ) -> dict[str, object]:
        async with self._lock:
            self.recompose(zone_id=zone_id)
            return self.snapshot()

    async def _action_cycler_set(
        self, _act: str, payload: Mapping[str, object], zone_id: str | None
    ) -> dict[str, object]:
        return await self.set_cycler(payload, zone_id=zone_id)

    async def handle_action(
        self, action: str, payload: Mapping[str, object]
    ) -> dict[str, object]:
        act = str(action or "").strip().lower()
        zone_raw = payload.get("zone_id") or payload.get("zoneId")
        zone_id = (
            str(zone_raw).strip()
            if isinstance(zone_raw, str) and zone_raw.strip()
            else None
        )
        handlers: dict[
            str,
            Callable[
                [str, Mapping[str, object], str | None],
                Coroutine[object, object, dict[str, object]],
            ],
        ] = {
            "activate_scene": self._action_activate_scene,
            "hold_start": self._action_hold,
            "hold_end": self._action_hold,
            "hold_toggle": self._action_hold,
            "break_set": self._action_break_set,
            "drop_set": self._action_drop_set,
            "hit_scene_set": self._action_hit_scene_set,
            "queue_scene": self._action_queue_scene,
            "clear_queue": self._action_clear_queue,
            "fire_queue": self._action_fire_queue,
            "set_palette": self._action_set_palette,
            "shift_palette": self._action_shift_palette,
            "clear_palette": self._action_clear_palette,
            "set_out_mode": self._action_set_out_mode,
            "set_preview_raw_base": self._action_set_preview_raw_base,
            "drop_flash": self._action_drop_flash,
            "recompose": self._action_recompose,
            "cycler_set": self._action_cycler_set,
            "set_zone_sync": self._action_set_zone_sync,
            "activate_cue": self._action_activate_cue,
            "activate_setup": self._action_activate_setup,
        }
        handler = handlers.get(act)
        if handler is None:
            raise ValueError(f"Unknown live_state action: {action!r}")
        if zone_id == GLOBAL_ZONE:
            zone_id = None
        return await handler(act, payload, zone_id)

    # ---- Snapshot & Broadcast ----------------------------------------------

    @override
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
            "zoneSync": self._serialize_zone_sync(),
            "activeSetupId": str(
                getattr(self._ledfx.config, "active_setup_id", "") or ""
            ),
            "activeCueId": self.active_cue_id,
            "wholeRig": self._serialize_whole_rig(),
            "hasActiveModifiers": self.has_active_modifiers(),
            "modifierSummary": self.modifier_summary(),
            "overlays": overlays_by_id,
        }

    @override
    def broadcast(self) -> None:
        events = getattr(self._ledfx, "events", None)
        if events is not None:
            events.fire_event(LiveStateUpdateEvent(self.snapshot()))
