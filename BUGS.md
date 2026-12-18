# BUGS.md

Known bugs and review findings for the fork additions (DJ controller, physical layouts, 5-band EQ & autogain, auto-reconnect toggle, and tube-native effects). Reviewed at commit `8a998616`. Keep this file up to date: add new findings, move fixed items to "Fixed".

Severity: **H** = high (crash, race, data/state corruption, silent breakage), **M** = medium (real user-visible breakage), **L** = low (edge case / hardening / static checks). Feature TODOs live in [TODO.md](TODO.md).

## Open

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

### M30. Tube effects `NaN`/`Inf` audio envelopes and `patch_effect` lock
- **Where:** `ledfx/effects/tube_tide.py`, `tube_echo.py`, `tube_halo.py`, `tube_beat_flash.py`, `ledfx/virtuals.py:2119-2127`.
- **Problem:** Custom/mock non-finite audio values (`NaN`/`Inf`) can poison EMA averages until reactivation; `Virtuals.patch_effect()` in-place branch updates/persists config outside `virtual.lock`. *(Note: `self.mirror = False` 1D decimation bypass is now fixed across `TubeEffectBase`, `tube_tide`, `tube_echo`, `tube_halo`, `tube_beat_flash`, and `tube_monolith_shadow`.)*
- **Fix:** Sanitize `low`/`mid`/`high` with `np.nan_to_num`, and hold `with virtual.lock:` in `patch_effect()`.

### M31. `AudioAnalysisSource` stale `pre_emphasis`/`minimum_volume` and `volume_beat_now()` bin scaling
- **Where:** `ledfx/effects/audio.py:777-786, 1385-1397, 1520-1548`, `ledfx/effects/melbank.py:462`.
- **Problem:** Live `coeffs_type`/`min_volume` edits don't refresh `AudioInputSource.pre_emphasis` or `Melbanks.minimum_volume`; `volume_beat_now()` sums bins (scaling with `samples`) and divides by `beat_power_history_len` during warmup. *(Live `fft_size` restart ordering was fixed in `H23`.)*
- **Fix:** Refresh `pre_emphasis`/`minimum_volume` on live updates, average `volume_beat_now()` bins over `len(beat_power_history)`, and hold/decay `_auto_scale` smoothly during brief silence.

### M32. DJ Controller background deck/cycler isolation, gradient DOM sync, and debounced dirty keys
- **Where:** `ledfx_control/scenes-virtuals.js:435`, `ledfx_control/performance.js:233, 278-299, 907, 1012, 1129-1134`, `ledfx_control/audio-eq.js:206-223, 261-276`.
- **Problem:** Background deck Scene/Palette cyclers can overwrite the active deck's Scene Editor (`activateScene`) or global `curPalette` (`applyPalette`); deleting/disabling a layout leaves deck/variant cyclers targeting all virtuals; `applyPalette` and gradient text input redraw the canvas without re-rendering `[data-se-grad-stops]`; `scheduleEqSave`/`scheduleMelbanksSave` clear dirty flags before `PUT` resolves.
- **Fix:** Guard `activateScene`/`applyPalette` HUD updates on active deck, disable cyclers on layout delete/deactivate, extract `refreshGradientFieldDOM()`, and clear `dirty*Keys` after `api('/config')` resolves.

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

### M22. `Flash.apply()` fails on integer pixel arrays (`force_frame` dtype)
- **Where:** `ledfx/effects/oneshots/oneshot.py:87-90`, `ledfx/virtuals.py:778`.
- **Problem:** `Flash.apply()` executes `np.multiply(seg, 1 - self._weight, seg)`, which raises `numpy._core._exceptions._UFuncOutputCastingError` when `seg` has an integer dtype (such as `Virtual.force_frame()` creating `np.full(..., color)` with `dtype=int64`) and `self._weight` is a float.
- **Fix:** Guard non-floating `seg` dtypes in `Flash.apply()` (and use `dtype=np.float64` in `Virtual.force_frame()`).

### M24. Multi-deck card `Palette Punch` and `Hold Strobe` (Palette ON) ignore deck palette
- **Where:** `ledfx_control/performance.js:770, 865`.
- **Problem:** Both `.lprev-card` `Palette Punch` and `Hold Strobe` (when `Palette` is enabled) read the global `curPalette` instead of `getDeckCycle(zoneOverride)?.pal`, flashing the wrong deck's palette whenever another deck was edited last.
- **Fix:** Resolve `(zoneOverride && getDeckCycle(zoneOverride)?.pal) || (activeDeckId && getDeckCycle(activeDeckId)?.pal) || curPalette`.

### M25. Master Hype bypasses per-deck Blackout/Whiteout in All Zones, ignores Perform-Lock, clobbers manual `INT`, and Drop Flash fires over Blackout
- **Where:** `ledfx_control/hype-drop.js:91-97, 147-182, 315-317`.
- **Problem:**
  - In All Zones (`z === undefined`), `applyHypeToDevices()` skips `deckOutMode` checks and dims decks in `Whiteout`.
  - `#hypeSlider` and `.hype-snap` mutate `hypeState`, `S.int`, and sliders even when `S.lock` is ON, and `syncHypeUI(false)` on tab switch (`renderDeckTabs()`) overwrites manual `S.int` selections.
  - `autoDropFlash` fires `tool({tool:'oneshot', color:'white', ...})` whenever `autoDropFlash && !S.lock`, overriding `blackoutOn`, `deckOutMode === 'black'`, and active `Hold Blackout` overlays.
- **Fix:** Check `guardLock()` before mutating Hype UI state, skip virtuals belonging to decks in `deckOutMode` during global Hype apply, only sync `S.int` when the Hype value changes, and gate `autoDropFlash` against `blackoutOn`, blacked-out decks, and active hold overlays.

### M26. `Cue on Drop` / `activateScene()` deck-scope race, optimistic state before API success, and missing `renderSceneEditor`/`syncDropQueueUI` resets
- **Where:** `ledfx_control/scenes-virtuals.js:5-10, 29-32, 84, 110-152`, `ledfx_control/hype-drop.js:250-263, 309-313`, `ledfx_control/previews.js:174-305`.
- **Problem:**
  - Calling `activateScene(id)` from `#scenes` or hotkeys on a deck tab passes `deckId === undefined`, so `tryQueueDropScene` stores `deckId: ''`; switching decks before Drop / `Fire Now` resolves `targetDeck` against the new deck and corrupts `lastDeckScene[targetDeck]`.
  - Across `await quantWait`, `await api('/scenes')`, and `await loadVirtuals()`, `activateScene()` checks `activeDeckId` instead of `targetDeck === activeDeckId`, rendering a prior deck's scene into the new deck's editor/HUD, and updates `lastDeckScene`, `#stScene`, and `.cur` before `api('/scenes')` succeeds.
  - `renderScenes()` early-returns on empty/no-match without calling `renderSceneEditor('')` and `syncDropQueueUI()`, and `drawTubePreview()` rebuilds `.lprev-card .lprev-scenes` without syncing `.drop-queued` state.
- **Fix:** Capture `targetDeck = deckId || activeDeckId || ''` before `tryQueueDropScene`, guard post-`await` HUD/editor updates on `targetDeck === activeDeckId`, defer active UI/state updates until `api('/scenes')` succeeds, and call `renderSceneEditor('')` / `syncDropQueueUI()` on `renderScenes()` early returns and `multiGrid` rebuilds.

### M27. Stale `multiPreviewKey` on `loadLayouts()`, Main/Deck slider desync, and sticky `deckOutMode`
- **Where:** `ledfx_control/previews.js:120-159, 170-173`, `ledfx_control/performance.js:204-227, 474, 1194-1195`, `ledfx_control/hype-drop.js:68-70`, `ledfx_control/core.js:267`.
- **Problem:**
  - `multiPreviewKey` omits layout `devices`/`virtuals`/`grid_cells` (`loadLayouts()` never resets it), keeping stale multi-deck card layouts after layout edits.
  - Deck-tab slider and Macro updates do not sync `.lprev-card` `[data-ctl]` DOM inputs, and `activateScene()` never clears `deckOutMode[targetDeck]`, leaving Blackout/Whiteout buttons `.on` after loading a new scene. *(Unreachable `#mainZoneBar` was fixed in `M33`.)*
- **Fix:** Reset `multiPreviewKey = ''` in `loadLayouts()`, sync `.lprev-card` sliders from slider/Macro handlers, and clear `deckOutMode[targetDeck]` in `activateScene()`.

### M28. `Z`/`X`/`C`/`V` and `1`–`9` hotkeys fire when target panes/grids are hidden or target is `contenteditable`
- **Where:** `ledfx_control/performance.js:931-947`, `ledfx_control/audio-eq.js:917-920`, `ledfx-control.html:66, 184`.
- **Problem:** `Z`/`X`/`C`/`V` `keydown`/`keyup` trigger `#hits .hit-btn` even when `#deckGridMain` (multi-layout Main view) or `#pane-main` (non-Main tabs) is hidden and do not check `e.target?.isContentEditable`; similarly, `1`–`9` hotkeys in `audio-eq.js` activate `#scenes .scene` buttons when `#pane-main` or `#mainScenesSec` is hidden.
- **Fix:** Gate `Z`/`X`/`C`/`V` on visible `#pane-main` and `#deckGridMain` plus `!e.target?.isContentEditable`, and gate `1`–`9` on `!$('#pane-main')?.hidden && !$('#mainScenesSec')?.hidden`.

### M29. Minimal / Deep House Pack `scene_tags`/virtual conflicts and test validation gaps
- **Where:** `config/config.json:3870-3888, 4399-4435, 4997-5015`, `tests/test_house_pack_scenes.py:96-133`.
- **Problem:**
  - `deep-house-duo` (`config/config.json:4402`) includes `"all"` in `scene_tags`, causing `sceneMatchesLayoutFor()` to show it on unrelated `libelle` and `single` layout cards despite only targeting `back-pillars` and `front-pillars`.
  - `front-minimal-afterglow` and `back-minimal-afterglow` activate `front-matrix`/`back-matrix` without stopping `front-pillars`/`back-pillars`, leaving both virtuals driving overlapping physical tubes (`wledbb06`–`09`); `config["virtuals"]` also has duplicate entries for `wledbb06`–`09`.
  - `tests/test_house_pack_scenes.py` validates `effect_cls.Config` directly without `Scene.model_validate`, does not assert `rows > 1` on `front-matrix`/`back-matrix` for `plasma2d`, does not check `layout_profiles` membership (`front`/`back`), and does not verify unique virtual IDs in `config.json`.
- **Fix:** Remove `all` from `deep-house-duo` `scene_tags`, stop `*-pillars` in `*-minimal-afterglow`, deduplicate `wledbb06`–`09` in `config/config.json`, and add `Scene.model_validate`, `rows > 1`, `layout_profiles`, and unique-virtual-ID assertions to `tests/test_house_pack_scenes.py`.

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

### L13. Melbank telemetry `NaN` / `proc` bounds / 1-frame drop lag & `detected_bpm` `NaN` confidence bypass
- **Where:** `ledfx/effects/melbank.py:486-498, 513, 519-520`, `ledfx/effects/audio.py:1255-1259, 1474`.
- **Problem:** `send_melbank_event()` checks `0 <= i < len(self.melbank_processors)` for `proc` (`:487-491`), yet indexes `melbanks_filtered[i]` / `melbank_processors[i]` unconditionally (`:519-520`), and passes unguarded `round(float(...), 2)` `NaN` floats through `jsonutil.dumps` (breaking browser `JSON.parse()`). In `AudioAnalysisSource.__init__()`, `self.subscribe(self.melbanks)` runs before `self.subscribe(self._update_energy_envelope)`, causing `GraphUpdateEvent` telemetry to lag by 1 frame, and `conf < 0.12` in `detected_bpm()` (`:1474`) evaluates `False` when `conf` is `NaN`.
- **Fix:** Return early when `proc is None`, gate telemetry floats with `math.isfinite()`, emit melbank graph events after `_update_energy_envelope()`, and replace `conf < 0.12` with `not (conf >= 0.12)`.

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

### L23. `Melbanks` & `ScanMultiAudioEffect` minor edge cases and unused per-hop work
- **Where:** `ledfx/effects/melbank.py:420-421, 591, 630-644`, `ledfx/effects/scan_multi.py:239-243, 298, 306-310`.
- **Problem:** `melbank.py:420` lacks `math.isfinite(peak)`; `melbank.py:591` raises `TypeError` if `volume()` returns `None`; `send_melbank_event()` calls `drop_now()` before `self._lock`; toggling `enable_*` bands live in `scan_multi` `"alternate"` mode leaves stale `returning` parity; `scan.bar`/`intensity`/`color_scan` are computed every hop without being read in `render()`.
- **Fix:** Guard `math.isfinite(peak)` and `volume() is None`, re-apply alternate parity on live band toggles, and drop unused per-hop assignments in `scan_multi.py`.

### L24. `Base Hue` / `Test Base Hue` sliders (`max="360"`) snap from `360°` to `0°` mid-drag
- **Where:** `ledfx_control/performance.js:16-20, 1064, 4317`, `ledfx-control.html:243, 573`.
- **Problem:** `normHue360(360)` wraps to `0`, so writing `sl.value = String(liveHue)` snaps the slider thumb from the right edge (`360`) to the left edge (`0`) mid-drag.
- **Fix:** Use `max="359"` on `#palHueSlider`, `[data-pal-hue-slider]`, and `#plabTestHue` (or skip overwriting `value` when `Number(sl.value) === 360 && liveHue === 0`).

### L25. Mobile `.pack-slider-row` CSS typo, dead `.lprev-card` listeners/CSS, and minor Hit/hotkey polish
- **Where:** `ledfx_control/control.css:484-485, 1876-1887, 2166-2173, 2239`, `ledfx_control/previews.js:295, 401-415, 606-633, 842-845`, `ledfx_control/performance.js:2089-2090, 2126-2139, 2707-2708, 2875-2881`.
- **Problem:** Mobile media query targets `.pack-slider-row` instead of `.pack-range-row`; removed `.lprev-card` `[data-deck-out]`/`spd`/`sns` inputs left dead listeners and CSS; `renderTubeCanvas()` stays on `'Loading devices…'` when connected with 0 devices; `Number(s.blinderFadeMs) ?? 220` yields `NaN` on non-numeric values; `btn.querySelector('[data-hit-bloom-color]')` is dead code; inline burst color picker doesn't sync sibling strips sharing `'__default__'`; and `Z` hotkey on Main falls through to hidden `#hits` (bypassing Master `visiblePads` and `hitSync`).
- **Fix:** Rename `.pack-slider-row` → `.pack-range-row`, prune dead listeners/CSS, use `Number.isFinite(...)` for `blinderFadeMs`, sync sibling `[data-burst-group]` strips, and gate `Z` on visible Master/Layout strip.

## Open (Upstream / Core Codebase)

Remaining open findings from the full-codebase review (`28ad9d51`, excluding items already fixed in `da1af616`):

### High
- **Unsynchronized `Virtual.replace_config()` & `force_frame()` vs. render/audio threads** — `ledfx/virtuals.py:765-772,1386-1443,2368-2372` — Mutates `_config`, `frame_transitions`, `complex_segments`, `_device_remap`, `assembled_frame`, and `oneshots` without `self.lock`.
- **Unsynchronized `Virtual` fallback state** — `ledfx/virtuals.py:515-581,832-835` — `fallback_fire_set()` and `set_fallback()`/`fallback_clear()` run outside `self.lock`, racing with `set_effect(..., fallback=...)`.
- **`Virtuals._apply_active()` rollback restores a destroyed effect** — `ledfx/virtuals.py:1959-1962,1983` — Restores `_active_effect = old_effect` after `set_effect()` already deactivated/unregistered it (`pixels=None`); `_set_active()` also skips restoring `{}` configs.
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
- **`Scenes.create()` crashes on `DummyEffect` during fade-out and collides on generated IDs** — `ledfx/scenes.py:69-74`.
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
