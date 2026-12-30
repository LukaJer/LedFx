"""Shared constants, helpers, and TYPE_CHECKING host stub for ledfx.live mixins."""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Coroutine, Mapping
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from ledfx.configuration.models import (
        LayoutProfile,
        LiveSettingsConfig,
        RigSetup,
    )
    from ledfx.core import LedFxCore
    from ledfx.events import Event

GLOBAL_ZONE = "__all__"
RIG_ZONE = "__rig__"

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


if TYPE_CHECKING:

    class _LiveStateHost:
        """Type-checking host interface shared by LivePerformanceManager mixins."""

        _ledfx: LedFxCore
        _lock: asyncio.Lock
        _schema_cache: dict[str, dict[str, dict[str, object]]]

        energy_active: bool
        hype: int
        scale_speed: bool
        scale_sens: bool
        scale_decay: bool
        scale_bri: bool
        scale_elements: bool
        scale_beat_skip: bool
        scale_ambience: bool
        amb_baseline: int
        amb_chill_lift: int
        amb_peak_darken: int
        amb_zero_thresh: int
        break_latch: bool
        filter_cycler: bool
        cue_on_drop: bool
        auto_drop_flash: bool
        auto_breakdown: bool
        auto_drop: bool
        pack_drive_energy: bool
        pack_drive_palettes: bool
        apply_bg: bool
        keep_palette: dict[str, bool]
        palette_cycle_pool: list[str]

        master_blackout: bool
        master_whiteout: bool
        zone_out_mode: dict[str, str]
        active_palette: dict[str, str]
        palette_rot_offset: dict[str, int]
        param_base_hue: dict[str, int]
        hue_shift: dict[str, int]
        active_scenes: dict[str, str]
        active_holds: dict[str, dict[str, object]]
        palette_cyclers: dict[str, dict[str, object]]
        scene_cyclers: dict[str, dict[str, object]]
        break_active: bool
        break_zone: str
        break_uses_scene: bool
        auto_break_engaged: bool
        drop_active: bool
        drop_zone: str
        drop_uses_scene: bool
        hit_scene_active: dict[str, bool]
        queued_scene: dict[str, str] | None
        preview_raw_base: bool
        zone_sync: dict[str, dict[str, object]]
        _mirror_pairs: dict[str, list[tuple[str, str]]]
        active_cue_id: str
        _rig_virtual_ids: list[str]
        _rig_mode_active: bool
        _rig_profile_cache_key: tuple[object, ...] | None
        _rig_profile_cache: LayoutProfile | None
        _suspended_mirrors: dict[str, dict[str, object]]

        _momentary_restores: dict[str, dict[str, object]]
        _graph_unsub: Callable[[], None] | None
        _cycler_task: asyncio.Task[None] | None
        _bg_tasks: set[asyncio.Task[None]]
        _last_smooth_broadcast_mono: float
        _pal_bass_avg: float
        _last_breakdown_active: bool
        _last_drop_active: bool
        _last_breakdown_at: float
        _last_drop_at: float

        # Facade methods
        def _spawn_bg(self, coro: Coroutine[object, object, None]) -> None: ...
        def _live_settings(self) -> LiveSettingsConfig: ...
        def _sync_audio_listener(self) -> None: ...
        def snapshot(self) -> dict[str, object]: ...
        def broadcast(self) -> None: ...

        # ComposerMixin methods
        def _virtual_zones(self, virtual_id: str) -> list[str]: ...
        def _resolve_scope_virtual_ids(
            self, zone_id: str | None = None, *, include_inactive: bool = False
        ) -> list[str]: ...
        def _find_palette(self, name: str) -> dict[str, object] | None: ...
        def recompose(
            self,
            *,
            zone_id: str | None = None,
            virtual_ids: list[str] | None = None,
        ) -> int: ...

        # TriggersMixin methods
        def _resolve_scene_target_vids(
            self, scene_id: str, zone_id: str | None
        ) -> set[str]: ...
        def _activate_scene_locked(
            self,
            scene_id: str,
            *,
            zone_id: str | None = None,
            keep_palette: bool | None = None,
            persist: bool = True,
            _from_sync: bool = False,
            _allow_auto_unlink: bool = True,
        ) -> bool: ...
        async def _set_hit_scene_locked(
            self, active: bool, *, zone_id: str | None = None
        ) -> bool: ...
        def _trigger_drop_flash_locked(
            self, *, zone_id: str | None = None, guard: bool = False
        ) -> None: ...
        def _on_graph_update(self, event: Event) -> None: ...

        # CyclersMixin methods
        def _has_audio_palette_cycler(self) -> bool: ...
        def _has_any_active_cycler(self) -> bool: ...
        def _get_effective_bpm(self, default: float = 120.0) -> float: ...
        def _set_zone_palette_locked(self, z_key: str, palette_name: str) -> None: ...
        async def _step_audio_palette_cyclers(self, zone_keys: list[str]) -> None: ...
        def _serialize_cyclers(
            self, cyclers: dict[str, dict[str, object]]
        ) -> dict[str, dict[str, object]]: ...
        def _sync_cycler_task(self) -> None: ...

        # HoldsMixin methods
        def _sync_output_overlays(self) -> None: ...
        async def set_hold(
            self,
            pad_id: str,
            active: bool,
            *,
            zone_id: str | None = None,
            latched: bool = False,
            params: Mapping[str, object] | None = None,
            toggle: bool = False,
        ) -> dict[str, object]: ...

        # SyncMixin methods
        def _serialize_zone_sync(self) -> dict[str, dict[str, object]]: ...
        def _sync_followers_of(
            self, leader_id: str, *, mode: str | None = None
        ) -> list[str]: ...
        def _is_scene_linked_to(self, zone_id: str, leader_id: str) -> bool: ...
        def _get_sync_follower_modifiers(
            self, zones: list[str]
        ) -> dict[str, object] | None: ...
        def _teardown_all_mirrors(self) -> None: ...
        def _propagate_scene_link_color_locked(self, leader_id: str) -> list[str]: ...
        def _propagate_scene_link_activation_locked(
            self,
            leader_id: str,
            scene_id: str,
            *,
            keep_palette: bool | None,
            persist: bool,
        ) -> None: ...
        def _auto_unlink_on_manual_action_locked(
            self, zone_id: str | None
        ) -> bool: ...
        async def set_zone_sync(
            self,
            layout_id: str,
            *,
            mode: str = "independent",
            leader: str = "",
            transform: str = "copy",
            invert_flip: bool = False,
            invert_mirror_sides: bool = False,
            phase_offset: float = 0.0,
        ) -> dict[str, object]: ...
        def _set_zone_sync_locked(
            self,
            layout_id: str,
            *,
            mode: str = "independent",
            leader: str = "",
            transform: str = "copy",
            invert_flip: bool = False,
            invert_mirror_sides: bool = False,
            phase_offset: float = 0.0,
        ) -> None: ...
        def _detach_frame_mirror_locked(
            self, follower_id: str, *, flush_black: bool = True
        ) -> None: ...
        def _attach_frame_mirror_locked(
            self, leader_id: str, follower_id: str, transform: str
        ) -> list[tuple[str, str]]: ...
        def _pair_layout_virtuals(
            self, leader_id: str, follower_id: str
        ) -> list[tuple[str, str]]: ...
        def _find_layout_id(self, layout_id: str) -> str | None: ...
        async def _action_set_zone_sync(
            self,
            _act: str,
            payload: Mapping[str, object],
            zone_id: str | None,
        ) -> dict[str, object]: ...

        # SetupsMixin methods
        def _active_setup_tube_zone_ids(self) -> set[str]: ...
        def _get_rig_synthetic_profile(self) -> LayoutProfile | None: ...
        def _serialize_whole_rig(self) -> dict[str, object]: ...
        def _arbitrate_for_rig_locked(
            self, keep_vids: set[str] | None = None
        ) -> None: ...
        def _arbitrate_for_member_zone_locked(self, zone_id: str) -> None: ...
        def _cleanup_rig_virtuals_for_setup(self, setup_id: str) -> list[str]: ...
        def validate_rig_setup(self, setup: RigSetup) -> list[str]: ...
        async def activate_setup(self, setup_id: str) -> dict[str, object]: ...
        async def deactivate_setup(self) -> dict[str, object]: ...
        async def activate_cue_atomic(self, cue_id: str) -> dict[str, object]: ...
        async def _action_activate_cue(
            self,
            _act: str,
            payload: Mapping[str, object],
            zone_id: str | None,
        ) -> dict[str, object]: ...
        async def _action_activate_setup(
            self,
            _act: str,
            payload: Mapping[str, object],
            zone_id: str | None,
        ) -> dict[str, object]: ...

    _MixinBase = _LiveStateHost
else:
    _MixinBase = object
