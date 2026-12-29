import asyncio
import base64
import hashlib
import json
import logging
import math
import time
import timeit
from collections import OrderedDict
from json import JSONDecodeError
from types import SimpleNamespace
from typing import TYPE_CHECKING

import numpy as np
from aiohttp import web

from ledfx.api import RestEndpoint
from ledfx.effects import Effect
from ledfx.effects.audio import AudioReactiveEffect
from ledfx.effects.temporal import DEFAULT_RATE as TEMPORAL_DEFAULT_RATE
from ledfx.effects.temporal import TemporalEffect
from ledfx.roles import resolve_scene_for_layout
from ledfx.utils import generate_id

if TYPE_CHECKING:
    from ledfx.core import LedFxCore

_LOGGER = logging.getLogger(__name__)

_CACHE_MAX_ENTRIES = 64
_CACHE_TTL_SECONDS = 300.0
_PREVIEW_CACHE: OrderedDict[str, tuple[float, dict[str, object]]] = OrderedDict()


class _SyntheticMelbanks:
    """Minimal Melbanks stand-in for offscreen effect previews."""

    def __init__(self, n_bins: int = 24) -> None:
        self.melbanks_config = SimpleNamespace(
            max_frequencies=(250, 1000, 3500, 15000),
            min_frequency=20,
            samples=n_bins,
        )
        self.melbank_frequencies = [
            np.geomspace(20.0, 250.0, n_bins),
            np.geomspace(20.0, 1000.0, n_bins),
            np.geomspace(20.0, 3500.0, n_bins),
            np.geomspace(20.0, 15000.0, n_bins),
        ]
        zeros = np.zeros(n_bins, dtype=np.float64)
        self.melbanks = [zeros.copy() for _ in range(4)]
        self.melbanks_filtered = [zeros.copy() for _ in range(4)]
        self.melbank_processors = [
            SimpleNamespace(
                melbank=self.melbanks[i],
                melbank_filtered=self.melbanks_filtered[i],
                melbank_frequencies=self.melbank_frequencies[i],
            )
            for i in range(4)
        ]


class _SyntheticAudioData:
    """Synthetic beat + 4-band audio driver for offscreen scene previews."""

    def __init__(self, bpm: float = 128.0, n_bins: int = 24) -> None:
        self._bpm = max(60.0, min(200.0, float(bpm)))
        self._n_bins = n_bins
        self._t = 0.0
        self._beat_idx = -1
        self._beat_now = False
        self._onset_now = False
        self._low = 0.0
        self._low_mid = 0.0
        self._high_mid = 0.0
        self._high = 0.0
        self._beat_phase = 0.0
        self._bar_phase = 0.0
        self._config = _PreviewConfig(min_volume=0.0, sample_rate=60)
        self.melbanks = _SyntheticMelbanks(n_bins=n_bins)

    def step(self, t: float) -> None:
        self._t = t
        beat_period = 60.0 / self._bpm
        beat_pos = t / beat_period
        beat_idx = math.floor(beat_pos)
        phase = beat_pos - beat_idx
        self._beat_phase = phase
        self._bar_phase = (beat_pos % 4.0) / 4.0

        self._beat_now = beat_idx != self._beat_idx
        self._beat_idx = beat_idx

        # Kick envelope: crisp punch on every beat
        kick = math.exp(-phase * 7.0)
        # Off-beat snare / bassline groove on 0.5 beat
        off_phase = (phase + 0.5) % 1.0
        snare = math.exp(-off_phase * 8.5) * (0.85 if (beat_idx % 2 == 1) else 0.45)
        # Eighth-note hats + melodic swell
        hat_phase = (phase * 2.0) % 1.0
        hat = math.exp(-hat_phase * 10.0) * 0.75
        swell = 0.35 + 0.35 * (0.5 + 0.5 * math.sin(2.0 * math.pi * self._bar_phase))

        self._onset_now = self._beat_now or (off_phase < 0.14)
        self._low = min(1.0, 0.12 + 0.88 * kick)
        self._low_mid = min(1.0, 0.15 + 0.55 * snare + 0.30 * kick)
        self._high_mid = min(1.0, 0.18 + 0.52 * swell + 0.30 * snare)
        self._high = min(1.0, 0.12 + 0.72 * hat + 0.16 * swell)

        # Build synthetic 24-bin spectrum for melbank-driven effects
        xs = np.linspace(0.0, 1.0, self._n_bins, dtype=np.float64)
        spec = (
            self._low * np.exp(-((xs - 0.10) / 0.14) ** 2)
            + self._low_mid * np.exp(-((xs - 0.34) / 0.18) ** 2)
            + self._high_mid * np.exp(-((xs - 0.62) / 0.20) ** 2)
            + self._high * np.exp(-((xs - 0.88) / 0.16) ** 2)
        )
        spec = np.clip(spec, 0.0, 1.0)
        for idx in range(4):
            self.melbanks.melbanks[idx] = spec
            self.melbanks.melbanks_filtered[idx] = spec
            self.melbanks.melbank_processors[idx].melbank = spec
            self.melbanks.melbank_processors[idx].melbank_filtered = spec

    def melbank(self, filtered: bool = False) -> np.ndarray:
        return (
            self.melbanks.melbanks_filtered[3]
            if filtered
            else self.melbanks.melbanks[3]
        )

    def beat_power(self, filtered: bool = False) -> np.float64:
        return np.float64(self._low)

    def bass_power(self, filtered: bool = False) -> np.float64:
        return np.float64(self._low * 0.92)

    def lows_power(self, filtered: bool = False) -> np.float64:
        return np.float64(self._low)

    def low_mids_power(self, filtered: bool = False) -> np.float64:
        return np.float64(self._low_mid)

    def high_mids_power(self, filtered: bool = False) -> np.float64:
        return np.float64(self._high_mid)

    def mids_power(self, filtered: bool = False) -> np.float64:
        return np.float64((self._low_mid + self._high_mid) * 0.5)

    def high_power(self, filtered: bool = False) -> np.float64:
        return np.float64(self._high)

    def volume_beat_now(self) -> bool:
        return self._beat_now

    def bpm_beat_now(self) -> bool:
        return self._beat_now

    def onset(self) -> bool:
        return bool(self._onset_now)

    def volume(self, filtered: bool = False) -> float:
        return 0.72

    def bass_present(self) -> bool:
        return True

    def bass_share(self) -> float:
        return 0.55

    def bass_punch(self) -> float:
        return 0.68

    def gate_flash_scale(self) -> float:
        return 1.0

    def gate_sputter_scale(self) -> float:
        return 1.0

    def gate_spark_scale(self) -> float:
        return 1.0

    def breakdown_glow(self) -> float:
        return 0.0

    def energy_state(self) -> str:
        return "normal"

    def drop_now(self) -> bool:
        return False

    def bass_ratio(self) -> float:
        return 1.0

    def detected_bpm(self) -> float:
        return self._bpm

    @property
    def beat_counter(self) -> int:
        return max(0, self._beat_idx) % 4

    def beat_oscillator(self) -> float:
        return self._beat_phase

    def block_time(self) -> float:
        return self._t

    def sections(self) -> object | None:
        return None

    def bar_oscillator(self) -> float:
        return self._bar_phase

    def pitch(self) -> float:
        return 220.0 + 110.0 * math.sin(2.0 * math.pi * self._bar_phase)


class _PreviewConfig(dict[str, object]):
    """Dict with attribute access matching TypedConfig / VirtualConfig."""

    def __getattr__(self, name: str) -> object:
        try:
            return self[name]
        except KeyError as exc:
            raise AttributeError(name) from exc


class _PreviewVirtual:
    """Lightweight offscreen Virtual stand-in (never touches real devices)."""

    def __init__(
        self,
        vid: str,
        pixel_count: int,
        config: dict[str, object],
        is_device: str | None = None,
        effective_pixel_count: int | None = None,
    ) -> None:
        self.id = vid
        self.pixel_count = max(1, int(pixel_count))
        self.effective_pixel_count = max(
            1,
            int(
                effective_pixel_count
                if effective_pixel_count is not None
                else self.pixel_count
            ),
        )
        self.config = _PreviewConfig(config)
        self.frequency_range = SimpleNamespace(
            min=int(config.get("frequency_min", 20) or 20),
            max=int(config.get("frequency_max", 15000) or 15000),
        )
        self.is_device = is_device
        self._active = True


def _shift_effect_clocks(effect: Effect, dt: float, now_mono: float) -> None:
    """Shift per-instance monotonic & frame timestamps back by dt."""
    for attr, val in list(vars(effect).items()):
        if not isinstance(val, float):
            continue
        if (
            attr == "_last_time" or attr.endswith(("_time", "_at", "_until"))
        ) and abs(now_mono - val) < 3600.0:
            setattr(effect, attr, val - dt)
    now_timer = timeit.default_timer()
    if hasattr(effect, "_last_frame_time"):
        effect._last_frame_time = now_timer - dt
    effect.passed = dt


def _raw_pixels_from_segments(segs: object, mapping: str) -> int:
    """Compute raw physical pixel count from a virtual's segment list."""
    if not isinstance(segs, (list, tuple)) or not segs:
        return 0
    lengths: list[int] = []
    for seg in segs:
        if isinstance(seg, (list, tuple)) and len(seg) >= 3:
            lengths.append(max(1, int(seg[2]) - int(seg[1]) + 1))
        elif hasattr(seg, "start") and hasattr(seg, "end"):
            lengths.append(max(1, int(seg.end) - int(seg.start) + 1))
    if not lengths:
        return 0
    return max(lengths) if mapping == "copy" else sum(lengths)


def _resolve_virtual_spec(
    ledfx: "LedFxCore",
    vid: str,
    virtual_config_override: dict[str, object] | None,
) -> tuple[int, int, dict[str, object], str | None]:
    """Resolve (raw_pixel_count, effective_pixel_count, config, is_device) without mutating live state."""
    base_cfg: dict[str, object] = {
        "rows": 1,
        "grouping": 1,
        "mapping": "span",
        "rotate": 0,
        "center_offset": 0,
        "frequency_min": 20,
        "frequency_max": 15000,
        "max_brightness": 1.0,
    }
    raw_px = 36
    segs_for_mapping: object = None
    is_device: str | None = None

    live_virt = ledfx.virtuals.get(vid)
    if live_virt is not None:
        raw_px = max(1, int(getattr(live_virt, "pixel_count", 36) or 36))
        segs_for_mapping = getattr(live_virt, "segments", None)
        is_device = getattr(live_virt, "is_device", None)
        live_cfg = getattr(live_virt, "config", None)
        if isinstance(live_cfg, dict):
            base_cfg.update(live_cfg)
        elif hasattr(live_cfg, "model_dump"):
            base_cfg.update(live_cfg.model_dump())
    else:
        for cfg_v in ledfx.config.virtuals:
            if cfg_v.id == vid:
                is_device = cfg_v.is_device
                base_cfg.update(cfg_v.config.model_dump())
                segs_for_mapping = cfg_v.segments
                break

    if isinstance(virtual_config_override, dict):
        for k in ("rows", "grouping", "mapping", "rotate", "center_offset"):
            if k in virtual_config_override:
                base_cfg[k] = virtual_config_override[k]

    mapping = str(base_cfg.get("mapping", "span") or "span")
    if segs_for_mapping:
        seg_px = _raw_pixels_from_segments(segs_for_mapping, mapping)
        if seg_px > 0:
            raw_px = seg_px

    grouping = max(1, int(base_cfg.get("grouping", 1) or 1))
    effective_px = max(1, math.ceil(raw_px / grouping))

    return raw_px, effective_px, base_cfg, is_device


def _activate_preview_effect(effect: Effect, preview_virt: _PreviewVirtual) -> None:
    """Activate an effect on a preview virtual without subscribing to live audio or spawning TemporalEffect threads."""
    with effect.lock:
        effect._virtual = preview_virt
        effect._last_frame_time = timeit.default_timer()
        effect.pixels = np.zeros((preview_virt.effective_pixel_count, 3))
        valid_classes = list(type(effect).__bases__)
        valid_classes.append(type(effect))
        for base in valid_classes:
            if base is TemporalEffect:
                effect._thread_active = False
                effect._thread = None
                continue
            on_act = getattr(base, "on_activate", None)
            if callable(on_act) and on_act is not TemporalEffect.on_activate:
                on_act(effect, preview_virt.effective_pixel_count)
        effect._active = True


def _snapshot_scene_specs(
    ledfx: "LedFxCore",
    scene_id: str,
    config_overrides: dict[str, dict[str, object]],
    layout_id: str | None = None,
) -> list[tuple[str, str, dict[str, object], int, int, dict[str, object], str | None]] | None:
    """Snapshot scene virtuals and their resolved geometry on the event loop."""
    scene = ledfx.config.scenes.get(scene_id)
    if scene is None:
        return None
    profiles = getattr(ledfx.config, "layout_profiles", None)
    if layout_id == "__rig__":
        live_state = getattr(ledfx, "live_state", None)
        rig_prof_fn = getattr(live_state, "_get_rig_synthetic_profile", None)
        rig_prof = rig_prof_fn() if callable(rig_prof_fn) else None
        if rig_prof is not None:
            profiles = {**(profiles or {}), "__rig__": rig_prof}
    targets = resolve_scene_for_layout(
        scene,
        layout_id=layout_id,
        layout_profiles=profiles,
        virtuals=getattr(ledfx, "virtuals", None),
        config_virtuals=getattr(ledfx.config, "virtuals", None),
        devices=getattr(ledfx, "devices", None),
        active_layout_id=getattr(ledfx.config, "active_layout_id", ""),
    )
    specs: list[
        tuple[str, str, dict[str, object], int, int, dict[str, object], str | None]
    ] = []
    for target in targets:
        vid = target.target_vid
        entry = target.entry
        if entry.action in ("stop", "ignore", "forceblack") or not entry.type:
            continue
        if entry.preset:
            resolve_preset_fn = getattr(ledfx.scenes, "_resolve_preset", None)
            if callable(resolve_preset_fn):
                try:
                    eff_cfg = dict(resolve_preset_fn(entry.type, entry.preset) or {})
                except Exception as err:  # noqa: BLE001
                    _LOGGER.debug(
                        "Scene preview failed resolving preset %s for %s: %s",
                        entry.preset,
                        entry.type,
                        err,
                    )
                    eff_cfg = dict(entry.config or {})
            else:
                eff_cfg = dict(entry.config or {})
        else:
            eff_cfg = dict(entry.config or {})
        override_patch = config_overrides.get(vid) or config_overrides.get(
            target.source_key
        )
        if isinstance(override_patch, dict):
            eff_cfg.update(override_patch)
        v_override_dict = target.merged_virtual_config()
        try:
            raw_px, effective_px, v_cfg, is_device = _resolve_virtual_spec(
                ledfx, vid, v_override_dict
            )
        except Exception as err:  # noqa: BLE001
            _LOGGER.debug(
                "Scene preview failed resolving virtual %s in scene %s: %s",
                vid,
                scene_id,
                err,
            )
            continue
        specs.append(
            (vid, entry.type, eff_cfg, raw_px, effective_px, v_cfg, is_device)
        )
    return specs


def _render_scene_preview_sync(
    ledfx: "LedFxCore",
    scene_id: str,
    frames: int,
    fps: float,
    bpm: float,
    config_overrides: dict[str, dict[str, object]],
    specs: list[
        tuple[str, str, dict[str, object], int, int, dict[str, object], str | None]
    ]
    | None = None,
) -> dict[str, object]:
    """Render an animated multi-frame preview for every active virtual in a scene."""
    if specs is None:
        specs = _snapshot_scene_specs(ledfx, scene_id, config_overrides)
    if specs is None:
        return {"status": "failed", "reason": f"Scene {scene_id} does not exist"}

    dt = 1.0 / fps
    warmup_frames = 4
    total_steps = warmup_frames + frames
    synth_audio = _SyntheticAudioData(bpm=bpm)

    virtual_outputs: dict[str, dict[str, object]] = {}

    for vid, eff_type, eff_cfg, raw_px, effective_px, v_cfg, is_device in specs:
        preview_virt = _PreviewVirtual(
            vid=vid,
            pixel_count=raw_px,
            effective_pixel_count=effective_px,
            config=v_cfg,
            is_device=is_device,
        )

        effect: Effect | None = None
        try:
            eff_cls = ledfx.effects.get_class(eff_type)
            effect = eff_cls(ledfx=ledfx, config=eff_cfg)
            _activate_preview_effect(effect, preview_virt)
            is_audio = isinstance(effect, AudioReactiveEffect)
            is_temporal = isinstance(effect, TemporalEffect)
            if is_audio:
                effect.audio = synth_audio

            temporal_accum = 0.0
            temporal_next = 0.0
            buf = np.zeros((frames, effective_px, 3), dtype=np.uint8)
            for step_idx in range(total_steps):
                t = step_idx * dt
                synth_audio.step(t)
                _shift_effect_clocks(effect, dt, time.monotonic())
                if is_audio:
                    cache_lock = getattr(effect, "_melbank_cache_lock", None)
                    cache_dict = getattr(effect, "_melbank_cache", None)
                    if cache_dict is not None:
                        if cache_lock is not None:
                            with cache_lock:
                                cache_dict.clear()
                        else:
                            cache_dict.clear()
                    effect.audio_data_updated(synth_audio)
                if is_temporal:
                    speed = max(0.1, float(getattr(effect.config, "speed", 1.0) or 1.0))
                    temporal_accum += dt
                    if step_idx == 0 or temporal_accum >= temporal_next:
                        steps_run = 0
                        while (step_idx == 0 and steps_run == 0) or (
                            temporal_accum >= temporal_next and steps_run < 8
                        ):
                            sleep_mult = effect.effect_loop()
                            if sleep_mult is None:
                                sleep_mult = 1.0
                            step_dur = max(0.001, (float(sleep_mult) * TEMPORAL_DEFAULT_RATE) / speed)
                            if step_idx == 0 and steps_run == 0:
                                temporal_accum = 0.0
                                temporal_next = step_dur
                                steps_run += 1
                                break
                            temporal_accum = max(0.0, temporal_accum - temporal_next)
                            temporal_next = step_dur
                            steps_run += 1
                effect._render()
                if step_idx >= warmup_frames:
                    px = effect.get_pixels()
                    if px is not None and len(px) > 0:
                        if len(px) != effective_px:
                            # Guard against unexpected size differences
                            out_px = np.zeros((effective_px, 3), dtype=np.float64)
                            n_copy = min(effective_px, len(px))
                            out_px[:n_copy] = px[:n_copy, :3]
                        else:
                            out_px = px[:, :3]
                        buf[step_idx - warmup_frames] = np.clip(
                            np.nan_to_num(out_px, nan=0.0, posinf=255.0, neginf=0.0),
                            0.0,
                            255.0,
                        ).astype(np.uint8)

            virtual_outputs[vid] = {
                "pixel_count": effective_px,
                "frames_b64": base64.b64encode(buf.tobytes()).decode("ascii"),
            }
        except Exception as err:  # noqa: BLE001
            _LOGGER.debug(
                "Scene preview skipped virtual %s (%s) in scene %s: %s",
                vid,
                eff_type,
                scene_id,
                err,
            )
        finally:
            if effect is not None:
                try:
                    if isinstance(effect, AudioReactiveEffect):
                        effect.audio = None
                    effect.deactivate()
                except Exception as exc:  # noqa: BLE001
                    _LOGGER.debug("Scene preview cleanup failed: %s", exc)

    return {
        "status": "success",
        "scene_id": scene_id,
        "frames": frames,
        "fps": fps,
        "bpm": bpm,
        "virtuals": virtual_outputs,
    }


def _make_cache_key(
    scene_id: str,
    scene_dump: object,
    frames: int,
    fps: float,
    bpm: float,
    config_overrides: dict[str, dict[str, object]],
    geometry_sig: object = None,
    layout_id: str | None = None,
) -> str:
    payload = json.dumps(
        {
            "s": scene_id,
            "v": scene_dump,
            "f": frames,
            "fps": round(fps, 1),
            "bpm": round(bpm, 1),
            "o": config_overrides,
            "g": geometry_sig,
            "l": layout_id or "",
        },
        sort_keys=True,
        default=str,
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()[:24]


class ScenePreviewEndpoint(RestEndpoint):
    """Offscreen synthetic-beat preview renderer for scenes (never touches live LEDs)."""

    ENDPOINT_PATH = "/api/scenes/{scene_id}/preview"

    async def get(self, scene_id: str) -> web.Response:
        return await self._handle(scene_id, {})

    async def post(self, scene_id: str, request: web.Request) -> web.Response:
        body: dict[str, object] = {}
        if request.can_read_body:
            try:
                raw = await request.json()
                if isinstance(raw, dict):
                    body = raw
            except JSONDecodeError:
                return await self.json_decode_error()
        return await self._handle(scene_id, body)

    async def _handle(
        self, scene_id: str, body: dict[str, object]
    ) -> web.Response:
        sid = generate_id(scene_id)
        scene = self._ledfx.config.scenes.get(sid)
        if scene is None:
            # Also try exact raw scene_id in case it wasn't slugified
            scene = self._ledfx.config.scenes.get(scene_id)
            if scene is not None:
                sid = scene_id
        if scene is None:
            return await self.invalid_request(f"Scene {scene_id} does not exist")

        raw_frames = body.get("frames", 24)
        raw_fps = body.get("fps", 15.0)
        raw_bpm = body.get("bpm", 128.0)
        frames = (
            max(8, min(48, int(raw_frames)))
            if isinstance(raw_frames, (int, float))
            and not isinstance(raw_frames, bool)
            and math.isfinite(float(raw_frames))
            else 24
        )
        fps = (
            max(6.0, min(30.0, float(raw_fps)))
            if isinstance(raw_fps, (int, float))
            and not isinstance(raw_fps, bool)
            and math.isfinite(float(raw_fps))
            else 15.0
        )
        bpm = (
            max(60.0, min(200.0, float(raw_bpm)))
            if isinstance(raw_bpm, (int, float))
            and not isinstance(raw_bpm, bool)
            and math.isfinite(float(raw_bpm))
            else 128.0
        )

        raw_overrides = body.get("config_overrides")
        config_overrides: dict[str, dict[str, object]] = {}
        if isinstance(raw_overrides, dict):
            for k, v in raw_overrides.items():
                if isinstance(k, str) and isinstance(v, dict):
                    config_overrides[k] = dict(v)

        raw_layout_id = body.get("layout_id")
        layout_id: str | None = None
        if isinstance(raw_layout_id, str) and raw_layout_id.strip():
            layout_id = raw_layout_id.strip()

        specs = _snapshot_scene_specs(
            self._ledfx, sid, config_overrides, layout_id=layout_id
        )
        if specs is None:
            return await self.invalid_request(f"Scene {scene_id} does not exist")
        geometry_sig = [
            (
                vid,
                raw_px,
                eff_px,
                v_cfg.get("rows"),
                v_cfg.get("grouping"),
                v_cfg.get("mapping"),
            )
            for vid, _t, _c, raw_px, eff_px, v_cfg, _d in specs
        ]

        scene_dump: dict[str, object] = {
            "virtuals": {k: v.model_dump() for k, v in scene.virtuals.items()},
        }
        if scene.roles is not None:
            scene_dump["roles"] = {
                k: v.model_dump() for k, v in scene.roles.items()
            }
        cache_key = _make_cache_key(
            sid,
            scene_dump,
            frames,
            fps,
            bpm,
            config_overrides,
            geometry_sig=geometry_sig,
            layout_id=layout_id,
        )
        now = time.monotonic()
        cached = _PREVIEW_CACHE.get(cache_key)
        if cached is not None and (now - cached[0]) < _CACHE_TTL_SECONDS:
            _PREVIEW_CACHE.move_to_end(cache_key)
            return await self.bare_request_success(cached[1])

        loop = asyncio.get_running_loop()
        result = await loop.run_in_executor(
            self._ledfx.thread_executor,
            _render_scene_preview_sync,
            self._ledfx,
            sid,
            frames,
            fps,
            bpm,
            config_overrides,
            specs,
        )
        if result.get("status") != "success":
            return await self.invalid_request(
                str(result.get("reason", "Failed to render scene preview"))
            )

        _PREVIEW_CACHE[cache_key] = (now, result)
        while len(_PREVIEW_CACHE) > _CACHE_MAX_ENTRIES:
            _PREVIEW_CACHE.popitem(last=False)

        return await self.bare_request_success(result)
