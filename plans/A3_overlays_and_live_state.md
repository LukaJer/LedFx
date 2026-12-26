# Plan A3 — Transparent Overlays (`Virtual._oneshots`) & Backend Live Performance State

> **Status:** Phases 1–3 implemented & verified (`tests/test_overlays_and_live_state.py`); Phase 4 (`SparkleOverlay`, `BuildRiserOverlay`, server-side cyclers) pending
> **Scope:** (1) Persistent, named **Transparent Overlay Layers** on `Virtual` (upgrading `Virtual._oneshots` with explicit blend modes & release fades), and (2) **Backend `LivePerformanceManager` & Non-Destructive Runtime Modifiers** (moving live performance state out of browser RAM/`localStorage` + `PUT /api/virtuals/{id}/effects` bursts into an atomic server-side engine with WebSocket sync).
> **Related docs:** [ROADMAP.md](../ROADMAP.md), [TODO.md](../TODO.md), [EFFECT_DESIGN.md](../EFFECT_DESIGN.md)

---

## 1. Why Design These Two Together?

Today, `/control` has **24 separate browser callsites across 7 JS files** firing `PUT`/`POST` bursts to `/api/virtuals/{id}/effects` and saving restore snapshots in JS RAM:

- **Every live tweak mutates persisted config & writes disk**: Dragging Master Energy, Hue Shift, smooth hue drift (6.7 Hz), or Build Up (5 Hz) calls `Virtuals.patch_effect()`, which **always** overwrites `entry.effect`, triggers `config_store.request_save()` (`virtuals.json`), and breaks `Scenes.is_active()`.
- **Browser RAM snapshot fragility**: Whiteout, per-deck Blackout/Whiteout, Break/Drop, Hit Scene, Hold Dim, Build Up, Scene Queue, Cyclers, and `sceneBaseEffectCfg` live only in browser RAM. Refreshing the page, backgrounding a mobile tab, or opening `/control` on a second device leaves LEDs permanently stuck or clobbered.
- **50–300 ms scene-switch flash glitch**: `activateScene()` fires `PUT /api/scenes`, then asynchronously fetches `/api/virtuals` and runs `N` `PUT`s for Hype, Palette, and Blackout — flashing the raw un-scaled/wrong-palette/un-blacked-out scene on the tubes in between.
- **Oneshot limitations**:
  - `hold-blackout` & `hold-blinder` fake holds with `Flash(hold=60000)` — **latched holds silently expire after 60 s**!
  - Releasing a hold calls `clear_oneshots()`, which kills **every** `Flash` on the virtual (breaking simultaneous Blinder + Strobe + Drop Flash).
  - `hold-strobe` runs a browser `setInterval` (`50–100 ms`) over HTTP (~20 requests/s × `N` virtuals) with tab-throttling jitter.
  - Non-tube effects (`scan_multi`, `strobe`, `power`, `rain`, etc.) don't set `RESTART_ON_COLOR_CHANGE = False`, so `patch_effect()` **restarts & crossfades** the effect on every Hue Shift / Palette tick.

Designing **Part 1 (Transparent Overlays on `Virtual`)** and **Part 2 (Backend `LivePerformanceManager` + Non-Destructive Runtime Config)** together eliminates all 7 pain points cleanly — AND creates the exact `OverlayLayer` compositing primitive needed later if we build the **Simple Virtual Layer Compositor / True Live Mode** (once real-tube effect styles are evaluated on hardware).

---

## 2. Part 1 — Transparent Overlay Layers (`ledfx/effects/overlays/`)

### 2.1 Generalized `OverlayLayer` Base Class (Extends `Oneshot`)
Keep `ledfx/effects/oneshots/oneshot.py` (`Oneshot`, `Flash`) 100% backwards-compatible for existing v1 (`/api/virtuals_tools`) and v2 (`/api/v2/virtuals/.../oneshot`) callers, while extending the base abstraction:

```python
BlendMode = Literal["alpha", "additive", "multiply", "carve", "max"]

class OverlayLayer(Oneshot):
    overlay_id: str | None = None   # Named slot for idempotent upsert/release (None = anonymous transient flash)
    z_order: int = 50               # Render order: 10=tint/ambient, 30=sparkles, 50=riser/flash, 80=strobe, 90=blinder, 100=blackout
    blend_mode: BlendMode = "alpha"
    persistent: bool = False        # True = stays active until release() / remove() (no 60s expiry!)

    def update(self, dt: float = 0.0, audio: AudioAnalysisSource | None = None) -> None: ...
    def release(self, fade_ms: int | None = None) -> None: ...
    def apply(self, seg: np.ndarray, start: int, stop: int) -> None: ...
```

### 2.2 Critical Render-Thread Invariants (Verified in `ledfx/virtuals.py`)
1. **Strict `update()` vs `apply()` separation**:
   - `Virtual.flush()` calls `oneshot.apply(seg, start, stop)` once per segment, AND `Virtual._fire_update_event()` calls `oneshot.apply(phys, 0, len(phys))` again for Sim View parity (`virtuals.py:832-838`).
   - Therefore, **all time progression, audio sampling, strobe phase, and PRNG/sparkle updates MUST happen strictly inside `update(dt, audio)`** (invoked once per frame in `Virtual._update_oneshots()`), leaving `apply()` 100% idempotent within a frame!
   - Spatial overlays (Sparkles, Build Riser) precompute a frame buffer `(self._pixel_count, 4)` (`RGB + alpha` or `RGB + weight`) inside `update()` and slice `buf[start:stop]` in `apply(seg, start, stop)` so split-segment virtuals (`span`/`copy`) and Sim View render pixel-identically.
2. **Smooth Release from Current Weight** *(borrowing upstream `#3053`)*:
   - Calling `overlay.release(fade_ms=...)` snapshots the overlay's current `_weight` and ramps smoothly down to `0.0` over `fade_ms` before setting `_active = False` — no harsh pop when releasing `Hold Blinder`, `Hold Dim`, `Build Riser`, or `Sparkles`.
3. **Named Slot Semantics & Selective Clearing**:
   - `Virtual.set_overlay(overlay)`: if `overlay.overlay_id` matches an existing layer on `self._oneshots`, updates/replaces that slot in-place (preserving smooth transition if applicable) and keeps `self._oneshots` sorted by `z_order`.
   - `Virtual.release_overlay(overlay_id, fade_ms=None)`: fades out ONLY that named slot (never clobbering other active overlays or Drop Flashes!).
   - `Virtuals.clear_oneshots()` continues clearing anonymous transient `Flash` instances (preserving legacy `/api/virtuals_tools` PUT behavior) without nuking persistent named overlays unless `include_persistent=True`.
4. **Survival Across Scene Switches & Transitions**:
   - `Virtual.set_effect()` and `Scenes.activate()` already never clear `self._oneshots`. Persistent overlays automatically stay alive across scene switches and crossfades!
   - **Edge case — `clear_effect()` / inactive virtual**: When a virtual has no active effect (or is paused), `thread_function()` stops running. Documented rule: overlays composite on active virtuals; for Master/Deck Blackout or Blinder, if a virtual is inactive it's already dark (for Blackout), while Blinder/Whiteout only needs active/enabled layout virtuals (or can temporarily drive a black base frame if explicitly requested later).

### 2.3 Built-In Overlay Types (`ledfx/effects/overlays/`)

| Overlay Type | `z_order` | `blend_mode` | Replaces / Enables |
| --- | --- | --- | --- |
| **`SolidHoldOverlay`** | `90` (Blinder/Whiteout), `100` (Blackout), `20` (Tint) | `alpha` | Replaces `hold-blackout` (`hold=60000` hack), `hold-blinder`, Master/Deck Whiteout (`POST singleColor` destructive hack), and Master/Deck Blackout (`brightness=0` mutation!). Supports indefinite hold + smooth `ramp_ms` / `fade_ms`. |
| **`DimOverlay`** | `85` | `multiply` | Replaces `hold-dim` (`PUT brightness` snapshot/restore hack). Multiplies frame by `scale` (`0.0..1.0`) smoothly over `ramp_ms`/`fade_ms` without touching `effect.config.brightness`. |
| **`StrobeOverlay`** | `80` | `alpha` or `carve` | Replaces browser `setInterval` `hold-strobe` HTTP spam! Runs at exact virtual FPS (`45–60 Hz`) with configurable `rate_hz` or BPM division (`1/4..1/16`), `duty_cycle`, `color` / palette color, `brightness`, and `carve` mode (`#000000` blackout cuts = `warnblinker III` / `tube_strobe_blackout` look over any scene!). |
| **`SparkleOverlay`** | `35` | `alpha` or `additive` | New persistent creative overlay: audio-reactive (`highs`/`high_mids`/`beat`) or autonomous tube/ring/pixel sparkles over any active scene (supports `#000000` dark carve sparkles when `blend_mode="alpha"`). |
| **`BuildRiserOverlay`** | `55` | `alpha` / `additive` | Replaces browser 200 ms `buildup` `PUT` spam! BPM-locked 4/8-bar bottom-to-top fill + accelerating flicker/strobe ramp over any scene, with optional auto-explosion flash on release. |

### 2.4 Overlay API (`ledfx/api/overlays.py`)
- `GET /api/overlays` — list active named overlays per virtual.
- `PUT /api/overlays/{overlay_id}` — create/update a named overlay on `virtual_ids` (or `layout_ids` / `all_active`), body `{ type, target, z_order, blend_mode, params }`.
- `DELETE /api/overlays/{overlay_id}` — smoothly release (`?fade_ms=...`) or immediately remove (`?fade_ms=0`) a named overlay across target virtuals.

### 2.5 Clean Bridge to Future Simple Virtual Layer Compositor (TBD)
- Once real-tube visual styles are evaluated on hardware, `OverlayLayer` (`update(dt, audio)`, `apply(seg, start, stop)`, `blend_mode`, `z_order`) is **already** the exact layer primitive needed to compose `Base/Ambient Fill + Motion/Pulse + Beat Flash/Carve + 1–2 Spark layers` at the `Virtual` level without re-architecting `Virtual` a second time.

---

## 3. Part 2 — Backend `LivePerformanceManager` & Non-Destructive Runtime Modifiers

### 3.1 Base Config vs. Effective Config on `Virtual` (`ledfx/virtuals.py`, `ledfx/effects/__init__.py`)

Because 17+ effects (`tube_base.py`, all `tube_*.py`, `gradient.py`, `scan_multi.py`, `strobe.py`, `modulate.py`) eagerly precompute RGB arrays, gradient LUTs, and derived attributes inside `Effect.update_config()` / `config_updated()`, runtime modifiers **must** flow through `effect.update_config()` — just **non-destructively** and **without restarting the effect**.

#### Data Model on `Virtual`:
- `self._base_effect_config: PluginConfig | None` — the untouched canonical scene/virtual config.
  - Set whenever `set_effect(..., store=True)` or explicit user edit (`PUT /api/virtuals/{id}/effects` from Scene Designer / Virtuals tab) runs.
  - Persisted to `entry.effect` / `virtuals.json`.
  - Read by `Scenes.is_active()` (`ledfx/scenes.py:492-503`) and `Scenes.create()` (`ledfx/scenes.py:106-124`) so live Hype/Palette/Hue/Break modifiers **never corrupt saved scenes or break active-scene detection**!
- `self.apply_runtime_effect_config(effective_config: dict[str, object]) -> None`:
  - Acquires `self.lock` (matching `patch_effect`).
  - Validates & applies `self._active_effect.update_config(effective_config)` **in-place**:
    - Does **NOT** call `self.update_effect_config(effect)` (persisted `entry.effect` stays untouched).
    - Does **NOT** call `self._ledfx.config_store.request_save()` (zero disk I/O during live drags/cyclers!).
    - Does **NOT** trigger `restarts_effect()` (smooth live color/hue updates even on `scan_multi`, `strobe`, `power`, `rain`, `scroll`, `bars`!).
  - Optional: add `Virtuals.patch_effect(..., persist: bool = True, allow_restart: bool = True)` so the existing path stays clean and backwards-compatible.
- **Zero-Glitch Atomic Scene Activation (`ledfx/scenes.py` + `Virtuals.set_effect`)**:
  - Add a pre-activation hook: before `effect` starts rendering its first frame inside `Scenes.activate()` (and `Virtuals.set_effect()`), ask `ledfx.live_state.compose_effect_config(virtual_id, effect_type, base_config)` to compute the **already Hype-scaled, Palette-mapped, Hue-shifted, Break/Drop-adjusted** config!
  - Result: the **very first frame** rendered after clicking a scene already has the exact live Energy, Keep Palette, Hue Shift, and active overlays — **eliminating the 50–300 ms flash glitch completely**.

### 3.2 `LivePerformanceManager` (`ledfx/live_state.py`)

Initialized in `LedFxCore.async_start()` (`ledfx/core.py:543`, right after `self.scenes` / `self.virtuals`, before `virtuals.create_from_config` and `http.start()`).

#### Owned Server State (`PerformanceState`, Pydantic model, split into persisted-preferences vs. ephemeral-session):

| Category | Fields | Persistence |
| --- | --- | --- |
| **Master Energy** | `hype` (`0..100`), `scale_speed`, `scale_sens`, `scale_decay`, `scale_bri`, `scale_elements`, `scale_beat_skip`, `scale_ambience`, `amb_baseline`, `amb_chill_lift`, `amb_peak_darken`, `amb_zero_thresh`, `pack_drive_energy`, `pack_drive_palettes`, `filter_cycler`, `cue_on_drop`, `auto_drop_flash`, `auto_breakdown`, `auto_drop` | Persisted to `live_settings.json` (debounced) — migrates `localStorage['ledfx_hype_state']` once |
| **Output Overrides** | `master_brightness` (`0..1`), `zone_brightness: dict[str, float]`, `master_blackout: bool`, `master_whiteout: bool`, `zone_out_mode: dict[str, "normal"\|"blackout"\|"whiteout"]` | Session RAM (backed by `SolidHoldOverlay` / `DimOverlay`; clean reset on boot!) |
| **Palette & Hue** | `apply_bg: bool`, `keep_palette: dict[str, bool]`, `active_palette: dict[str, str \| None]`, `param_base_hue: dict[str, float]`, `hue_shift: dict[str, float]`, `palette_cycle_pool: list[str]` | Preferences (`apply_bg`, `keep_palette`, pool) in `live_settings.json`; active live overrides in session RAM |
| **Break / Drop / Hit Scene Stack** | `break_active: bool`, `break_latch: bool`, `drop_active: bool`, `hit_scene_active: dict[str, bool]`, `queued_scene: { scene_id, zone_id } \| None`, plus internal `_momentary_restore_stack` (ordered per-virtual base effect snapshots for full-scene swaps!) | Session RAM — survives browser refresh/disconnect; deterministic release even under concurrent Auto-Breakdown + manual Break + Hit Scene! |
| **Hold-to-FX / Overlays** | `active_holds: dict[str, HoldState]` (`pad_id`, `zone_id`, `latched`, `started_at`) backed directly by named `OverlayLayer`s | Session RAM — synced to all clients |
| **Automations & Cyclers** | `auto_breakdown_engaged: bool`, `palette_cyclers: dict[str, CyclerState]`, `scene_cyclers: dict[str, CyclerState]` | Session RAM — run on a lightweight backend asyncio task (20 Hz tick + audio event listener) so they work even if `/control` is closed or open on 2 devices! |

#### Deterministic Modifier Composition Pipeline (`compose_effect_config`)
Whenever a scene activates OR any live state changes, `LivePerformanceManager.recompose(scope)` runs a single pure, deterministic pipeline per affected virtual:

```
base_config (virtual._base_effect_config — untouched!)
  │
  ├─ 1. Genre Pack `effect_feel` overrides (from Plan A2, if packDriveEnergy)
  ├─ 2. Master Energy scaling (Python port of `energy-scaling.js` Plan A2 table:
  │       speed, gap, decay, sens, elements, beat_skip, ambience/BG tuning, optional bri)
  ├─ 3. Break strip-back / Drop boost parameter modifiers (if active & no Break/Drop scene override)
  ├─ 4. Active Palette + Parametric OKLCH resolver + Apply BG + `palette_slots` locks
  │       (when Keep Palette / active palette override is set for this virtual's zone)
  ├─ 5. Live Palette Hue Shift (`-180°..+180°` rotation across non-locked color keys)
  │
  └─> virtual.apply_runtime_effect_config(effective_config)
        (in-place, zero disk write, zero effect restart!)
```

> **Why this eliminates race conditions permanently:** Because `effective_config` is always recomputed from immutable `(base_config, state)` rather than mutating/snapshotting live `effect.config`, there is **nothing to drift, compound, or corrupt** — whether you press Break during Hue Shift, release Hold-Dim during Auto-Breakdown, or refresh the browser mid-Drop!

#### Backend Auto-Breakdown / Auto-Drop & Cue-on-Drop Reactor
- `LivePerformanceManager` subscribes directly to `Event.GRAPH_UPDATE` (or directly reads audio envelope transitions on `AudioAnalysisSource`) inside Python — **zero browser dependency**:
  - When `auto_breakdown` is ON and `energy_state == "breakdown"` holds past debounce → engages `break` atomically.
  - When `drop_now` fires → executes `queued_scene` (if `cue_on_drop`), fires `Drop Flash` (`Flash` oneshot), and releases `auto_breakdown` / triggers `auto_drop` in one serialized asyncio lock.
- Eliminates browser tab-throttling latency and eliminates duplicate firing when two `/control` tabs are open.

---

## 4. API & Real-Time Multi-Client Sync (`ledfx/api/live_state.py`)

### Endpoints
1. **`GET /api/live_state`**:
   - Returns full `PerformanceState` + active overlays + active scene IDs per layout. Called once on `/control` connect/reconnect.
2. **`PATCH /api/live_state`**:
   - Atomic partial update (e.g. `{ "hype": 78 }`, `{ "hue_shift": { "__all__": 45 } }`, `{ "master_blackout": true }`, `{ "active_palette": { "pair-i": "Sandwell II" } }`).
   - Acquires a single `asyncio.Lock`, updates state, recomposes affected virtuals / updates overlays in-process (~1–3 ms total!), persists preference fields if changed, and broadcasts `Event.LIVE_STATE_UPDATE`.
3. **`POST /api/live_state/action`**:
   - Structured imperative live commands:
     - `activate_scene`: `{ scene_id, zone_id, keep_palette?, transition_ms? }` — stops stale zone virtuals, activates scene with pre-composed modifiers in **one atomic call** (replacing the 5-step browser waterfall!).
     - `hold_start` / `hold_end` / `hold_toggle`: `{ pad_id, zone_id, latched? }` — manages `hold-blackout`, `hold-dim`, `hold-blinder`, `hold-strobe`, `buildup`, `hit-scene`, `bloom`, `punch`, `flash`.
     - `break_set` / `drop_set` / `queue_scene` / `clear_queue`.
     - `cycler_set` (palette/scene cycler start/stop/config).

### WebSocket Sync (`ledfx/events.py` + `ledfx/api/websocket.py`)
- Add `Event.LIVE_STATE_UPDATE = "live_state_update"` in `ledfx/events.py` (uses reliable `_control_queue`, not dropped like visual frames).
- Also emit `Event.LIVE_STATE_UPDATE` when `PUT /api/live_settings` updates `live_settings`.
- In `/control` (`ledfx_control/performance.js`), subscribe to `live_state_update` alongside `graph_update` and `visualisation_update` (`id: 3`):
  - Laptop + iPad/phone stay 100% in sync (Hype dial, Blackout/Whiteout buttons, latched Hold pads, active Palette, Hue Shift, queued scene, Break/Drop indicators).
  - Future WebMIDI (APC40) or Pro DJ Link backend integrations just call `ledfx.live_state` methods directly — the UI updates automatically!

---

## 5. Incremental 4-Phase Rollout (Zero Big-Bang Risk)

Each phase ships independently, leaves `/control` working at every commit, and progressively retires brittle frontend hacks:

### Phase 1 — Named Persistent Overlays (`ledfx/effects/overlays/`, `/api/overlays`)
- Implement `OverlayLayer`, `SolidHoldOverlay`, `DimOverlay`, `StrobeOverlay`, and `Virtual.set_overlay()` / `release_overlay()`.
- Migrate `/control`'s **Master & Deck Blackout/Whiteout**, **`hold-blackout`**, **`hold-blinder`**, **`hold-dim`**, and **`hold-strobe`** to `/api/overlays`.
- **Immediate wins**: fixes 60s latched hold expiry, fixes `clear_oneshots` collision, eliminates destructive Whiteout/Blackout `singleColor` replacement, eliminates 20 req/s HTTP strobe jitter, and survives browser refresh cleanly (client queries `GET /api/overlays` on load).

### Phase 2 — Non-Destructive Base vs. Effective Config & Atomic Scene Activation
- Add `Virtual._base_effect_config`, `Virtual.apply_runtime_effect_config()`, and `Scenes.is_active()` / `Scenes.create()` base-config awareness.
- Add `POST /api/live_state/action` (`activate_scene`) + `PATCH /api/virtuals/batch_runtime` (or `PATCH /api/live_state` runtime patch).
- **Immediate wins**: eliminates `virtuals.json` write floods during live drags, fixes `Scenes.is_active()` & Scene Designer pollution, prevents `restarts_effect()` flicker on non-tube effects during palette/hue changes, and kills the 50–300 ms scene-switch flash.

### Phase 3 — Backend `LivePerformanceManager`, Scaling/Palette Composer & WS Sync
- Port the Plan A2 declarative scaling table + `buildColorPatch()` / OKLCH parametric resolver / Hue Shift to Python (`ledfx/live_state.py`, `ledfx/palettes_engine.py`) with cross-language parity tests against JS!
- Move Master Energy, Palette/Hue/Keep Palette, Break/Drop/Hit Scene momentary stack, Scene Queue, and Auto Breakdown/Drop reactor to `LivePerformanceManager`.
- Wire `Event.LIVE_STATE_UPDATE` WS subscription in `/control` and migrate `localStorage['ledfx_hype_state']` / `ledfx_keep_palette_map` / `ledfx_apply_bg` once into `live_settings.json`.
- **Immediate wins**: full multi-client sync (laptop + tablet), browser-refresh/crash immunity, zero JS snapshot/restore race conditions, and ~1,200+ lines of fragile JS race-guard code deleted from `hype-drop.js` / `hits.js` / `palettes.js`.

### Phase 4 — Creative Overlays (`SparkleOverlay`, `BuildRiserOverlay`, `BlackoutCarveStrobeOverlay`) & Server-Side Cyclers
- Move `buildup` onto `BuildRiserOverlay` (zero 200 ms `PUT` bursts).
- Expose toggleable/momentary **Overlay Pads** in `/control` (Sparkles, Blackout Strobe Carve, Tint/Wash, Build Riser) that persist across scene changes.
- Move Palette Cycler, Scene Cycler, and Smooth Parametric Hue Drift onto a backend asyncio loop (clocked to `active_bpm` / audio onset / future Pro DJ Link).

---

## 6. Verification Plan

1. **Backend Unit Tests (`tests/test_overlays_and_live_state.py`)**:
   - **Overlay idempotency test**: calling `overlay.apply()` multiple times between `update()` ticks produces identical output on split segments and Sim View preview.
   - **Overlay layering & selective release test**: stack `DimOverlay` + `StrobeOverlay` + `SolidHoldOverlay(blinder)`, release only `blinder` with `fade_ms=200`, verify `Dim` and `Strobe` remain intact and `blinder` fades smoothly from current weight.
   - **Scene-switch persistence test**: activate Scene A → enable `SparkleOverlay` + `DimOverlay` → activate Scene B → verify overlays remain active and Scene B's first frame is already Hype/Palette-composed.
   - **Non-destructive config test**: apply Hype + Hue Shift + Break → assert `virtual._base_effect_config` and `entry.effect` are unchanged, `config_store.request_save` was NOT called, `Scenes.is_active(scene_id)` remains `True`, and releasing Break restores exact pre-Break effective config.
   - **Concurrent action stress test**: interleave rapid `break_start`, `drop_start`, `hit_scene_start`, `activate_scene`, `break_end`, `hit_scene_end` under asyncio and assert final virtual state matches base state with zero orphaned effects.
   - **JS↔Python parity test**: run the same fixture matrix of palettes, OKLCH parametric recipes, `palette_slots`, and Energy scaling inputs through both `node --test` and Python `pytest` and assert identical RGB/parameter patches.
2. **Multi-Tab Manual Verification in `/control`**:
   - Open two browser tabs to `/control`; move Master Energy, latch `Hold Blinder`, toggle `Blackout`, shift Base Hue, and queue a scene in Tab 1 → verify Tab 2 mirrors every state within `<50 ms`, and refreshing both tabs preserves live state without glitching the tubes.

---

## 7. Open Decisions to Confirm Before Coding

1. **Execution order relative to Plan A2**: Should we land **A2 Wave 1** (the declarative scaling metadata table) *before* **A3 Phase 3** (porting scaling to Python)? *(Recommended: **Yes!** That way Python ports the clean, bug-free metadata table once instead of porting the old buggy inline arrays — while **A3 Phase 1 (Persistent Overlays)** has zero dependency on A2 and can start anytime!)*
2. **Scene Designer editing while Live Modifiers are active**: When you open a scene in **Scene Designer** while Master Energy is at `85%` or Live Hue Shift is `+60°`, Scene Designer should edit the **canonical `_base_effect_config`** (not the runtime-shifted values) — with an optional badge showing `"Live modifiers active (Energy 85%, Hue +60°)"` and a button to temporarily preview raw base. Sound right? *(Recommended: Yes — prevents accidentally baking Peak speed or temporary hue shifts into saved scenes.)*
3. **Fallback / `file://` compatibility**: `/control` currently loads from `http://.../control` (live server) and works via `file://` pointing at `localhost:8888`. Keeping `/api/live_state` and `/api/overlays` standard REST + WS on the same host preserves `file://` compatibility automatically.
4. **Master Blackout / Whiteout on reboot**: Should Blackout/Whiteout reset to `OFF` on LedFx restart (so a freshly booted rig isn't mysteriously dark), while Master Energy %, Keep Palette, and Apply BG persist? *(Recommended: Yes — ephemeral holds/blackouts reset on boot; preferences persist in `live_settings.json`.)*
