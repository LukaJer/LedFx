# BUGS.md

Known bugs and review findings for the fork additions (DJ controller, physical layouts, 5-band EQ & autogain, auto-reconnect toggle, DMX, Scene Preview, and tube-native effects). Deep bug hunt reviewed at commit `00ad59c9`. Keep this file up to date: add new findings, move fixed items to "Fixed".

Severity: **H** = high (crash, race, data/state corruption, silent breakage), **M** = medium (real user-visible breakage), **L** = low (edge case / hardening / static checks). Feature TODOs live in [TODO.md](TODO.md).

## Open

### High

### H26. `ReferenceError: activeSceneId is not defined` in `shiftPaletteColors()`
- **Where:** `ledfx_control/performance.js:584-595`.
- **Problem:** Line 588 reads `lastDeckScene[''] || activeSceneId`, but `activeSceneId` is never declared anywhere (only `lastScene` exists), throwing an uncaught `ReferenceError` when clicking `↻ Shift` on Main (`activeDeckId === ''`).
- **Fix:** Replace `activeSceneId` with `(lastScene && lastScene !== '—' ? lastScene : '')`.

### H27. Whiteout → Blackout permanently discards `whiteoutSnap` and restores 100% solid white
- **Where:** `ledfx_control/audio-eq.js:1419-1506`.
- **Problem:** `toggleBlackout()` clears `whiteoutSnap = null` without restoring original effects before setting `brightness: 0` on `singleColor` `#ffffff` (snapshotting `brightness: 1.0`). Separate `blackoutBusy`/`whiteoutBusy` flags also allow interleaved toggles.
- **Fix:** Restore original effects from `whiteoutSnap` at `brightness: 0` (recording original brightness in `blackoutBriSnap`) and share a single busy lock.

### H28. `collectMomentarySceneJobs()` references undefined `activeLayoutIds`, firing Break/Drop/Hit scenes on disabled layouts
- **Where:** `ledfx_control/hype-drop.js:843-845`.
- **Problem:** `activeLayoutIds` does not exist, so All Zones falls back to `Object.keys(layoutsCache || {})` including `enabled === false` layouts.
- **Fix:** Filter `layoutsCache` by `p && p.enabled !== false` (or `getOrderedLayoutEntries(true)`).

### H29. Auto Drop is a no-op on Main (`All Zones`) with layouts, and Auto Breakdown → Drop races `endBreak()` against `activateScene()`
- **Where:** `ledfx_control/hype-drop.js:1150-1175, 1314-1318`.
- **Problem:** Live Settings saves triggers per layout ID (`sceneTriggerMap[lid]`), not under `'__all__'`, yet `handleEnergyTelemetry()` calls `getSceneTriggerEntry(undefined)` on Main (same in `getHitSceneLabel('')`). On Breakdown → Drop, unawaited `endBreak()` restores pre-break effects *after* `activateScene()` fires the Drop/queued scene.
- **Fix:** Use `collectMomentarySceneJobs(z, 'dropScene')`; when dropping directly into a queued/auto-drop scene from Auto Breakdown, clear break state and await `breakInFlight` without restoring pre-break effects before calling `activateScene()`.

### H30. `startDrop()` / `endDrop()` async release race discards inherited Break restore snapshot
- **Where:** `ledfx_control/hype-drop.js:962-990, 1041-1057`.
- **Problem:** `startDrop()` clears `breakFullRestore`/`breakRestoreMap` into local variables before `await pendingBreak`/`breakDropRestoreInFlight`, but only assigns `dropFullRestore`/`dropBoostRestoreMap` afterward. Releasing Drop during those awaits discards the snapshot and strands lights in the Break state.
- **Fix:** Assign `dropFullRestore`/`dropBoostRestoreMap` before awaiting (or restore them on the `!dropBoostActive` early exit).

### H31. `Build Up` with `Fire Queue` ON overwrites the newly-fired queued scene with old `baseVirt` config
- **Where:** `ledfx_control/hits.js:644-654, 699-724, 844-847`.
- **Problem:** On 100% completion (`st.dropped = true`), release leaves `firedQueued = false` and sends old `baseVirt.restoreCfg` over the newly activated scene. On multi-layout Master early release (`>= 25%`), only `idx === 0` sets `firedQueued = true`, so sibling layouts overwrite their queued scene virtuals.
- **Fix:** Track `st.firedQueued = true` on completion fire, and coordinate `fireQueuedScene()` once at the Master level across all synced zones.

### H32. Shift+click `Paste FX` (matching keys only) is broken (`effectSchema` typo + missing `.schema`)
- **Where:** `ledfx_control/scene-designer.js:1233-1243`.
- **Problem:** Reads `effectSchema[draft.type]?.properties` instead of `effectsSchema[draft.type]?.schema?.properties`, so `props` is always `{}` (pastes 0 settings), and copies `palette_slots` keys that don't exist on `draft.type`.
- **Fix:** Use `effectsSchema[draft.type]?.schema?.properties || {}` and filter `palette_slots` keys against `props`.

### H33. Scene Designer `autoSaveDesignerNotes()` never persists edits/deletions to the backend
- **Where:** `ledfx_control/scene-designer.js:36-45, 1755-1760, 1800-1810`.
- **Problem:** `setLocalSceneNotes()` mutates `scenesCache[sid].scene_notes = val` immediately on input, so when the 500 ms timer runs `autoSaveDesignerNotes()`, `(sc.scene_notes || '').trim() === notes` is always true and `POST /api/scenes` is skipped.
- **Fix:** Only update `scenesCache[sid].scene_notes` after `POST /api/scenes` succeeds.

### H34. `saveDesignerScene()` overwrites the wrong layout's scene when two layouts share a scene name
- **Where:** `ledfx_control/scene-designer.js:1457-1464`.
- **Problem:** Searches `Object.entries(scenesCache)` globally by name, picking the first match instead of preferring `sdSceneId` or scoping to `sdLayoutId`.
- **Fix:** Prefer `sdSceneId` when its name matches; otherwise search `sceneIdsForLayout(sdLayoutId)` before falling back globally.

### H35. Undefined `setLabStops` breaks "Clone to Color" and unsaved "Move to Color" in Palette Lab
- **Where:** `ledfx_control/palette-lab.js:1219-1221, 1258-1260`.
- **Problem:** Both handlers call `setLabStops(...)` behind a `typeof` guard, but `setLabStops` does not exist anywhere, leaving the previous color palette's stops in the editor.
- **Fix:** Implement `setLabStops(cols, bg, alt)` updating `labBaseColors`/`labBgColor`/`labAltColors`, resetting HSL sliders, and calling `syncLabUI()`.

### H36. Variant Cycler keeps firing `activateScene()` on disabled or deleted layouts
- **Where:** `ledfx_control/scenes-virtuals.js:158-176, 264-297`, `ledfx_control/core.js:1070-1089, 1294-1307`.
- **Problem:** Layout disable/delete never stops `variantCycleState[id]`, and `stepVariantCycler()` never checks `layoutsCache[deckId]?.enabled !== false` (for deleted layouts, `sceneMatchesLayoutFor()` matches all scenes).
- **Fix:** Stop/delete `variantCycleState[id]` on disable/delete and guard `stepVariantCycler()` on enabled layouts.

### H37. Scene Hover Preview `buildKeepPaletteOverrides()` drops `pal.bg`, `pal.alt`, and `pal.roll`
- **Where:** `ledfx_control/previews.js:1448-1462`.
- **Problem:** Passes `{ applyBg, roleMap }` as the 4th `opts` argument to `buildColorPatch()`, omitting `bg`/`low`/`alt`/`roll` so `normalizePaletteObj` uses `colors[0]` (`low`) as `bg` and drops `alt` splits.
- **Fix:** Pass `{ ...pal, applyBg, roleMap }`.

### H38. `DmxEndpoint` crashes on `self._ledfx.devices[...]` (`save_fixture` sync broken; `group_virtual` 100% broken & indexes `list` `config.virtuals` with `str`)
- **Where:** `ledfx/api/dmx.py:200-212, 266-287`.
- **Problem:** `Devices` implements `.get(id)`, not `__getitem__`. `save_fixture` swallows the `TypeError` (moved color fixtures keep old DMX address); `group_virtual` always crashes and line 281 assigns `config.virtuals[virtual.id] = {...}` on a `list[VirtualEntry]`, leaving an unsaved phantom virtual in memory.
- **Fix:** Use `self._ledfx.devices.get(...)`; create/persist grouped virtuals via `self._ledfx.virtuals.add(...)` + `set_segments(...)`.

### H39. `DmxEndpoint` `delete_fixture` orphans `config.devices`, auto-virtuals, group-virtual segments, and leaves DMX channels stuck ON
- **Where:** `ledfx/api/dmx.py:232-250`.
- **Problem:** Only calls `devices.destroy(dev_id)` — skips `deactivate()`, `remove_from_virtuals()`, removing `dev_id` from `config.devices`, and zeroing DMX universe channels. Deleted `dmx_usb` devices resurrect on restart.
- **Fix:** Zero fixture DMX channels for all kinds, deactivate, remove from virtuals, destroy device, and filter `dev_id` out of `config.devices`.

### H40. Frontend DMX Virtuals "Save", "+ New DMX Virtual", `refreshAll()` / `loadDmxState()`, and "Target Group" selector are broken
- **Where:** `ledfx_control/dmx.js:287, 750, 918, 1149, 1190, 1250-1305`, `ledfx_control/core.js:109`.
- **Problem:** (a) DMX Virtuals Save & `+ New DMX Virtual` send `PUT /api/virtuals/{id}` with `{ segments, config }`, which `VirtualEndpoint.put()` rejects unless `"active"` is provided. (b) Five DMX CRUD flows call non-existent `refreshAll()`, and `loadDmxState()` is unexported from its IIFE so `refreshAfterConfigReload()` never reloads DMX state. (c) Target Group calls non-existent `getVirtGroup`/`setVirtGroup`.
- **Fix:** Use `POST /api/virtuals` + `POST /api/virtuals/{id}` for segments/config, export `window.loadDmxState`, replace `refreshAll()` with `loadDevices()+loadVirtuals()+renderDmxVirtuals()`, and read/write global `groups` + `localStorage['ledfx_groups']`.

### H41. Scene preview permanently leaks `Effect` objects & races on unsynchronized `ledfx.effects._objects`
- **Where:** `ledfx/api/scene_preview.py:327-366, 408-415`.
- **Problem:** Worker threads call `ledfx.effects.create(...)` (mutating unsynchronized `_objects`) and never call `ledfx.effects.destroy(effect.id)`, permanently leaking every previewed `Effect` and risking `RuntimeError: dictionary changed size during iteration`. Worker threads also read mutable `ledfx.config.scenes`/`virtuals` off-loop.
- **Fix:** Snapshot scene/virtual specs on the event loop, and instantiate preview effects directly via `ledfx.effects.get_class(eff_type)` without registering in `ledfx.effects._objects`.

### H42. Scene preview freezes melbank effects on frame 0 & `_SyntheticAudioData.onset()` returns always-truthy `dict`
- **Where:** `ledfx/api/scene_preview.py:155-161, 377-379`.
- **Problem:** `_render_scene_preview_sync()` never clears `effect._melbank_cache` between steps, freezing melbank effects on frame 0; `_SyntheticAudioData.onset()` returns a non-empty `dict` instead of `bool`, making onset effects fire on every frame.
- **Fix:** Clear `effect._melbank_cache` each step (or call `_audio_data_updated()`) and return `bool(self._onset_now)` from `onset()`.

### H43. Scene preview `_resolve_virtual_spec()` confuses physical `pixel_count` with `effective_pixel_count`
- **Where:** `ledfx/api/scene_preview.py:230-231, 280-315, 350-361`.
- **Problem:** Treats physical `live_virt.pixel_count` as `effective_pixel_count`, then multiplies by `live_grp` (4× oversized!) on `grouping` overrides. Fallback ignores `grouping` and `mapping == "copy"`, and `_resolve_virtual_spec()` sits outside the per-virtual `try/except`.
- **Fix:** Compute raw physical pixel count uniformly respecting `mapping`, divide via `math.ceil(raw_px / grouping)`, and wrap inside per-virtual `try/except`.

### H44. `ScanMultiAudioEffect` double-applies `background_color`, breaking `alpha`/`max` blend and `#000000` carve
- **Where:** `ledfx/effects/scan_multi.py:168-184, 551-565`.
- **Problem:** `render()` manually composites `bg`, but `self.background_mode` remains `"additive"`, so `Effect.get_pixels()` adds `self._bg_color` a second time.
- **Fix:** Set `self.background_mode = "overwrite"` in `ScanMultiAudioEffect.__init__`.

### H45. `PowerAudioEffect` crashes on `NaN`/`Inf` bass power and `pixel_count == 0`, and emits zero sparks on `< 20` px virtuals
- **Where:** `ledfx/effects/power.py:52, 58-67`.
- **Problem:** Unsanitized `bass` poisons `_bass_filter` and crashes `int(bass * pixel_count)`; `pixel_count // 20 == 0` disables sparks on 9px/18px virtuals; `pixel_count == 0` broadcasts `(3, 0)` against `(31,)`.
- **Fix:** Guard `pixel_count <= 0`, sanitize/clamp `bass`, and use `max(1, self.pixel_count // 20)`.

### H46. `WLEDDevice.resolve_address()` never activates parent `Device` (Hold for `upstream-sync` / tubes)
- **Where:** `ledfx/devices/wled.py:115-137, 204-225`, `ledfx/core.py:170-179`.
- **Problem:** Activates `self.subdevice` and sets `_online = True` without calling `Device.activate(self)` when `self._requested` and `success_callback is None`, leaving WLED tubes dark on boot / `auto_reconnect_devices` toggle-ON.
- **Fix:** Call `Device.activate(self)` when `self._requested and not self.is_active()` (respecting lock ordering in `H49`).

### H47. `Virtual.flush_pending_clear_frame()` cannot cancel queued `_arm_clear` (Hold for `upstream-sync` / tubes)
- **Where:** `ledfx/virtuals.py:677-718, 740-774, 2026-2032`.
- **Problem:** `clear_effect()` defers setting `self.clear_handle` via `call_soon_threadsafe(_arm_clear)`. Any `set_effect()` or `Virtuals.remove()` calling `flush_pending_clear_frame()` before `_arm_clear` runs misses it, letting stale `clear_frame()` wipe the new effect.
- **Fix:** Add monotonic `self._clear_generation` checked in `_arm_clear()` and `clear_frame()`.

### H48. `NativePacketDevice`/`WLEDDevice`/`E131Device` don't override `is_activation_requested()`, leaking offline 5s reconnect loops (Hold for `upstream-sync` / tubes)
- **Where:** `ledfx/devices/native_packet.py:199-218`, `ledfx/devices/wled.py:153-203`, `ledfx/devices/e131.py:243-266`, `ledfx/virtuals.py:2688-2694`.
- **Problem:** Offline devices stay `_active = False` with `_requested = True`, so `check_and_deactivate_devices()` never calls `device.deactivate()`.
- **Fix:** Override `is_activation_requested()` to return `self.is_active() or self._requested`.

### H49. AB-BA lock-order inversion between `Device.lock` and `device_lock` can deadlock server (Hold for `upstream-sync` / tubes)
- **Where:** `ledfx/devices/__init__.py:107-113, 261-266`, `ledfx/devices/native_packet.py:173-218`, `ledfx/devices/wled.py:154-168`.
- **Problem:** `update_config()` acquires `self.lock` → `self.device_lock`, while `activate()`/`deactivate()`/`_resolve()` acquire `self.device_lock` → `self.lock`.
- **Fix:** Enforce a single consistent lock acquisition order everywhere.

### H50. Live `onset_method`/`pitch_method`/`pitch_tolerance`/`tempo_method` edits run `initialise_analysis()` while PortAudio is live and unlocked (Hold for `upstream-sync` / tubes)
- **Where:** `ledfx/effects/audio.py:610-622, 1575-1615`.
- **Problem:** `_PIPELINE_KEYS` omits `_ANALYSIS_REBUILD_KEYS`, mutating aubio C objects and envelope fields concurrently with PortAudio callbacks; live `beat_min/max_freq` updates also call `_rebuild_band_weights()` without `melbanks._lock`.
- **Fix:** Include `_ANALYSIS_REBUILD_KEYS` in `AudioAnalysisSource._PIPELINE_KEYS` and guard `_update_beat_freq_indexes()` with `melbanks._lock`.

### Medium

### M1. `/control`, `/dj`, and `/ledfx_control/*` return 404 in installed / frozen builds
- **Where:** `ledfx/http_manager.py:70-85` (`dj_control`, `/ledfx_control`), `pyproject.toml:86-98` (`[tool.pdm.build].includes`).
- **Problem:** Both `<repo root>/ledfx-control.html` and `<repo root>/ledfx_control/` live outside the `ledfx` package and are omitted from `includes`, so wheels and PyInstaller builds do not ship the DJ controller or its JS/CSS modules.
- **Fix:** Move `ledfx-control.html` and `ledfx_control/` inside `ledfx/` or `ledfx_assets/` (or add them to `[tool.pdm.build].includes`) and update `ledfx/http_manager.py`.

### M9. `beat_min_mel_index` / `beat_power_min_idx` wrap to `0` when `beat_min_freq` exceeds melbank 0 (~350 Hz)
- **Where:** `ledfx/effects/audio.py:1272-1297, 1359-1363`, `ledfx/configuration/models.py:195-200`.
- **Problem:** `AudioAnalysisConfig` allows `beat_min_freq` up to `5000` Hz and `beat_max_freq` `30..10000` Hz without validating `beat_min_freq < beat_max_freq`. Because melbank 0 ends at ~350 Hz, any `beat_min_hz > freqs_0[-1]` makes `next(..., 0)` fall back to `0` and max to `len(freqs_0)`, causing `volume_beat_now()` to average the entire `20–350 Hz` melbank. `beat_min_freq >= beat_max_freq` also silently collapses `beat_min_hz` to `beat_max_freq - 10`.
- **Fix:** Validate `beat_min_freq < beat_max_freq` in `AudioAnalysisConfig`, and use melbank 2 (or clamp fallback index cleanly) when beat frequencies exceed melbank 0.

### M10. Unchecked `freq_power()` / `lows_power()` multi-band assumptions & `bark` 24-bin collapse
- **Where:** `ledfx/effects/audio.py:1332-1342, 1655-1706`, `ledfx/effects/melbank.py:106-118, 321`.
- **Problem:** `lows_power()` averages `beat_power` (`beat_min_freq..beat_max_freq`) + `bass_power` (`100..250 Hz`), so moving beat cutoff above `100 Hz` loses `<100 Hz` sub-bass; under `bark` (`24` bins), `beat_slice` and `low_slice` collapse to the same `[0:1]` bin (`113 Hz`); `.astype(int)` truncates `melbank_frequencies` with duplicate integer Hz labels at high sample counts.
- **Fix:** Decouple `lows_power()` sub-bass from `beat_*_freq` and keep fractional/unique bin frequencies for display/slicing.

### M31. `AudioAnalysisSource` stale `pre_emphasis`/`minimum_volume` and `volume_beat_now()` bin scaling
- **Where:** `ledfx/effects/audio.py:777-786, 1385-1397, 1520-1548`, `ledfx/effects/melbank.py:462`.
- **Problem:** Live `coeffs_type`/`min_volume` edits don't refresh `AudioInputSource.pre_emphasis` or `Melbanks.minimum_volume`; `volume_beat_now()` sums bins (scaling with `samples`) and divides by `beat_power_history_len` during warmup. *(Live `fft_size` restart ordering was fixed in `H23`.)*
- **Fix:** Refresh `pre_emphasis`/`minimum_volume` on live updates, average `volume_beat_now()` bins over `len(beat_power_history)`, and hold/decay `_auto_scale` smoothly during brief silence.

### M11. `Bleep` reactive background clashes with `Effect.get_pixels()` additive background and overwrites `draw_test()`
- **Where:** `ledfx/effects/bleep.py:336-353`, `ledfx/effects/__init__.py:468-469`.
- **Problem:** `Bleep.draw()` calls `draw_test(self.m_draw)` (`:337`) and then overwrites the canvas with `self.matrix.paste(...)` (`:350`). With default `background_mode == "additive"`, `Effect.get_pixels()` later adds static `self._bg_color` on top, preventing dimming below static background level and blending static color over `bg_reactive_color`.
- **Fix:** Apply the reactive background before `draw_test()`, and avoid adding `self._bg_color` in `get_pixels()` when `bg_reactive_*` overrides it.

### M12. `--open-ui` defaults to `True` and `get_default_config_directory()` uses tracked `config/config.json`
- **Where:** `ledfx/__main__.py:97, 101-106`, `ledfx/core.py:283-290`, `ledfx/configuration/paths.py:58-63`, `tests/conftest.py:214-228`, `config/config.json`.
- **Problem:** `--open-ui` defaults to `True`, attempting to open a browser on headless/test runs (including `tests/conftest.py`). Additionally, because `config/config.json` is tracked in git, `get_default_config_directory()` picks `<repo>/config` over `~/.ledfx` on any source run without `-c`, modifying the repository's personal config.
- **Fix:** Restore `default=False` on `--open-ui` (or pass `--no-open-ui` in `tests/conftest.py`), and untrack personal `config/config.json` / require an explicit flag for repo-local config.

### M20. `connect()` / reconnect `Promise.all()` races `loadLayouts()` against `loadDevices()`, and layout editor cleanup leaks state
- **Where:** `ledfx_control/core.js:52, 404-430, 459-472, 541-552`, `ledfx_control/audio-eq.js:85-95, 970-972`.
- **Problem:** Concurrent `loadLayouts()` and `loadDevices()` in `connect()`/`connectWS()` lets `syncLayoutUI()` render raw device IDs and unfiltered device chips before `devicesCache` loads (`loadDevices()` only calls `refreshArranger()`, not `syncLayoutUI()`). Separately, `#delLayoutBtn` (`core.js:541-552`) fails to clear `activeDeckId` / `layoutEditingId` when deleting a layout, and `loadLayoutIntoEditor('')` (`+ New`, `:407-415`) retains previous `gridCells`, leaking them into `ledfx_stage_grid` and the next saved layout.
- **Fix:** Refresh `syncLayoutUI()` after `loadDevices()`, clear `activeDeckId`/`layoutEditingId`/`loadLayoutIntoEditor('')` on `#delLayoutBtn`, and reset `gridCells` when creating a new layout.

### M21. Gradient curve editor, Scene Studio, and `loadEffectSliders()` edge cases
- **Where:** `ledfx_control/scenes-virtuals.js:166-214, 405-411, 1103-1109, 1211-1239`, `ledfx_control/performance.js:1342`.
- **Problem:**
  - `parseGradientStops()` (`:166-187`) only matches `#rrggbb` and `rgb()`/`rgba()`; 3-digit hex, CSS color names, and case-mismatched preset names fall back to `#ff0000 -> #0000ff`, and invalid numeric input in `[data-gs-pos]` yields `NaN` in `readStopsFromDOM()` (`:409`).
  - Switching to the `Scenes` tab (`performance.js:1342`) unconditionally calls `renderSceneStudio()`, discarding unsaved Scene Studio drafts; `.se-grad-canvas` (`:219`) stays blank if rendered while hidden (`rect.width === 0`).
  - `saveStudioScene()` (`:1107-1108`) omits `renderSceneStudio()` before `loadStudioScene(savedId)`, leaving `#stSceneSel` stale on `(New Scene)`.
  - `loadEffectSliders()` (`:1223, 1231`) uses float step `(max - min) / 100 || 0.01` on `integer` fields and does not update `virtualsCache[id].effect.config[key]`.
- **Fix:** Support 3-digit hex / CSS color names in `parseGradientStops()`, guard `Number.isFinite` in `readStopsFromDOM()`, redraw `.se-grad-canvas` when shown/resized, preserve dirty Studio drafts on tab switch, refresh `#stSceneSel` in `saveStudioScene()`, and use `step=1` for `integer` sliders.

### M29. Minimal / Deep House Pack `scene_tags`/virtual conflicts and test validation gaps
- **Where:** `config/config.json:3870-3888, 4399-4435, 4997-5015`, `tests/test_house_pack_scenes.py:9, 96-133`, `config/layouts.json`.
- **Problem:**
  - `deep-house-duo` includes `"all"` in `scene_tags`, showing it on unrelated `libelle`/`single` cards; `*-minimal-afterglow` activates `*-matrix` without stopping `*-pillars`; `config["virtuals"]` has duplicate entries for `wledbb06`–`09`; `config/layouts.json` `pair-ii` references missing virtual `pair-ii-copy`.
  - `tests/test_house_pack_scenes.py` reads monolithic `config/config.json` instead of split `config/scenes.json` (currently failing with `KeyError: 'back-candle-shimmer'`), and lacks `Scene.model_validate`, `rows > 1`, `layout_profiles`, and unique-virtual-ID assertions.
- **Fix:** Clean up `deep-house-duo`/`*-minimal-afterglow`/`wledbb06`–`09`/`pair-ii-copy`, and update `tests/test_house_pack_scenes.py` to load via `ConfigStore.load("config")` with full assertions.

### M45. Scene Hover Preview BPM, lifecycle, animation, and cache bugs
- **Where:** `ledfx_control/previews.js:1381, 1527-1673`, `ledfx-control.html:1465-1473`, `ledfx/api/scene_preview.py:368-413, 496-508`.
- **Problem:**
  - `previews.js:1592` reads undefined `activeBpm` instead of `bpm` (always 128 BPM).
  - `openForTile()` doesn't call `stopAnim()` on `.scene-pip` switch; `'Preview unavailable'` never resets to `'Rendering preview…'`; missing `tile.isConnected`/`document.hidden` checks leak `#sceneHoverPop` + RAF on DOM rebuild; frontend `previewCache` never invalidates on `loadScenes()`; leaving a `.scene-pip` back to `.scene` stays stuck on the pip variant.
  - `ledfx-control.html:1465` still loads stale `core.js?v=sd97` (missing `AbortError` guard from `00ad59c9`) and has duplicate `</script></script>` tags (`:1466, 1473`).
  - Backend `_make_cache_key()` omits virtual geometry (`pixel_count`, `rows`, `grouping`, `mapping`), serving stale frames for 5 min after layout changes; `TemporalEffect` previews (`rainbow`, `fade`, `singleColor`, `random_flash`, `pixels`) spawn real wall-clock threads causing black/frozen previews and up to 1 s executor stalls.
- **Fix:** Use `bpm`, harden `openForTile()`/`hidePop()`/`previewCache`, bump `core.js?v=sd98` + fix `</script>`, include virtual geometry in `_make_cache_key()`, and step `TemporalEffect.effect_loop()` deterministically without spawning threads.

### M46. Layout/Deck/Scene Designer UI bugs (`mainTargetZone`, `Vert/Horiz Fit`, `[data-scyc-all]`, `autoSaveDesignerTags`, `.cyc-pick.on`)
- **Where:** `ledfx_control/core.js:1012, 1394-1402`, `ledfx_control/previews.js:211-214, 642-647`, `ledfx_control/scene-designer.js:1699-1731`, `ledfx_control/control.css:139-140`.
- **Problem:** `mainTargetZone` doesn't clear when its layout is disabled; `deckOrientFilter[id]` in `multiPreviewKey` triggers full `#multiPreviewGrid` rebuild + `cancelActiveHits()` on `Vert/Horiz Fit`, while `#saveLayoutBtn` fails to clear `multiPreviewKey`/call `loadVirtuals()`; `[data-scyc-all]` omits Roman variants `II`/`III`+ (`dataset.id` vs `dataset.groupIds`); `autoSaveDesignerTags()` reads live `sdSceneId`/`#sdTagsIn` in a 400 ms timer and drops edits on quick scene switch; `.scene .cyc-pick.on` is invisible when not hovered.
- **Fix:** Check `enabled !== false` on `mainTargetZone`, drop `deckOrientFilter` from `multiPreviewKey`, expand `dataset.groupIds`, capture `sid`/`rawTags` in `#sdTagsIn`, and add `.scene .cyc-pick.on{opacity:1}`.

### M47. Live Controls, Palettes & Hype/Drop medium bugs (`getHypeMappedPcts`, `triggerOneshotFlash`, grouped pack pool, `palette_slots` restore, `paramHueTimers`, Hits races, Palette Lab indices)
- **Where:** `ledfx_control/performance.js:471-475`, `ledfx_control/hits.js:483-486, 550-553, 633, 725-738, 1134-1163`, `ledfx_control/hype-drop.js:715-722, 750-759, 877-915, 986-1036, 1644-1664`, `ledfx_control/palettes.js:414-418, 725-736, 1119-1125, 1357-1389`, `ledfx_control/palette-lab.js:721`.
- **Problem:**
  - `getHypeMappedPcts()` returns `spdPct`/`snsPct`, not `speed`/`sens` (Vibe Macros save `0.5/0.5`; Build Up starts at `0.55`).
  - `triggerOneshotFlash` is undefined (manual Drop never fires `Auto Drop Flash`).
  - Grouped palettes can't be unchecked from Cycler pool when a Genre Pack is active; `restoreFullVirtualEffects()` strips `palette_slots`; `resetPaletteHueState()` doesn't clear `paramHueTimers[z]`; `Build Up` omits `baseCfg` in `buildSpeedPatch()`; `Hold Blinder` fires DMX Strobe when `Hold Strobe`'s `linkDmxStrobe` is ON; rapid `Hold Blinder` re-press lets Release 1's fade `POST` kill Press 2; `keyup` hotkey leaves `#hits` stuck when latched on `#masterHitsBar`; `startHitSceneHold`/`endHitSceneHold` lack `restoreInFlight` serialization; `labSelectedIdx`/`plabSelectedIdx` drift across `replacePalettesList()`; `loadGenrePacks()` vs `loadLiveSettings()` startup race desyncs Pack Mood palette pool.
- **Fix:** Fix property names, extract `triggerOneshotFlash(z)`, delete group item names on uncheck, preserve `palette_slots`, clear `paramHueTimers[z]`, pass `baseCfg`, decouple `blinderLinkDmx`, guard fade `POST` with press token, serialize `hitSceneStates`, reconcile Lab indices, and re-sync pool in `loadLiveSettings()`.

### M48. Audio-EQ & Tubes Arranger medium bugs (`dmx_usb` leak, stuck `dirty*Keys`)
- **Where:** `ledfx_control/audio-eq.js:257-293, 322-339, 1673-1686`.
- **Problem:** `loadArrangerFromVirtual()` doesn't exclude `dmx_usb` devices (`Include All` adds DMX spotlights to tube virtuals); `dirtyEqKeys`/`dirtyMelbanksKeys` permanently block `loadAudioConfig()` after offline edits, failed saves, or config reloads.
- **Fix:** Exclude `d?.type === 'dmx_usb'` and clear/skip dirty keys when `!HOST` or on explicit reload.

### M49. DMX UI & Backend medium bugs (Address Map overlaps, Push bounds, fader release race, 0-fixture poll reset, Auto-Puff click kill, Strobe Dimmer unused, Startup/SafeMode/Persistence)
- **Where:** `ledfx_control/dmx.js:162-170, 353-376, 437-473, 839-873, 942-985, 1056-1070, 1109-1138`, `ledfx/api/dmx.py:91-230, 309-311`, `ledfx/dmx_universe.py:69-108`, `ledfx/core.py:549-565`.
- **Problem:**
  - Frontend: Address Map hides fully-overlapped fixtures; Push Mode `−`/`+` creates overlaps at Ch 1 and pushes past Ch 512; channel fader `pointerup` races 35 ms throttle timer and snaps back; 600 ms poll resets Universe Settings drawer when 0 fixtures are patched; any page click kills Smoke Auto-Puff, stop timer is uncancelled, and Hold Smoke/Strobe sticks ON on `blur`; `strobeDimmer` is never sent/used (hardcoded `255`), and `strobeTubes` fails if `#hits .hit-strobe` is hidden or deck-scoped.
  - Backend: `DmxUniverseManager` never configured at startup (breaks smoke/strobe-only rigs), `start()` has unlocked thread-spawn race, `stop()` never called on shutdown; `DmxEndpoint` bypasses `SafeMode`, drops linked device persistence on restart, never syncs `pixel_count`/template edits, never zeroes old DMX range on move, and silently overwrites duplicate fixture/template names.
- **Fix:** Render all fixtures in map, enforce `512 - span + 1` push bounds, flush fader timers on `pointerup`, skip poll overwrite while Universe drawer is open, decouple Auto-Puff from manual holds + add `blur`, wire `strobeDimmer` & direct tube strobe helper, configure/stop universe in `core.py` under lock, and add `SafeMode`/persistence/ID-dedup in `dmx.py`.

### M50. Layouts & Config API medium bugs (`provision_from_parent` rollback, `PUT` rotated matrix → 1-row, `backup_restore` safety, `virtuals.json` hot-reload)
- **Where:** `ledfx/api/layouts.py:249-354, 412-425`, `ledfx/api/config.py:259-275, 310-339, 543-569`.
- **Problem:** `POST /api/layouts` with `provision_from_parent=True` creates/mutates virtuals before `LayoutProfile` validation with no rollback; `PUT /api/layouts` fails switching `rows > 1, rotate != 0` back to `rows == 1`; `backup_restore` skips schema downgrade check and pre-restore safety backup; hot-reloading `virtuals.json` clobbers non-segment disk edits on next save and mutates `v_entry.segments` before validation.
- **Fix:** Validate before provisioning (or rollback), reset `rotate: 0` when `mapping.rows <= 1`, add downgrade + `store.backup("IMPORT")` guards to `backup_restore`, and update `v_entry.segments` only after `update_segments()` succeeds.

### M51. Effects medium bugs (`TubeTide` dark holes, `TubeReeseSwell` `Inf` freeze, `ScanMulti` `NaN` freeze, `TubeBeatPulse`/`TubeVortex` half-ring off-center, `Rain` unclipped `>255` & `pc=0`)
- **Where:** `ledfx/effects/tube_tide.py:447-452`, `ledfx/effects/tube_reese_swell.py:117-121, 173-175`, `ledfx/effects/scan_multi.py:286-302`, `ledfx/effects/tube_beat_pulse.py:159-170`, `ledfx/effects/tube_vortex.py:32-36`, `ledfx/effects/rain.py:110-158`.
- **Problem:** `TubeTide` blends with unscaled `tide_w_grid` (punches dark holes at `tide_brightness=0`); `TubeReeseSwell` permanently freezes on `+inf` and returns `(1, 3)` on `pc=0, swell_brightness=0`; `ScanMulti` (`filter=True`) permanently freezes a band on `NaN`; `TubeBeatPulse`/`TubeVortex` divide by `self._segs` instead of `self._segs - 1` (shifted half-ring off-center on 9-ring tubes); `Rain` leaves pixels unclipped up to `510` (breaking `brightness` dimming) and crashes on `pc=0`.
- **Fix:** Scale `tide_w_grid` by `tide_brightness`, use `_read_band_power()` + length guard in `TubeReeseSwell`, sanitize `scan.power` in `ScanMulti`, use `np.linspace(0.0, 1.0, self._segs)` in `TubeBeatPulse`/`TubeVortex`, and clip `Rain` pixels + guard `pc <= 0`.

### M52. Audio, Melbank, Virtuals, WebSocket, WLED & Server medium bugs (Hold for `upstream-sync` / tubes)
- **Where:** `ledfx/api/websocket.py:981-1008`, `ledfx/effects/melbank.py:630-678`, `ledfx/effects/audio.py:490-497, 646-649, 1053-1071, 2025-2045`, `ledfx/virtuals.py:663-664, 1159-1171, 1433-1442, 2395-2407`, `ledfx/devices/wled.py:123, 180-256`, `ledfx/http_manager.py:180-184`, `ledfx/scenes.py:53-86, 246-289`.
- **Problem:** Failed `GRAPH_UPDATE` keepalive permanently leaks `_audio_keepalive`; `detected_bpm()` freezes Auto BPM when no `GRAPH_UPDATE` WS client is connected; shutdown leaks uncancelled 5 s non-daemon timer and skips audio deactivation under `sendspin_always_on`; `AudioInputSource.update_config()` checks `len(_callbacks) != 0` instead of `> _subscriber_threshold`; gate-suppressed beats in `volume_beat_now()` still arm BPM refractory lockout; `patch_effect`/`reset_effect`/`randomize_effect(keep_active=True)` momentarily activates paused virtuals and kills overlapping live virtuals; split-device `mapping="copy"` collapses `pixel_count` to 9 when all devices are split; WLED spawns multiplying uncancelled retry chains, misses `_generation` bump in `probe_and_connect()`, leaves subdevice `id=None` and stale parent `_destination`; `HttpServer.stop()` crashes before `start()` and double-fires shutdown hooks; scene `virtual_config` overrides leak on `stop`/`forceblack`/`deactivate()`.
- **Fix:** Address alongside `upstream-sync` merge and physical tube verification.

### Low

### L3. 5-band EQ silently disables itself on a size mismatch
- **Where:** `ledfx/effects/audio.py:41-60, 1172-1176`.
- **Problem:** If the phase-vocoder spectrum length differs, `len(eq_curve) != len(self._frequency_domain.norm)` and EQ is silently skipped with no log message, so the UI shows "EQ Active" while nothing happens.
- **Fix:** Log once (lazy `%s`) on mismatch or rebuild the curve to match `len(self._frequency_domain.norm)`.

### L4. DJ controller: unescaped HTML, selectors, and CSS `style` attribute injection
- **Where:** `ledfx_control/scenes-virtuals.js:40, 946, 1172-1188, 1226`, `ledfx_control/core.js:90-105`, `ledfx_control/performance.js:74, 1231`, `ledfx_control/previews.js:189, 199, 214, 222, 257`.
- **Problem:** `virtualCard()` (`scenes-virtuals.js:1172-1182`) and `loadEffectSliders()` (`:1226`) still insert virtual IDs, names, effect types, and schema keys into `innerHTML` without `escHtml()` (and `wireVirtual()` `:1188` skips `CSS.escape(id)`). `sceneSegmentStyle()` (`core.js:94`) only checks prefix `/^(#|rgb|hsl|linear-gradient|radial-gradient)/i`, allowing `;` / `"` style-attribute injection via `eff.config` colors/gradients, and `performance.js:74, 1231` and `previews.js:199, 214, 222` interpolate `st` / `pal.colors` into `style="..."` unescaped.
- **Fix:** Escape all dynamic text/attributes with `escHtml()`, use `CSS.escape(id)` in selectors, and sanitize/escape `sceneSegmentStyle()` and `pal.colors` outputs.

### L5. DJ controller: `ws://` / `http://` hardcoded
- **Where:** `ledfx_control/core.js:20, 44`, `ledfx_control/performance.js:535`.
- **Problem:** `api()` hardcodes `http://${HOST}/api...` (`connect()` strips `https://`), and `connectWS()` hardcodes `ws://${HOST}/api/websocket`, blocking HTTPS deployments as mixed content.
- **Fix:** Derive `http:`/`https:` and `ws:`/`wss:` from `location.protocol` when served over HTTPS or preserve scheme.

### L8. Pyrefly strict type errors in fork Python modules and tests
- **Where:** `ledfx/effects/tube_kick_strobe.py:61-135` (15 errors), `ledfx/effects/tube_tiktok.py:54, 56, 110` (3 errors), `ledfx/http_manager.py:80` (1 error), `tests/test_layouts.py:55, 76, 87, 101, 111, 117` (6 errors), `tests/test_audio_eq.py:79-88` (5 errors under Python 3.14 `.venv`).
- **Problem:** Unannotated `audio_data_updated(self, data)`, `list[list[object]]` unpacking in `TubeKickStrobeEffect`, nullable `self.pixels.reshape(...)` in `TubeTikTokEffect`, unannotated `dj_control(self, request)`, untyped test lambdas / `resp.text` in `test_layouts.py`, and missing attributes/stub issues in `test_audio_eq.py` fail `tools/pyrefly_check.py`.
- **Fix:** Add concrete parameter/tuple annotations and `None` assertions (and re-verify `--python 3.12` in CI).

### L9. `LayoutsEndpoint.post()` validation gaps & `tests/test_layouts.py` coverage
- **Where:** `ledfx/api/layouts.py:55, 84-87`, `ledfx/configuration/models.py:469`, `tests/test_layouts.py`.
- **Problem:** `post()` does not check `isinstance(snapshot, bool)`, accepts empty/unstripped `name` when updating an existing layout, and `LayoutVirtualMapping.segments: list[list[object]]` defers segment tuple validation until `PUT`. `tests/test_layouts.py` only tests mocked happy-path CRUD.
- **Fix:** Validate `snapshot` as `bool`, strip/reject blank `name` on updates, type-validate segments in `LayoutVirtualMapping`, and add tests for error, rollback, `SafeMode`, and metadata updates.

### L11. `TubeTikTokEffect` & `GradientEffect.roll_gradient()` fail on `pixel_count == 0`, dt-less `_flash`, and unbounded `_phase`
- **Where:** `ledfx/effects/tube_base.py:58-62, 100-101`, `ledfx/effects/tube_tiktok.py:110`, `ledfx/effects/gradient.py:139`, `ledfx/effects/tube_*.py`.
- **Problem:** `TubeEffectBase._compute_grid(0)` returns `(1, 1, 1)`, causing `self.pixels.reshape(...)` `ValueError` in `TubeTikTokEffect` (`:110`) and `ZeroDivisionError` in `GradientEffect.roll_gradient()` (`:139`) when `pixel_count == 0`. `TubeEffectBase._flash *= 0.84` (`tube_base.py:101`) is frame-rate-dependent rather than `dt`-scaled, and `_phase` grows unboundedly in `tube_beat_pulse.py`, `tube_tiktok.py`, `tube_wave.py`, `tube_vortex.py`, `tube_strobe_helix.py`, `tube_lighthouse.py`, `tube_helix.py`, and `tube_gate.py`.
- **Fix:** Guard `pixel_count <= 0`, convert `_flash` decay to exponential `dt`-based attenuation, and wrap `_phase` modulo `1.0` / `2π`.

### L14. Pyrefly diagnostics on `aubio.digital_filter` and `tests/test_oneshot_hits.py` + missing `audio_energy` test coverage
- **Where:** `ledfx/effects/audio.py:1427, 1433`, `tests/test_oneshot_hits.py:23, 27, 28, 41`, `ledfx/api/audio_energy.py`.
- **Problem:** `tools/pyrefly_check.py --error-stale-baseline` reports `No attribute digital_filter in module aubio` in `audio.py:1427, 1433`, plus `implicit-any-lambda`, `Virtual._id`, and `VirtualConfig` diagnostics in `tests/test_oneshot_hits.py` (where `:41` also compares `(8, 3)` against `(1, 3)`, masking shape bugs via broadcasting). `ledfx/api/audio_energy.py` (`POST /api/audio/energy/reset`) also lacks dedicated endpoint test coverage.
- **Fix:** Type/ignore `aubio.digital_filter` cleanly in `audio.py`, fix annotations and full-shape `(8, 3)` assertions in `tests/test_oneshot_hits.py`, and add a dedicated `AudioEnergyResetEndpoint` test.

### L15. EQ `beat_min_freq >= 20` clamp, `BASS %` label overlap, `setGridPreset` active-device filter, and Blackout OFF `virtualsCache` sync
- **Where:** `ledfx_control/audio-eq.js:524, 656-663, 847-854, 1183-1195`.
- **Problem:** Dragging `beat_min_freq` does not clamp to `>= 20` when `beat_max_freq < 30`; `Math.max(zw, x1 - lx0) > 58` allows `BASS %` to overlap `BEAT`; `setGridPreset()` places all `getTubeDevices()` without filtering `getUsedActiveDevices(layoutEditingId)`, producing layout-conflict errors on Save; and Blackout OFF restores backend brightness without syncing `virtualsCache[id].effect.config.brightness`.
- **Fix:** Clamp `beat_min_freq >= 20` and check `(x1 - lx0) > 58`, filter `setGridPreset()` like `renderStageGrid()`, and update `virtualsCache` brightness on Blackout OFF.

### L16. Sequential slider/palette `PUT` loops, stale `Full Color` UI, dead DOM selectors, `ResizeObserver`, and single-variant Roman titles
- **Where:** `ledfx_control/performance.js:78-83, 151, 246-271, 406-421, 1007, 1409-1410, 1591-1598`, `ledfx_control/previews.js:100-109, 410-416, 533, 546, 683`, `ledfx_control/audio-eq.js:34-36, 433-451, 649`, `ledfx_control/scenes-virtuals.js:7-19, 250-277`.
- **Problem:** `applyPalette()`, `setSpeed()`, and `setZoneBrightness()` await per-virtual `api()` calls sequentially (and `setSpeed`/`setZoneBrightness` lack cancellation tokens); `Full Color` button styling stays stale after switching palettes/scenes; `#previewLiveBtn`/`#previewMeta`/`#stPal`/`#stVirt`/`#stMode` selectors are unused; `ResizeObserver` invalidates `specGeomKey` without calling `scheduleSpectrumDraw()`; `decodeVisPixels()` mis-decodes 3-pixel planar frames; `groupScenesByRoman()` strips trailing Roman numerals on 1-variant scenes; `renderTubeCanvas()` doesn't skip non-finite `[rr, cc]`.
- **Fix:** Use `Promise.all`, clear `deckFullColor`/`globalFullColor` on palette/scene switch, trigger `scheduleSpectrumDraw()` in `ResizeObserver`, fix `decodeVisPixels` planar detection, and keep full name when `variants.length === 1`.

### L17. Minor tube effect polish & `http_manager.py` async file read
- **Where:** `ledfx/effects/tube_echo.py:34`, `tube_tide.py:145, 345-384`, `tube_halo.py:169, 466-469`, `tube_beat_flash.py:192-193, 441-448`, `ledfx/http_manager.py:30-39, 92-108`.
- **Problem:** `_MAX_RIPPLES = 4` in `tube_echo` can clip slow overlapping ripples; `tube_tide` accent lacks attack hold; `tube_halo` zeros shimmer abruptly when disabled; `tube_beat_flash` `alternate_sides` sub-slot count lights `(n // 2) * flash_count` elements; initial `_last_*_time = 0.0` instead of `self._last_time - 10.0`; `control_no_cache_middleware` skips `HTTPException` responses and `dj_control` calls synchronous `read_text()` on the event loop.
- **Fix:** Bump `_MAX_RIPPLES`, hold accent target during attack, decay shimmer smoothly, wrap `HTTPException` in no-cache middleware if needed.

### L19. Remaining minor review polish (`84f8973..HEAD`)
- **Where:** `ledfx_control/scenes-virtuals.js:1170-1182`, `ledfx_control/audio-eq.js:795-803`, `ledfx_control/performance.js:271-278, 2783-2794`, `ledfx_control/hype-drop.js:1350-1380`, `ledfx/effects/tube_monolith_shadow.py:390-396`, `ledfx/effects/tube_base.py:79-103`, `ledfx/devices/dmx_usb.py:6, 70-86`, `ledfx/configuration/models.py:590`.
- **Problem:** `filterSeEnumOptions()` strips `'mids'` even if an unmigrated preset holds `val === 'mids'`; bottom half of BEAT handle dots in `#specCanvas` falls into `inBobStrip`; `#labFromActiveBtn` leaves `labSelectedIdx` and group/variant metadata stale; `clickPaletteGroupTile()` mutates active variant before `guardLock()` and collapses `Other Palettes` `<details>`; overlapping tri-slider handles can jam rightward drag; `tube_monolith_shadow` `bar_sweep` allows `t_prog` down to `-0.1` before modulo wrap; `TubeEffectBase._read_band_power()` lacks `np.nan_to_num`; `DmxUsbDevice.deactivate()` leaves `"dimmer"` at `255` and imports `override` from `typing` (3.12+) instead of `typing_extensions`.
- **Fix:** Address as small cleanups in a future polish pass.

### L21. Lazy-paused virtuals at boot (`EffectSetEvent` and `_reactivate_effect()`)
- **Where:** `ledfx/virtuals.py:335-341, 1014-1017, 1748-1753`.
- **Problem:** `Virtual.activate()` performs lazy effect activation without emitting `EffectSetEvent`, and `_reactivate_effect()` activates paused effects if `update_segments()` changes `pixel_count` while `self._active` is `False`.
- **Fix:** Emit `EffectSetEvent` on lazy activation in `Virtual.activate()`, and skip `self._active_effect.activate(self)` in `_reactivate_effect()` while `not self._active`.

### L22. Backup endpoint collision and `OSError` hardening
- **Where:** `ledfx/api/config.py:130-148, 474-541`.
- **Problem:** `backup_create` uses 1-second timestamp names without collision suffixing, ignores `store.save_now()` returning `False`, and doesn't clean up `.json.tmp` or catch `OSError`; `_list_backups`, `backup_download`, and `backup_delete` also lack `OSError` guards.
- **Fix:** Add collision suffixing, `.tmp` cleanup, and `try/except OSError` across backup file I/O.

### L25. Remaining minor dead `.lprev-card` listeners/CSS and 0-device canvas placeholder
- **Where:** `ledfx_control/control.css:484-485, 1876-1887, 2166-2173`, `ledfx_control/previews.js:295, 401-415, 606-633, 842-845`.
- **Problem:** Removed `.lprev-card` `[data-deck-out]`/`spd`/`sns` inputs left dead listeners and CSS; `renderTubeCanvas()` stays on `'Loading devices…'` when connected with 0 devices. *(Fixed `.pack-range-row` mobile media query, `blinderFadeMs` `Number.isFinite` guard, dead `data-hit-bloom-color` handler, sibling `[data-burst-group]` sync, and `Z` hotkey gating.)*
- **Fix:** Prune remaining dead `.lprev-card` listeners/CSS and show `'No devices'` when connected with 0 devices.

### L28. Frontend minor polish from deep bug hunt (`00ad59c9`)
- **Where:** `ledfx_control/core.js:977-989, 1122-1123`, `ledfx_control/scenes-virtuals.js:166-176`, `ledfx_control/scene-designer.js:1393-1416`, `ledfx_control/previews.js:1246-1253`, `ledfx_control/palettes.js:439-448, 720-724, 1214-1237`, `ledfx_control/performance.js:293-331, 621-630`, `ledfx_control/palette-lab.js:1041-1052`, `ledfx_control/hype-drop.js:4-56`, `ledfx_control/audio-eq.js:114, 1821-1840`, `ledfx_control/dmx.js:778-789, 908-922`, `ledfx-control.html:921`, `ledfx_control/control.css:1612-1662`.
- **Problem:** Layout conflict tooltip prints `"undefined"` (`inOther.layoutName`); `moveLayoutOrder()` swaps against hidden parent templates; `getActiveSceneForScope()` returns stale `lastDeckScene` without `isSceneLiveActive()`; `loadDesignerScene()` doesn't update `#sdLayoutPills`; `drawLayoutPreview()` uses stale `visFrames` for offline tubes; global parametric applies & `#plabApplyBtn` desync per-deck `paramBaseHueByZone`; `hypeState` loader omits `autoBreakdown`/`autoDrop`; `#autoBpmBtn` doesn't cancel `_bpmSyncT`; Color/Parametric palettes sharing a `group` name collide; `#hdrGatePill`/`#bassGateActiveBadge` stay stale when audio is idle; `1×N`/`2×5`/`#arrRows` don't refresh `#virtStageGrid`; `#peakIsolSlider` `value="0.4"` misaligns with `step="0.03"`; undefined `var(--acc)` in Genre Pack CSS; deleting DMX fixture/template while open in Edit drawer leaves stale state.
- **Fix:** Address as small cleanups in a frontend polish pass.

### L29. Backend Scene Preview, ConfigStore, DMX & Effects minor polish (`00ad59c9`)
- **Where:** `ledfx/api/scene_preview.py:60-207, 482-488`, `ledfx/configuration/store.py:191-335`, `ledfx/dmx_universe.py:22-23`, `ledfx/effects/tube_interference.py:406-424`, `ledfx/effects/tube_beat_flash.py:588-597`, `ledfx/effects/tube_kick_strobe.py:17-22`, `ledfx/effects/tube_band_play.py:13-82`.
- **Problem:** `_SyntheticAudioData` lacks `pitch()`/`_config` (breaks `pitchSpectrum`/`keybeat2d`/`vumeter` previews) and `_handle()` crashes on `NaN`/`Inf` params; `ConfigStore.load(save_on_repair=False)` still writes backups/quarantine logs/defaults; `DmxUniverseManager._clamp_u8()` crashes on `NaN`/`Inf`; `TubeInterference` ducks brightness 35% on beats at `pulse_brightness=0`; `TubeBeatFlash` caps 1-segment flashes at 15%; unhidden dead inherited sliders in `TubeKickStrobe` (+ `pc=0` shape), `TubeBandPlay`, and simpler tube effects.
- **Fix:** Add `pitch()`/`_config` + finiteness validation, skip disk writes when `save_on_repair=False`, guard `math.isfinite` in `_clamp_u8`, gate `crest_flare` on `p_bri`, return `np.ones(1)` for `segs <= 1`, and hide unused inherited sliders via `HIDDEN_KEYS`.

### L30. Audio, Melbank & Server lifecycle minor edge cases (Hold for `upstream-sync` / tubes)
- **Where:** `ledfx/effects/audio.py:1765-1776, 1934-1948, 2268-2348`, `ledfx/effects/melbank.py:409-433`, `ledfx/effects/math.py:172-174`, `ledfx/core.py:321, 525-528, 655-662`, `ledfx/scenes.py:126-146`.
- **Problem:** `beat_timer` gate floors delays `< 1.5 s` and slams closed on hop #1 after reset; resizing `beat_power_history`/`_iir_kick_history` drops newest samples instead of oldest; `ExpFilter.update()` aliases `filter_banks` on frame 1; `pystray` Quit passes `Icon` as `exit_code`; `Ctrl+C` during API shutdown spawns duplicate `async_stop()`; `cleanup_effects` registered twice on first boot; `Scenes._pending` timers uncancelled on shutdown.
- **Fix:** Address alongside `upstream-sync` merge.

### L26. Upstream-sync Waves 1–4 remaining minor polish & fork interactions
- **Where:** `ledfx/effects/random_flash.py:68-71`, `ledfx/effects/temporal.py:61-65`, `ledfx/effects/audio.py:1516-1526, 1766-1771, 2738-2788`, `ledfx/effects/melbank.py:584-605, 622`, `ledfx/dmx_universe.py:94-108`, `openapi/ledfx-v2.json`.
- **Problem:**
  - `RandomFlashEffect` inherits `TemporalEffect`, which overrides `steps_passed` to always return `1.0`, making `(1 - self.probability_per_run) ** self.steps_passed` a no-op under `TemporalEffect`.
  - Under `normalization="pcen"`, `Melbank.__call__()` takes `max(pcen, gain_path)`, so `_update_energy_envelope()` in `energy` Breakdown Gate mode can see PCEN-equalized band ratios (~0.5) during quiet breakdowns before `mel_gain` decays.
  - `DmxUniverseManager.stop()` is not called during `LedFxCore.async_stop()`, so on very fast exit the `dmx-universe-sender` daemon thread can terminate before transmitting the final zeroed DMX frame over serial.
  - Minor cleanups: `tempo_methods()` caches a mutable `list[str]` (should return `tuple[str, ...]`); `AudioAnalysisSource.__init__` runs `initialise_analysis()` twice on startup; unquoted `aubio.drums`/`aubio.pvoc` class annotations assume `aubio >= 0.6.0`; `GRAPH_BROADCAST_MIN_INTERVAL = 0.0` leaves the rate-limit branch in `send_melbank_event()` inactive unless overridden; `openapi/ledfx-v2.json` needs regeneration when syncing v2 schemas (including `EffectConfig_real_strobe-*`).
- **Fix:** Address as follow-up polish (or during Wave 5 / OpenAPI v2 refresh).

### L27. Upstream-sync Wave 5a minor polish
- **Where:** `ledfx/api/config.py:656-664`, `ledfx/api/audio_devices.py:75-78`, `ledfx/effects/audio.py:275-286`.
- **Problem:** `ConfigEndpoint` and `AudioDevicesEndpoint` call `AudioInputSource.input_devices()` followed by `AudioInputSource.input_id(index)` (which re-queries PortAudio a second time); `AudioInputSource.refresh_device_list()`'s 10 s `_activating` wait loop does not break early during shutdown.
- **Fix:** Pass the already-fetched device dict to a helper for `input_id`, and allow `refresh_device_list()` to abort early when shutting down.

## Open (Upstream / Core Codebase)

Remaining open findings from the full-codebase review (`28ad9d51`, excluding items already fixed in `da1af616`):

### High
- **Unsynchronized `Virtual` fallback state** — `ledfx/virtuals.py:515-581,832-835` — `fallback_fire_set()` and `set_fallback()`/`fallback_clear()` run outside `self.lock`, racing with `set_effect(..., fallback=...)`.
- **WASAPI multi-channel loopback fed to 1-channel `Resampler`** — `ledfx/effects/audio.py:801-815,1030-1089` — Loopback leaves `channels=None` (multi-channel) and passes flattened samples to a 1-channel `Resampler`.
- **`PlaylistManager` unsynchronized across `await self._task`** — `ledfx/playlists.py:384-608,677-717` — Concurrent `start()`/`next()`/`prev()` calls can spawn multiple concurrent `_runner` tasks.
- **`LifxDevice` `activate()`/`deactivate()` async race & leaked connections** — `ledfx/devices/lifx.py:375-536,643-678` — `_create_animator()` / `_async_connect()` do not re-check `self._active` after `await`ing I/O.
- **`OpenRGB` leaks TCP connections on `deactivate()` and blocks event loop** — `ledfx/devices/openrgb.py:81-88,122-150` — `OpenRGBClient(...)` blocks the loop, `deactivate()` never closes `openrgb_device`, and `flush()` calls `activate()` synchronously on `AttributeError`.
- **`Nanoleaf` blocks event loop (some requests without timeouts) and activates on `config_updated()`** — `ledfx/devices/nanoleaf.py:75-80,116-147,203-293` — Synchronous `requests.*` and `socket.gethostbyname` run on the event loop; `write_tcp()` doesn't catch `requests.ConnectionError`/`RequestException`.
- **`TwinklySquares` `flush()`/`deactivate()` unlocked race & unhandled exceptions** — `ledfx/devices/twinkly_squares.py:40-68,120-125` — `deactivate()` sets `self.ctrl = None` unlocked and calls `set_mode("movie")` without `try/except`.
- **`MQTT_HASS` never disconnects & duplicates listeners on reconnect** — `ledfx/integrations/mqtt_hass.py:149-225,754-767` — Defines `on_disconnect()` instead of overriding `disconnect()`, never calls `loop_stop()`/`disconnect()`, and appends 6 listeners per reconnect.
- **`MQTT` never stores `self._client` and never disconnects** — `ledfx/integrations/mqtt.py:55,112-121` — Local `client = mqtt.Client()` leaks the paho thread on shutdown.
- **Blocking HTTP download in `NowPlayingService.set_artwork_url()`** — `ledfx/nowplaying/service.py:247,834-894` — Calls synchronous `safe_urlopen()` directly on the calling thread.
- **WinRT `SMTCNowPlayingProvider` callbacks can hit a closed loop** — `ledfx/nowplaying/providers/smtc.py:44-58,97-109` — `stop()` doesn't clear `self._loop`, causing `RuntimeError: Event loop is closed`.
- **`LogWebsocket.handle()` can hang on `await self._sender_task` & races across connections** — `ledfx/api/log.py:28,141-193` — Shared instance across requests; `finally:` awaits `_sender_task` without cancelling it.

### Medium
- **`assets.py` unlocked in-place `.asset_metadata_cache.json` writes & non-atomic Windows rename** — `ledfx/assets.py:119-135,396-401`.
- **`Scenes.create()` collides on generated IDs** — `ledfx/scenes.py:117` *(DummyEffect crash fixed)*.
- **`Scenes.deactivate()` clears effects on virtuals marked `action="ignore"`** — `ledfx/scenes.py:286-288`.
- **`PlaylistManager._advance_index()` bugs on 1-item playlists, pause timing, and empty `_order` `ZeroDivisionError`** — `ledfx/playlists.py:291,691-717`.
- **`SilenceSceneController` retry loop, `_operation` clobber, and unlocked shared flags** — `ledfx/silence_scene.py:224-234,448-457,616-630`.
- **Missing `OUTPUT_KEYS` / `config_updated()` runtime handling** — `ledfx/devices/adalight.py:41-56`, `openrgb.py:63-65`, `zengge.py:31-43`.
- **Unclipped pixel integer wraparound / channel bleed** — `ledfx/devices/lifx.py:57-99`, `rpi_ws281x.py:129-140`.
- **`Govee.activate()` blocks event loop and `flush()` uses `udp_server` unlocked** — `ledfx/devices/govee.py:114-160`.
- **`SocketSingleton.__init__` mutates `ref_count` outside `_lock`** — `ledfx/devices/utils/socket_singleton.py:26-47`.
- **`Integration.deactivate()` doesn't await `disconnect()`; `MQTT` logs plaintext password; `MQTT`/`MQTT_HASS` miss `rc == 0` and payload guards; `QLC` leaks listeners & fails on `CLOSE` frames** — `ledfx/integrations/__init__.py:55-59`, `mqtt.py:58,64-88`, `mqtt_hass.py:153-500`, `qlc.py:75-85,344-368`.
- **`AlbumArtResolver._resolve` `finally` clobbers newer task; `MusicBrainzArtProvider` unbounded `resp.read()` & per-request `ClientSession`** — `ledfx/nowplaying/album_art/resolver.py:66-85,146-147`, `musicbrainz.py:567-612`.

### Low
- **`ConfigStore.save_now()` / `flush_sync()` increment `_seq` and call `serialise()` unlocked; `replace()` doesn't reset `unreadable`** — `ledfx/configuration/store.py:234-278,344-359`.
- **`SilenceSceneController` synchronous `fsync` on event loop** — `ledfx/silence_scene.py:555-586`.
- **`smooth()` clamps kernel radius to roughly half the intended width** — `ledfx/effects/__init__.py:239-240`.
- **`RPI_WS281X` lacks synchronization between `config_updated()` and `flush()`** — `ledfx/devices/rpi_ws281x.py:78-86`.
- **`MQTT` / `MQTT_HASS` call `username_pw_set("", "")` when `username` defaults to `""`** — `ledfx/integrations/mqtt.py:117-118`, `mqtt_hass.py:764-765`.

## Fixed
- **UI Quick Wins & Hit/Hue Polish (`L24`, partial `L25`):**
  - **`ledfx_control/control.css`, `ledfx_control/hits.js`, `ledfx_control/palettes.js`, `ledfx_control/previews.js`, `ledfx_control/core.js`, `ledfx_control/scene-designer.js`, `ledfx-control.html`:** Removed border/padding around `.hit-burst-color`; hid duplicate `.lprev-hits-top` and `#hits` when `enabled.length <= 1` (keeping `#masterHitsBar` as the single Hit bar targeting the sole layout); added `Copy FX` / `Paste FX` (with Shift+click matching-keys-only paste) to Scene Designer virtual cards; clamped `#palHueSlider`, `[data-pal-hue-slider]`, and `#plabTestHue` to `max="359"` (`L24`); renamed mobile `.pack-slider-row` → `.pack-range-row`, synced sibling `[data-burst-group]` pickers via `syncAllHitBurstPickers()`, guarded `blinderFadeMs` with `Number.isFinite()`, removed dead `data-hit-bloom-color` listener, and stopped Main/single-layout hotkeys from falling through to hidden `#hits` (`L25`).
- **Defensive Backend Hardening (`L13`, `L23`, Upstream `Virtual`/`Scenes` fixes):**
  - **`ledfx/virtuals.py`:** Moved `frame_transitions`, `frequency_range`, `clear_melbank_freq_props()`, and `set_init()` inside `with self.lock:` in `Virtual.replace_config()` (and locked target virtuals in `_share_transition()`); fixed `Virtuals._apply_active()` rollback to recreate `old_effect` via `set_effect()` instead of assigning a deactivated effect; allowed `{}` default configs in `_set_active()`.
  - **`ledfx/effects/melbank.py`, `ledfx/effects/audio.py`, `ledfx/effects/scan_multi.py`:** Guarded `math.isfinite(peak)` and `volume() is None` in `Melbanks`, moved `drop_now()`/`_last_graph_emit` inside `self._lock`, sanitized all `GraphUpdateEvent` floats & `mel_filtered` against `NaN`/`Inf` (`L13`, `L23`); fixed `detected_bpm()` `NaN` confidence bypass (`not (conf >= 0.12)`) (`L13`); re-applied `alternate` parity on live `enable_*` toggles and dropped unused per-hop fields in `scan_multi.py` (`L23`).
  - **`ledfx/scenes.py`:** Skipped `DummyEffect` in `Scenes.create()` so saving a scene during fade-out doesn't crash.
- **Live-Critical Medium Bug Fixes (`M22`, `M24`–`M28`, `M30`, `M32`):**
  - **`ledfx/effects/oneshots/oneshot.py`, `ledfx/effects/tube_base.py`, `ledfx/virtuals.py`:** Guarded non-floating `seg` dtypes in `Flash.apply()` (`M22`); sanitized `NaN`/`Inf` in `TubeEffectBase._read_band_power()` & `audio_data_updated()` and held `virtual.lock` in `Virtuals.patch_effect()` in-place updates (`M30`).
  - **`ledfx_control/hype-drop.js`, `ledfx_control/performance.js`:** Guarded `#hypeSlider`/`.hype-snap` with `guardLock()`, stopped `syncHypeUI(false)` from overwriting manual `S.int`, skipped brightness overrides for `deckOutMode` virtuals during All-Zones `applyHypeBatch()`, and gated `autoDropFlash` against `blackoutOn`, blacked-out decks, and active Hold overlays (`M25`); confirmed `Palette Punch`/`Hold Strobe` resolve per-deck palettes via `resolveZoneResolvedPalette()` (`M24`); synced `.lprev-card` brightness slider in `setZoneBrightness()` (`M27`); guarded `curPalette`/`#stPal` updates and stopped disabled/deleted layout deck cyclers (`M32`); gated `Z`/`X`/`C`/`V` hotkeys on visible `#pane-main`/`#deckGridMain` and `!isContentEditable` (`M28`).
  - **`ledfx_control/scenes-virtuals.js`, `ledfx_control/previews.js`, `ledfx_control/audio-eq.js`, `ledfx-control.html`:** Captured `targetDeck` before `tryQueueDropScene()`, deferred active scene state/DOM updates until `PUT /api/scenes` succeeds, guarded HUD/Scene Editor updates on `targetDeck === activeDeckId`, cleared `deckOutMode` on scene load, and synced `renderSceneEditor('')`/`syncDropQueueUI()` on empty `renderScenes()` and `multiGrid` rebuilds (`M26`, `M27`); deferred `dirtyEqKeys`/`dirtyMelbanksKeys` clearing until `PUT /api/config` succeeds (`M32`); gated `1`–`9` hotkeys on visible `#pane-main`/`#deckGridMain`/`#mainScenesSec` and `!isContentEditable` (`M28`); bumped `?v=` cache-busters.
- **Code Review Fixes (`0989d72a..8a998616`, High & Medium):**
  - **`ledfx/configuration/store.py`, `ledfx/api/config.py`:** Extended `backup_config_file()` / `ConfigStore.backup()` to preserve split portable domain files in `backups/safety_*` and back up corrupt domain files directly; fixed `_sync_virtual_segments()` to compare against `live_v.segments`; added strict `TypeAdapter`/`DmxConfig` validation, SafeMode `read_only` checks, and `save_now()` rollback to domain `file_import`; added `ConfigStore.cancel_pending_saves()` and `save_on_repair=False` for `_hot_reload_from_disk()`, plus DMX universe runtime reconfiguration on full import/reload.
  - **`ledfx/configuration/models.py`, `ledfx/api/palettes.py`, `ledfx/api/live_settings.py`:** Rejected `NaN`/`Infinity` via `allow_inf_nan=False` and `math.isfinite()` in `ParametricSlot`, `ColorPalette`, `PalettesEndpoint`, and `LiveSettingsEndpoint.hitSettings`, and required strict booleans in `hitSync`.
  - **`ledfx/effects/audio.py`, `ledfx/effects/scan_multi.py`, `ledfx/effects/tube_twinkle.py`, `ledfx/effects/tube_break_relay.py`:** Included un-normalized full-band bass (`b_mean * procs[-1].mel_gain.value`) in `has_raw_bass`/`_bass_energy_raw` (fixing `test_groove_breakdown_gate_bass_share_and_flash_scale`) and adapted `_energy_long` slowly in the `0.35..0.55` ratio band so quieter mixes don't lock the Groove Gate closed; clipped `ScanMultiAudioEffect` `_trail_buffer`/`pixels` to `[0, 255]`; guarded `TubeTwinkleEffect._ring_positions()` for `segs <= 1` and hid unused `mirror`; fixed `TubeBreakRelayEffect._outer_tubes(6)` when `mirror=False` and gated kick hits on `vol_beat` instead of full-spectrum `onset()`.
  - **`ledfx_control/core.js`, `ledfx_control/scenes-virtuals.js`, `ledfx_control/scene-designer.js`:** Implemented `sceneIdsForLayout()` so deleting/suggesting scene variants stays scoped to the active layout; cleaned up Scene Designer state & refreshed scenes even if a sibling rename fails; wrapped `#connectBtn` click listener so `PointerEvent` isn't passed as `silent`; added `loadAudioConfig()` and `renderDmxVirtuals()` to `refreshAfterConfigReload()`.
  - **`ledfx_control/performance.js`, `ledfx_control/hype-drop.js`, `ledfx-control.html`:** Fixed `setLabSubtab('parametric')` on Move/Clone to Parametric; called `cancelActiveHits()` before re-rendering hit strips and cleaned up orphaned hold/snapshot/DMX/Hit-Scene state; exposed `fireQueuedScene()` and skipped `baseVirt` restore when a queued scene fires on Build Up; replaced dead `hypeLevel` reads in `readHitSpeed()`/`#macroSaveBtn` with `getHypeMappedPcts(hypeState.hype)` and passed zone to `readHitBri()`; scoped `startHitSceneHold`/`endHitSceneHold` per layout/Master; updated Live Settings color pickers in-place on `input` (re-rendering on `change`); rotated parametric `slots` in `rotatePaletteBands()`; synced deck palettes & Base Hue on quiet/global applies and `#plabApplyBtn`; fixed `plabSelectedIdx` deletion & added Move overwrite confirmations; and fixed `applyLiveHitSettings()` one-time migration & authoritative server sync (`?v=sd70/sd57/sd92/sd61`).
- **Code Review Fixes (`a1e24428..5d53bfba`, `H22`–`H25`, `M38`–`M44`, `L20`):**
  - **`ledfx/api/live_settings.py`, `tests/test_live_settings.py`:** Fixed `PUT`/`POST /api/live_settings` calling non-existent `ConfigStore.save()` → `request_save()`, and switched the test mock to `MagicMock(spec=ConfigStore)` (`H22`).
  - **`ledfx/configuration/models.py`, `ledfx/effects/audio.py`:** Validated `AudioInputConfig.fft_size` (power of 2 in `512..16384` and `>= hop_size`) with rollback/reactivation in `AudioInputSource.update_config()` (`H23`), synchronized `_iir_kick_history`/`_iir_kick_peak`/`_bass_env_*` under `_get_energy_lock()` (`H24`), removed `beat_timer` double-delay counting (`M39`), guarded `freq_power()` reads with `melbanks._lock` + atomic `_band_weight_pack` (`M40`), sanitized `Inf` PCM samples + reset poisoned IIR biquads (`M41`), annotated `_on_pipeline_config_updated(old_config: AudioConfig | None)` (`M44`), and widened `_ensure_iir_kick_filters()` bounds to match `AudioAnalysisConfig` (`L20`).
  - **`ledfx/virtuals.py`:** Removed the `0.001` floor on `rem` in audio-synced `thread_function()` wakeup (`L20`).
  - **`ledfx_control/performance.js`, `ledfx_control/scenes-virtuals.js`, `ledfx_control/previews.js`, `ledfx_control/audio-eq.js`, `ledfx_control/control.css`, `ledfx-control.html`:** Cancelled pending `paletteHueTimers` in `applyPalette()`, preserved `{ base, deg }` across `Keep Palette` scene switches, reset Hue Shift state on `Keep Palette` OFF scene switches + re-synced after `loadVirtuals()`, and synced `#palHueSlider`/`#keepPaletteBtn` on deck tab switches (`H25`); fixed `hexToHsl()` `0..100` saturation/lightness scale in `buildPaletteHueTrackGradient()` & `shiftHexHue()` (`M42`); flipped the 4 inverted slider endpoint hints (`warmup_speed`, `cooldown_speed`, `release_speed`, `sag_recovery`), clamped `[min, max]` *after* `roundSliderRaw()`, and formatted `unit-s` (`span <= 2`) to 2 decimals (`M43`); respected `mainTargetZone` and `guardLock()` in Hue Shift, dimmed/disabled Gate Sputter/Sparks buttons when the gate is OFF, added custom `fft_size` fallback option, fixed `dB` label capitalization, added `aria-label="Hue Shift"`, and bumped asset `?v=` query strings (`L20`).
  - **`tests/test_audio_eq.py`, `tests/test_iir_kick_and_gate.py`:** Updated `test_four_band_unified_cutoffs_and_mids_split` for fractional boundary-bar weights + `mean`/`rms`/`punch` + `fft_size` validation (`M38`), typed `_callbacks` (`M44`), and added regression tests for `beat_timer` single-delay and `Inf` PCM IIR recovery.
- **Code Review Fixes (`84f8973..HEAD`, `#1`–`#9`):**
  - **`ledfx_control/audio-eq.js`:** Fixed `ReferenceError: midMax is not defined` and restored all 7 handle tooltip entries (`BEAT Min/Max`, `BASS Min/Max`, `LO-MID Max`, `HI-MID Max`, `HIGH Max`) on `#specCanvas` hover/drag (`#1`).
  - **`ledfx/effects/audio.py`:** Guarded `volume_beat_now()` against AGC-amplified low-end bleed during breakdowns (`_energy_state == "breakdown"` with low raw bass) and honored active Beat Gate (`beat_only` / `beat_and_bass`) in `volume_beat_now()` (`#2`).
  - **`ledfx/api/device.py`, `ledfx/devices/wled.py`:** Scoped `device.activate()` skip in `POST /api/devices/{id}` strictly to failed WLED `probe_and_connect()` so non-WLED/Hue devices still reconnect cleanly (`#3`), and deactivated active WLED subdevices + emitted `DevicesUpdatedEvent` on probe failure (`#4`).
  - **`ledfx/api/palettes.py`, `ledfx/api/config.py`:** Rejected non-string/null palette `name` values instead of coercing `None` to `"None"`, and copied `reloaded.data.palettes` in `_hot_reload_from_disk()` (`#5`).
  - **`ledfx_control/hype-drop.js`, `ledfx_control/performance.js`, `ledfx_control/control.css`:** Fixed `startDrop()`/`endDrop()` async release race across Break transition (`#6`), prevented `loadPalettes()` vs `loadGenrePacks()`/`drawTubePreview()` from corrupting cycler pools and persisted `ledfx_pre_pack_pool` across reloads (`#7`), and lifted `.se-field:has(.se-dd.open)` / `.se-field-dim:has(.se-dd.open)` to `opacity: 1; z-index: 70` so opened conditional dropdowns never clip behind neighboring cards (`#8`).
  - **`ledfx/effects/audio.py`, `ledfx/effects/tube_beat_flash.py`:** Fixed Pyrefly `implicit-any-empty-container` on `freqs: list[int]` and all 6 Ruff `RUF046` unnecessary `int(round(...))` casts (`#9`).
- **Bass / Beat Gate Fix, Energy-Gate Modes & Spectrum Indicator (`M37`, `M23`):**
  - **`ledfx/effects/audio.py`, `ledfx/configuration/models.py`, `ledfx/api/utils.py`:** Removed the broken hardcoded `0.015` floor in `volume_beat_now()`, guarded `mel_gain`/`bass` with `math.isfinite()` (`M23`), added `beat_gate_mode` (`hybrid` | `energy` | `beat_timer`) with `_low_bass_since` envelope tracking so steady/rolling bass keeps the gate open, and expanded `beat_gate_target` to `off | bass_only | beat_only | beat_and_bass` (`M37`).
  - **`ledfx-control.html`, `ledfx_control/audio-eq.js`:** Removed the separate `Bass Gate ON/OFF` switch so the `Bass` and `Beat` Dampen buttons directly control gate state, added `Hybrid / Energy / Beat Timer` mode pills, and added a live amber hatched zone overlay + `GATE ACTIVE / GATE OPEN` pill directly on the spectrum canvas.
- **Main Tab Layout Clicks, Police Easter Egg, Break/Drop Restore, DMX Inactive Preview & Physical Tubes Status (`M33`–`M36`, `L18`):**
  - **`ledfx-control.html`, `ledfx_control/previews.js`, `ledfx_control/control.css`:** Moved `#mainZoneBar` outside hidden `#deckGridMain` so `CONTROL ZONE` is visible/clickable on Main, and made the full `.lprev-head` and preview `<canvas>` open that layout's deck tab (`M33`).
  - **`ledfx_control/performance.js`, `ledfx_control/previews.js`:** Gated Police / Acid 303 easter eggs in `applyPalette()` on `opts?.userClick === true` so `Keep Palette` scene switches, macros, and shifts no longer trigger them (`L18`).
  - **`ledfx_control/hype-drop.js`:** Serialized Break/Drop in-flight operations and restores (`breakDropRestoreInFlight`), preserved pre-Break snapshots across mixed Break-Scene ↔ Drop-Boost and Break-Patch ↔ Drop-Scene transitions, added `window` `pointerup`/`blur` release listeners for Drop, and synced sliders after restore (`M34`).
  - **`ledfx/devices/dmx_usb.py`, `ledfx_control/previews.js`:** Overrode `DmxUsbDevice.deactivate()` to zero DMX universe channels on stop, and gated DMX spotlight preview frames on `!!virt.active` (`M35`).
  - **`ledfx/devices/wled.py`, `ledfx_control/scenes-virtuals.js`, `ledfx_control/audio-eq.js`:** Initialized `WLEDDevice._online = False` and required `self._destination is not None` in `is_online()`, and added `Connecting...` loading states + true online/offline result toasts to all Connect/Reconnect buttons (`M36`).
- **Melbanks Thread-Safety, Reconciliation, Tube Overlay Blending & DJ Controller UI (`#1`–`#12` review fixes):**
  - **`ledfx/effects/melbank.py`, `ledfx/effects/audio.py`, `ledfx/configuration/models.py`, `tests/test_melbank_low_res.py`:** Synchronized `Melbanks.update_config()`, `__call__()`, and `send_melbank_event()` with `threading.RLock()` and atomic local swaps (fixing live `bark`/`samples` `IndexError`/`ValueError` races), reconciled `melbank_collection` on live `max_frequencies`/`min_frequency` updates, synchronized `AudioReactiveEffect.clear_melbank_freq_props()` + `melbank()` under `_melbank_cache_lock` (and cleared `_transition_effect`), removed `assert max_freq_2 >= freq` and guarded `< 3` melbanks in `_update_melbank_freq_indexes()`, and set `MelbanksConfig.samples >= 1`.
  - **`ledfx/effects/tube_beat_flash.py`, `ledfx/effects/tube_echo.py`, `ledfx/effects/tube_tide.py`:** Scaled overlay blend weights by `*_brightness` and skipped disabled (`<= 0.0`) overlays so triggers at `0.0` brightness no longer punch black holes into underlying layers.
  - **`ledfx_control/audio-eq.js`, `ledfx_control/performance.js`, `ledfx_control/scenes-virtuals.js`, `ledfx_control/core.js`, `ledfx-control.html`:** Cleared stale `specFreqs`/`specPeaks` on scale/bin switches and mismatched frame lengths, added `if(!draft) return;` in `wireEffectFields()` debounced `send()`, normalized `#rgb` and `rgb()`/`rgba()` stops in `toGradientString()`, debounced live `Full Color` drag inputs without clearing `multiPreviewKey`, serialized `loadSchema()` before `loadScenes()` on connect/reconnect, and added `<option value="scott">Scott</option>` (`?v=sd19`).
- **Fork / DJ Controller, Tube Effects & Audio:**
  - **`H12`–`H21` (`ledfx/effects/audio.py`, `ledfx/virtuals.py`, `ledfx_control/performance.js`, `ledfx_control/scenes-virtuals.js`, `ledfx_control/hype-drop.js`):** Guarded `None` volume in `detected_bpm()` (`H12`); synchronized `_update_energy_envelope()`, `reset_energy_envelope()`, `energy_state()`, `drop_now()`, and `bass_ratio()` with `_energy_lock` (`H13`); copied `seg` in `Virtual._flush_simple_segments()` `copy` mode when `_oneshots` is active, checked `oneshot.active` across flush paths, and locked `Virtuals.clear_oneshots()` and `Virtual.force_frame()` with `float64` pixels (`H14`); captured Hold-to-FX zone/targets on `hitDown()`, normalized `zoneHoldSet` keys across cards/main/keyboard holds, and cancelled holds on `#tabs` switches (`H15`); guarded `Hold Strobe` `PUT` clear on `zoneHoldSet(...).size === 0` so active `Hold Blackout`/`Hold Blinder` overlays remain (`H16`); synced `virtualsCache[id].effect.config` on slider/hold `PUT`s (`H17`); isolated global Palette/Scene Cycler JS state from Deck tab DOM overwrites and passed explicit global scope (`H18`); passed `{ forceNow: true }` from Scene Cyclers and called `clearDropQueue()` when toggling `Cue on Drop` OFF (`H19`); prioritized `boolean`/`enum`/`number`/`integer` schema checks before `isColor` in `buildEffectFieldsHtml()` (`H20`); and cleared `sceneDraftVirtuals`/`sceneReplacedVirtuals` in all early-return paths of `renderSceneEditor()`, including empty scenes (`H21`).
  - **`M3`, `M7`, `M19`, `L1`, `L2`, `L12` (`ledfx/scenes.py`, `ledfx/api/scenes.py`, `ledfx/api/device.py`, `ledfx/core.py`, `ledfx/effects/tube_kick_strobe.py`, `ledfx-control.html`, `ledfx_control/*`):** Tracked `active_scene_id` on `Scenes.activate()` and exposed it on `GET /api/scenes` (`M3`); hid unused `TubeKickStrobeEffect` inherited keys via `HIDDEN_KEYS` (`M7`); required `virt?.active` in `getTubePixelsFromVirtuals` and added `mapping === 'copy'` handling in both tube/layout previews (`M19`); returned `online` from `POST /api/devices/{id}` and surfaced offline status in UI (`L1`); re-armed `resolve_address()` for offline `_requested` devices when `auto_reconnect_devices` is re-enabled (`L2`); removed duplicate `#mainZoneBar`, defined `--warn`, fixed per-deck `Rotate Colors` fallback to deck scene colors, pruned deleted `hiddenScenes`, and preserved `sceneDraftVirtuals` on `.cyc-pick` clicks (`L12`).
  - **`H2`, `H3`, `H4` (`ledfx/api/layouts.py`, `tests/test_layouts.py`):** Added `SafeMode` (`ensure_writable()`) and non-blocking `request_save()` across `POST`/`PUT`/`DELETE`, defaulted `snapshot=False` when updating an existing layout by `id`, and added rollback in `PUT` on partial virtual failures.
  - **`H8`, `H9`, `H10`, `H11` (`ledfx_control/scenes-virtuals.js`, `ledfx_control/performance.js`):** Preserved `sceneDraftVirtuals` across virtual cloning (`H8`); cleared `activePalettePatch` on save and patched color inputs in-place on `applyPalette()` (`H9`); preserved `stop`/`forceblack`/`ignore` virtual entries in Scene Studio (`H10`); added per-scope monotonic tokens in `activateScene()` and avoided overwriting global `lastScene` on deck-card clicks (`H11`, completing `L6`).
  - **`H1` (`ledfx/effects/audio.py`):** `AudioAnalysisSource.update_config()` now only runs `initialise_analysis()` when FFT/sample-rate/tempo/onset/pitch method settings change (keeping BPM/tempo intact on EQ/gain/beat-range edits), swaps `freq_mel_indexes` atomically, and guards `bar_oscillator()` against `beat_period <= 0`.
  - **`M5` (`ledfx/effects/tube_base.py`):** Added `TubeEffectBase.config_updated()` delegating to `GradientEffect.config_updated()` (fixing live palette/gradient updates across all 14 tube effects while preserving `Effect.mirror` tube-to-tube symmetry).
  - **`M8` (`ledfx/effects/audio.py`, `tests/test_audio_eq.py`):** `_build_eq_curve()` now uses resampled `MIC_RATE` (`30000`) instead of `config.mic_rate` (`44100`).
  - **`H5`, `H6`, `H7`, `M13`/`L7`, `M14`, `M15`, `M16`, `M17`, `M18` (`ledfx_control/*`):** Keyed momentary hit state/tokens per zone+hit and restored `active: false` virtuals cleanly (`H5`); switched EQ/Melbanks config saves to partial dirty-key patches synced with `setSensitivity()` (`H6`); clamped spectrum `BEAT Min <= 5000` and `HIGH Max >= 10000` (`H7`); added Blackout persistence, per-virtual brightness snapshots, Whiteout reconciliation, `activateScene()` re-application, and per-deck `toggleDeckOutMode()` busy locks (`M13`/`L7`/`M14`); synced Layout tab Scene Cycler controls with `deckSceneCycleState` and layout/hidden filters (`M15`); scoped `audio.min_volume` updates to global `All`, expanded `inferSceneCtlPct()` keys, cleared `dblclick` debounce timers, and wired deck card `dblclick` (`M16`); hydrated deck slider state across `multiGrid` rebuilds and avoided resetting `multiPreviewKey` on tab switches (`M17`); stopped `#stBpmInput`/`#autoBpmBtn` keydown bubbling to `#stBpmBox` and clamped `tapBpm()` (`M18`).
  - **(Previously `L6`, partial):** `activateScene()` (`ledfx_control/scenes-virtuals.js:109`) now `await`s `loadVirtuals()` (remaining superseded-call race moved to `H11`).
  - **(Previously `M4`, not a preview bug):** Re-verified `BlinkerL`/`BlinkerR` (`config/config.json:3984-4027`) against `remap` (`rows=18`, 12 cols, `config/config.json:1716-1770`) and `PixelsEffect` (`ledfx/effects/pixels.py:75-82`): `PixelsEffect` steps `pixels: 18` at a time (`18 % 12 = 6`), physically splitting `WLEDBB01`/`WLEDBB04` columns `4..7` between sides `0..1` and `2..3` in the virtual output rather than mis-reconstructing frames in `previews.js:533-589` (real preview issues moved to `M19`).
  - **Update Scene** no longer uses destructive `snapshot: true` when updating an existing scene: it now preserves `ignore`/`stop`/`forceblack` actions and only updates the scene's tracked active virtuals.
  - Virtual toggle threw `e.currentTarget is null` after `await` (captured the element first).
  - API errors showed `200 OK` instead of the real reason (`payload.reason` now read).
  - UI did not show disconnects / did not re-sync after reconnect.
  - Top status bar and palette strip did not follow scene changes.
  - Scene preview strip drew empty virtuals and missed colors stored under non-`gradient` keys.
- **Core / Devices / Audio (`da1af616` & follow-up):**
  - `Events` (`ledfx/events.py`): protected `_listeners` with `RLock` and guarded `loop.is_closed()` in `fire_event()`.
  - `Virtual` & `Effect` (`ledfx/virtuals.py`, `ledfx/effects/__init__.py`): moved `EffectSetEvent`, `EffectClearedEvent`, and `EffectUpdatedEvent` emission outside `self.lock`.
  - `AudioInputSource` / `AudioAnalysisSource` / `AudioReactiveEffect` (`ledfx/effects/audio.py`, `ledfx/effects/melbank.py`, `ledfx/events.py`, `ledfx_control/audio-eq.js`): closed leaked `_stream` on failed `open_audio_stream()`, synchronized `check_and_deactivate()` timer state under `self.lock`, guarded empty slices in `freq_power()`, clamped `_selected_melbank` fallback, replaced `@cache` on `melbank()` with a lock-protected cache returning copies, reset `_autogain_env`/`_auto_scale` per instance (`L10`), and exposed live `agc_gain`/`mel_gain`/`volume` telemetry to `#agcReadout`.
  - `HttpServer` & `LedFxCore` (`ledfx/http_manager.py`, `ledfx/core.py`): initialized `HttpServer.runner = None`, made `handle_start_error()` async + re-raise to abort `async_start()`, added `_stopping` re-entrancy guard in `stop()`/`async_stop()`, cleaned up `RollingQueueHandler` and `loop.close()` on exit, and handled second `KeyboardInterrupt` during shutdown.
  - Cross-thread calls from `SendspinAudioThread` into `NowPlayingService` and main event loop marshaled via `call_soon_threadsafe`.
  - `AudioInputSource._callbacks` mutation/iteration protected with `self.lock`; read-only audio buffers copied before NaN cleanup.
  - `Melbank` filterbank `coeffs` and `mel_gain` clamped to prevent division-by-zero `NaN` latching.
  - `Virtual` `clear_frame` `call_later()` marshaled onto the main event loop; `None` guard added for `transition_frame`.
  - `Device._pixels` protected with `self.lock`; `clear_virtual_segments()` invalidates cache on all segment removals.
  - `WLEDDevice` dual-resolution race, offline startup init, HTTP `/json` error fallback, and `add_postamble()` empty-segments guard fixed.
