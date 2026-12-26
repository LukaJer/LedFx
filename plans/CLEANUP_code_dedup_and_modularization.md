# Plan — Codebase Deduplication & Modularization Cleanup

**Status:** Planned (ready to execute wave by wave)  
**Scope:** `ledfx/effects/tube_*.py`, `ledfx/api/layouts.py`, `ledfx/api/dmx.py`, `ledfx/live_state.py` → `ledfx/live/`, `ledfx_control/previews.js`, `ledfx_control/scenes-virtuals.js`, `ledfx_control/hits.js`, `ledfx_control/dmx.js`, `ledfx_control/tubes-virtuals.js`, `ledfx_control/palettes.js`, `ledfx_control/palette-lab.js`, `ledfx_control/core.js`  
**Goal:** Pure structural cleanup — eliminate duplicated logic, break up 200–500+ line monolithic functions/modules, and make upcoming work (Plan A4/A5/A6) safer and faster to implement, with **zero behavioral or wire-protocol changes**.

---

## Guiding Rules & Non-Goals

1. **Zero behavioral regressions:** Every wave must preserve existing REST/WS payloads, Pydantic config schemas, `config/*.json` compatibility, `file://` zero-build JS loading in `ledfx-control.html`, and visual output on both Sim and Real views.
2. **One wave per commit:** Ship each wave independently with full verification (`unittest`, `classvar_audit.py`, `node --check`, `node --test tests/js`) so every step is trivially reviewable and revertible.
3. **Follow repo quality gates:** Lazy `%s` logging (Ruff `G004`), strict Pyrefly typing (no `Any`), `@BaseRegistry.no_registration` on base/mixin classes where applicable, no manual edits to `ledfx_frontend/`.
4. **Explicit non-goals:**
   - Do **not** introduce a JS bundler/transpiler (keep plain `<script defer>` modules in `ledfx_control/`).
   - Do **not** rewrite DSP math in `audio_dsp/breakdown_gate.py` or effect rendering math in `tube_fluorescent.py` / `scan_multi.py` unless extracting pure readability helpers (those are tuned against real club audio).
   - Do **not** drop JS-side palette/energy helpers that are still required by Palette Lab, Scene Designer, or offline `file://` preview without verifying every caller.

---

## Wave 1 — `tube_*.py` Base-Class Deduplication *(Done)*

### Problem
Multiple `tube_*.py` effects repeat identical helper boilerplate instead of reusing `TubeEffectBase`:
- `ledfx/effects/tube_beat_flash.py:269` & `ledfx/effects/tube_echo.py:221`: redundant `@staticmethod def _eval_trigger(...)` wrappers that only forward kwargs to `eval_tube_trigger(...)`.
- `ledfx/effects/tube_beat_flash.py`, `tube_echo.py`, `tube_fluorescent.py`, `tube_halo.py`, `tube_tide.py`: copy-pasted 5-band peak-decay + rolling-average (`_low_avg`, `_low_mid_avg`, `_high_mid_avg`, `_mid_avg`, `_high_avg`) updates in `audio_data_updated()`.
- `ledfx/effects/tube_amp_glow.py:173` & `ledfx/effects/tube_reese_swell.py:129`: identical `_tube_offsets()` implementations differing only by the `0.65` vs `0.55` multiplier — both duplicate `TubeEffectBase._tube_phase_offsets()`.
- `ledfx/effects/tube_interference.py:265`: overrides `_tube_phase_offsets()` with an incompatible return type (`tuple[np.ndarray, np.ndarray]` instead of `np.ndarray`).
- 11+ `tube_*.py` files repeat `np.array(parse_color(self.config.xxx), dtype=np.float64)` inside `_update_rgb()` / `_sync_colors()`.

### Refactor Plan
1. **In `ledfx/effects/tube_base.py`:**
   - Add `@staticmethod def _parse_rgb(color: object, fallback: tuple[float, float, float] = (0.0, 0.0, 0.0)) -> np.ndarray` returning a `float64` 3-vector.
   - Add `def _init_band_averages(self) -> None` and `def _update_band_averages(self, data: object, *, peak_decay: float = 0.78, avg_alpha: float = 0.12) -> tuple[dict[str, float], dict[str, float]]` (or a small typed dataclass `_BandFrame`) returning current raw band levels and previous rolling averages so callers feed `eval_tube_trigger(...)` cleanly without 25 lines of repeated EMA code.
   - Keep `TubeEffectBase._tube_phase_offsets(self, scale: float = 1.0) -> np.ndarray` (optional `scale` arg, default `1.0`, fully backwards-compatible).
2. **In `tube_beat_flash.py` & `tube_echo.py`:**
   - Delete `_eval_trigger()` wrapper; call `eval_tube_trigger(...)` directly (keeping `require_low_on_beat=True` in `tube_echo.py`).
   - Switch 5-band EMA updates to the shared base helper (preserving exact `0.78` / `0.88` / `0.12` constants where used).
3. **In `tube_fluorescent.py`, `tube_halo.py`, `tube_tide.py`:**
   - Adopt `_update_band_averages()` where exact constants match (pass explicit `peak_decay` / `avg_alpha` if any effect uses different tuning so audio feel does not shift by even 1%).
4. **In `tube_amp_glow.py` & `tube_reese_swell.py`:**
   - Remove `_tube_offsets()` and call `self._tube_phase_offsets(0.65)` / `self._tube_phase_offsets(0.55)`.
5. **In `tube_interference.py`:**
   - Rename `_tube_phase_offsets()` → `_dual_phase_offsets()` to eliminate the Liskov/return-type override mismatch against `TubeEffectBase`.
6. **Color parsing across `tube_*.py`:**
   - Replace repetitive `np.array(parse_color(...), dtype=np.float64)` blocks with `self._parse_rgb(...)`.

### Verification
- `.venv/bin/python -m unittest -v tests/test_a2_waves_2_3.py`
- Smoke-instantiate and render 3 frames of every `tube_*.py` effect with synthetic `AudioAnalysisSource` stub to verify identical shapes, finite values, and zero runtime errors.
- `.venv/bin/python tools/classvar_audit.py`

---

## Wave 2 — Split Monolithic API `post()` Dispatchers *(Done)*

### Problem
Two fork REST endpoints pack every action/branch into a single giant `post()` method:
- `ledfx/api/layouts.py:73` `post()` — **323 lines, 79 branches** (payload validation, create vs update, parent provisioning + virtual rollback, virtual snapshotting, exclusive-virtual deactivation on disable).
- `ledfx/api/dmx.py:149` `post()` — **269 lines, 51 branches** (`save_template`, `delete_template`, `save_fixture`, `delete_fixture`, `group_virtual`, `trigger`), including duplicated linked-device sync code between `save_template` (`L192-L201`) and `save_fixture` (`L276-L287`).

### Refactor Plan
1. **`ledfx/api/layouts.py`:**
   - Extract `_validate_post_fields(data)` → returns validated fields or error string.
   - Extract `_rollback_virtual_changes(reused_rollback, created_vids)` (currently duplicated in two `except` blocks at `L310-L321` and `L357-L368`!).
   - Extract `_provision_from_parent(layout_id, profile_dict, existing)` → returns `(new_role_map, new_virtuals, created_vids, reused_rollback)` or raises/returns error.
   - Extract `_snapshot_virtuals(virtual_ids)` and `_deactivate_exclusive_virtuals(layout_id, profile)`.
   - Keep `post()` as a crisp ~55-line orchestrator.
2. **`ledfx/api/dmx.py`:**
   - Extract `_sync_linked_dmx_device(dev_id, tpl_id, tpl, *, name=None, start_address=None)` to deduplicate device config updates in `save_template` and `save_fixture`.
   - Extract one private handler per action:
     - `_post_save_template(data, dmx_dict, templates, fixtures)`
     - `_post_delete_template(data, dmx_dict, templates, fixtures)`
     - `_post_save_fixture(data, dmx_dict, templates, fixtures, universe)`
     - `_post_delete_fixture(data, dmx_dict, templates, fixtures, universe)`
     - `_post_group_virtual(data, templates, fixtures)`
     - `_post_trigger(data, templates, fixtures, universe)`
   - Dispatch cleanly in `post()` via a dict or short explicit router (preserving exact status codes, error messages, and response envelopes).

### Verification
- Add focused unit tests for `LayoutsEndpoint` (validation, rollback on invalid provision, exclusive virtual deactivation) and `DmxEndpoint` (template/fixture CRUD, device sync, trigger blackout/kind/fixture) under `tests/`.
- Run full `unittest` suite + `classvar_audit.py`.

---

## Wave 3 — `previews.js` Separation of Concerns *(High Maintainability Win · Medium Risk)*

### Problem
`ledfx_control/previews.js` (1,898 lines) houses the two longest functions in the entire frontend:
- `drawTubePreview()` (`L183`, **516 lines**, ~80 branches): despite its name, it mixes **three unrelated responsibilities**:
  1. Generating the full `.lprev-card` HTML template for multi-layout Main decks (duplicating scene card markup & palette controls),
  2. Binding ~25 distinct DOM event listeners per card,
  3. Painting the live preview canvas every animation frame.
- `renderTubeCanvas()` (`L954`, **405 lines**, ~64 branches): mixes DMX spotlight rendering, tube grid layout calculation, pixel frame sampling, and Sim/Real/Optics tile drawing in one monolithic function.
- `getTubeDevices()` in `audio-eq.js:1901` duplicates the tube-device filtering logic of `getTubeDevicesCached()` in `previews.js:811`.

### Refactor Plan
1. **Split `drawTubePreview()` into 3 clear layers:**
   - `buildDeckSceneCardsHtml(deckId, layoutProfile, scyc)` — scene list + tag/orientation bar (extracting shared scene-button markup helper usable by both `previews.js` and `scenes-virtuals.js` where identical).
   - `buildMultiDeckCardHtml(id, profile, enabledCount)` — clean card template assembly.
   - `wireMultiDeckCard(card, deckId)` — split into small focused binders: `wireDeckScenes(card, deckId)`, `wireDeckPalettes(card, deckId)`, `wireDeckCyclers(card, deckId)`, `wireDeckControlsAndHits(card, deckId)`.
   - `drawTubePreview()` shrinks to ~25 lines: visibility check → rebuild multi-deck DOM only when `key !== multiPreviewKey` → call `renderTubeCanvas(...)` per visible canvas.
2. **Split `renderTubeCanvas()` into 3 focused helpers:**
   - `renderDmxSpotlightCanvas(ctx, w, h, deckLayout, virtualOverrides, syntheticFrames, meta)`
   - `computeTubeLayoutCells(devs, deckLayout, w, h)`
   - `paintTubeDeviceCell(ctx, dev, cellRect, pixels, opts)` (handles both Grid and Optics modes without re-allocating hot-path arrays/gradients).
3. **Unify tube device discovery:**
   - Move canonical `getTubeDevices()` (backed by the existing cache invalidated when `devicesCache` refreshes) to `core.js`; have both `previews.js` and `audio-eq.js` call it.
4. **Performance invariant:** Keep zero per-frame DOM queries or object churn inside the `requestAnimationFrame` paint path (`renderTubeCanvas` / `paintTubeDeviceCell` must preserve `multiCardRefs`, `getCanvasCssSize`, `getOpticsTileSurface`, and `getTubeOpticsGammaLut` caching).

### Verification
- `node --check ledfx_control/*.js`
- `node --test tests/js`
- Manual smoke check in `/control` across: Main (multi-layout + single-layout), Layout Editor preview, Virtuals preview, Scene Designer hover preview, Sim vs Real toggle, and Grid vs Optics toggle.

---

## Wave 4 — Decompose `ledfx/live_state.py` into `ledfx/live/` Mixins *(Structural Win · Medium Risk)*

### Problem
`ledfx/live_state.py` has grown to **2,549 lines** in a single class (`LivePerformanceManager`). Every new feature (like Plan A6 Audio Hue or Plan A4 Cross-Layout Sync) has to navigate 6 subsystems interleaved in one file.

### Refactor Plan
Mirror the proven pattern already used by `ledfx/effects/audio.py` + `ledfx/effects/audio_dsp/`: keep `ledfx/live_state.py` as the public entry point & `LivePerformanceManager` facade, and extract its already-cleanly-grouped sections into sibling modules under `ledfx/live/`:

| New Module | Approx. Lines | Responsibility |
|---|---:|---|
| `ledfx/live/__init__.py` | ~20 | Package export of mixins & shared constants |
| `ledfx/live/composer.py` | ~260 | `ComposerMixin`: scope/zone resolution (`_resolve_scope_virtual_ids`, `_virtual_zones`), active pack range/feel lookup, `has_active_modifiers`, `modifier_summary`, `compose_effect_config`, `recompose` |
| `ledfx/live/holds.py` | ~340 | `HoldsMixin`: `_sync_output_overlays`, `set_hold`, `_build_hold_overlay_spec` |
| `ledfx/live/triggers.py` | ~530 | `TriggersMixin`: `activate_scene_atomic`, `_activate_scene_locked`, momentary snapshot/restore, `set_break`, `set_drop`, `_set_hit_scene_locked`, `_trigger_drop_flash_locked`, `_on_graph_update`, `_handle_audio_transition` |
| `ledfx/live/cyclers.py` | ~680 | `CyclersMixin`: `_get_effective_bpm`, palette/scene cycler state, `set_cycler`, `_step_smooth_param_hue_locked`, `_step_palette_cycler_locked`, `_scene_cycle_candidates`, `_step_scene_cycler_locked`, `_step_audio_palette_cyclers`, `_cycler_loop` |
| `ledfx/live_state.py` *(facade)* | ~480 | `LivePerformanceManager(ComposerMixin, HoldsMixin, TriggersMixin, CyclersMixin)`: `__init__`, `stop`, `sync_from_live_settings`, `_persist_prefs`, `patch_state` (split by field group), `handle_action` (dispatch table), `snapshot`, `broadcast` |

### Key Invariants
- All existing imports (`from ledfx.live_state import LivePerformanceManager, GLOBAL_ZONE, ...`) remain 100% intact.
- Keep strict Pyrefly typing across mixins using a `TYPE_CHECKING` protocol/base stub (just like `audio_dsp/`) so there are zero new type errors and zero `Any` annotations.
- Do **not** change lock acquisition order (`self._lock`), background task tracking (`self._bg_tasks`), or WebSocket event names.

### Verification
- `.venv/bin/python -m unittest -v tests/test_overlays_and_live_state.py tests/test_a2_waves_2_3.py tests/test_rgbw_and_output_conditioning.py`
- `.venv/bin/python tools/classvar_audit.py`
- Verify `grep -rn "from ledfx.live_state" ledfx/ tests/` has zero broken imports.

---

## Wave 5 — Oversized Frontend Builders & Color Utility Consolidation *(Incremental · Low–Medium Risk)*

Can be done together or opportunistically as each tab is touched:

1. **Split `scenes-virtuals.js:wireEffectFields()` (`L1513`, 416 lines, ~73 branches):**
   - Extract per-control builders (`buildSliderFieldRow`, `buildColorFieldRow`, `buildGradientFieldRow`, `buildSelectFieldRow`, `buildToggleFieldRow`) and a separate `attachPaletteSlotBadge(...)` helper.
2. **Split large tab renderers into sub-section helpers:**
   - `dmx.js:renderDmxUI()` (`L311`, 343 lines) → `renderDmxUniverseBar()`, `renderDmxAddressMap()`, `renderDmxFixtureInspector()`.
   - `tubes-virtuals.js:renderPhysicalTubes()` (`L285`, 337 lines) → `renderTubeCardHtml()`, `renderWledFirmwareDrawerHtml()`, `wireTubeCardEvents()`.
   - `hits.js:renderLiveHitSettingsUI()` (`L973`, 348 lines) → split into `renderBreakDropCard()`, `renderHitPadSettingsCard()`, `renderAutoEnergyCard()`; extract shared overlay-vs-legacy dispatch helper out of `hitDownSingleZone()` (`L567`, 216 lines).
   - `hype-drop.js:applyServerLiveState()` (`L1110`, 187 lines, ~61 branches) → split into `syncLiveGlobalFromServer()`, `syncLiveZonesFromServer()`, `syncLiveCyclersFromServer()`, `syncLiveHoldsFromServer()`.
3. **Consolidate JS color helpers:**
   - Put shared hex/CSS color parsing & conversion (`normHex`, `_safeCssColorVal`, `_resolveCssColorToHex`, `hexToHsl`, `hslToHex`, `hexToHsv`, `hsvToHex`, `shiftHexHue`) in one documented utility block (e.g., `core.js` or a tiny `color-utils.js` loaded first in `ledfx-control.html`) instead of scattering across `core.js`, `palettes.js`, `palette-lab.js`, and `scenes-virtuals.js`.
4. **Audit JS ↔ Python mirror parity (`energy-scaling.js` / `palettes.js`):**
   - Add a small parity test in `tests/js/` verifying `EFFECT_SCALING_OVERRIDES` and core `buildColorPatch` / `resolveAutoPaletteSlotMap` cases match `ledfx/energy_scaling.py` and `ledfx/palettes_engine.py`, and remove any dead local-only code paths that are completely superseded by server-side `LivePerformanceManager`.

### Verification
- `node --check ledfx_control/*.js`
- `node --test tests/js`
- Manual UI pass across all tabs (Main, Layouts, Tubes, DMX, Scene Designer, Palette Lab, Live Settings, EQ & Spectrum).

---

## Suggested Execution Order

| Order | Wave | Effort | Impact | Best Done Before |
|---:|---|---|---|---|
| 1 | **Wave 1** (`tube_*.py` base dedup) | ~30 min | Removes repeated EMA/color/offset boilerplate across 11+ effects | Any new `tube_*` effects or Plan A6 triggers |
| 2 | **Wave 2** (`api/layouts.py` + `api/dmx.py` split) | ~30 min | Eliminates 300-line endpoints + duplicate rollback/sync code | Plan A4/A5 layout API changes |
| 3 | **Wave 3** (`previews.js` split) | ~1–1.5 hrs | Untangles the 2 largest JS functions (920 lines combined) | Plan A5 2D stage preview |
| 4 | **Wave 4** (`live_state.py` → `ledfx/live/`) | ~1.5–2 hrs | Makes `LivePerformanceManager` clean and extensible | Plan A6 Audio Hue & Plan A4 Cross-Layout Sync |
| 5 | **Wave 5** (UI builders & color utils) | Incremental | Keeps frontend tabs small & prevents JS↔Python drift | Ongoing / before big Scene Designer or Kiosk UI work |
