"""Server-side Palette & Scene Cyclers (BPM, smooth OKLCH hue drift, audio peaks)."""

from __future__ import annotations

import asyncio
import logging
import math
import random
import time
from collections.abc import Mapping

from ledfx.live._base import GLOBAL_ZONE, RIG_ZONE, _MixinBase, _norm_zone
from ledfx.palettes_engine import norm_hue_360
from ledfx.utils import generate_id

_LOGGER = logging.getLogger(__name__)


class CyclersMixin(_MixinBase):
    """Server-side palette and scene cycler state, stepping, and background loop."""

    def _has_audio_palette_cycler(self) -> bool:
        for st in list(self.palette_cyclers.values()):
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

    def _palette_groups(
        self, kind_filter: str | None = None
    ) -> list[dict[str, object]]:
        palettes = getattr(self._ledfx.config, "palettes", None) or []
        groups: list[dict[str, object]] = []
        by_key: dict[str, dict[str, object]] = {}
        for p in palettes:
            p_kind = (
                getattr(p, "kind", None)
                or (p.get("kind") if isinstance(p, Mapping) else "color")
                or "color"
            )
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
                "nextAtMs": round(float(st.get("next_at", 0.0) or 0.0) * 1000.0),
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
        if z_key == RIG_ZONE:
            return self._get_rig_synthetic_profile() is not None
        prof = self._get_layout_profile(z_key)
        return prof is not None and bool(getattr(prof, "enabled", True))

    def _recompose_with_sync_locked(self, z_key: str) -> None:
        scope = None if z_key == GLOBAL_ZONE else z_key
        self.recompose(zone_id=scope)
        if scope is not None:
            for fid in self._propagate_scene_link_color_locked(scope):
                self.recompose(zone_id=fid)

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
        delta = math.floor(accum)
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
        self._recompose_with_sync_locked(z_key)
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
            base_step = (
                45
                if mode == "bpm_jump45"
                else (137 if mode == "bpm_jump137" else 90)
            )
            step = random.randint(35, 179) if rand else base_step
            cur_hue = self.param_base_hue.get(
                z_key,
                self.param_base_hue.get(GLOBAL_ZONE, self._palette_default_hue(base)),
            )
            next_hue = norm_hue_360(cur_hue + step)
            if z_key == GLOBAL_ZONE:
                self.param_base_hue.clear()
                self.param_base_hue[GLOBAL_ZONE] = next_hue
            else:
                self.param_base_hue[z_key] = next_hue
            self._recompose_with_sync_locked(z_key)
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
            if (
                z_key not in self.param_base_hue
                and GLOBAL_ZONE not in self.param_base_hue
            ):
                self.param_base_hue[z_key] = self._palette_default_hue(picked)
            self._recompose_with_sync_locked(z_key)
            return True

        if mode.endswith("_rot"):
            if cur_pal is None:
                c_groups = self._palette_groups("color")
                if (
                    c_groups
                    and isinstance(c_groups[0]["items"], list)
                    and c_groups[0]["items"]
                ):
                    self._set_zone_palette_locked(
                        z_key, self._palette_name(c_groups[0]["items"][0])
                    )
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
            self._recompose_with_sync_locked(z_key)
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
                (
                    i
                    for i, it in enumerate(target_items)
                    if self._palette_name(it) == cur_nm
                ),
                0,
            )
            nxt_idx = self._pick_next_idx(len(target_items), cur_idx, rand)
            self._set_zone_palette_locked(
                z_key, self._palette_name(target_items[nxt_idx])
            )
            self._recompose_with_sync_locked(z_key)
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
        self._recompose_with_sync_locked(z_key)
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
                    # Ensure the scene natively or portably targets at least one virtual in this zone
                    if zone_vids:
                        t_vids = self._resolve_scene_target_vids(
                            sid, z_key, allow_inferred=False
                        )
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
                {"chill", "ambient", "calm", "breakdown", "break", "slow", "dark"}
                if self.hype < 33
                else (
                    {"peak", "drop", "hype", "fast", "intense", "strobe", "dynamic", "hit"}
                    if self.hype > 66
                    else {"groove", "mid", "normal", "house", "trippy"}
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
        # Never overwrite an active frame_mirror follower from a background cycler
        sync_cfg = self.zone_sync.get(z_key)
        if sync_cfg is not None and sync_cfg.get("mode") == "frame_mirror":
            return False
        ids = self._scene_cycle_candidates(z_key, st)
        if not ids:
            return False
        idx = self._pick_next_idx(
            len(ids), int(st.get("idx", 0) or 0), bool(st.get("rand", False))
        )
        st["idx"] = idx
        scope = None if z_key == GLOBAL_ZONE else z_key
        return self._activate_scene_locked(
            ids[idx],
            zone_id=scope,
            persist=True,
            _allow_auto_unlink=False,
        )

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
                                dt_s = (
                                    min(0.5, now_mono - last_s) if last_s > 0 else 0.12
                                )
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
