# Performance Optimizations

Audit of real performance bottlenecks across `/control` (desktop & mobile) and the LedFx Python backend.

---

## Completed

### 1. Smart `visualisation_update` & `graph_update` WebSocket Subscriptions
- **Files**: `ledfx_control/performance.js`
- **Changes**:
  - Added `needsVisSubscription()` + `desiredVisSubMode()` (`'off' | 'sim' | 'all'`) in `syncVisSubscription()`, wired to tab switches (`#tabs`), Sim/Real view toggle (`#viewModeBtn`), `visibilitychange`, and WebSocket reconnects. Unsubscribes whenever no pixel preview is visible, and filters `{ is_device: false }` in **Sim View** so physical device frames aren't redundantly encoded and streamed alongside virtual frames.
  - Added `needsGraphSubscription()` / `syncGraphSubscription()` so hidden browser tabs pause `graph_update` (and allow LedFx's audio keep-alive to sleep) unless background audio automation (`autoBpm`, `autoBreakdown`, `autoDrop`, `autoDropFlash`, queued drop scene, or audio-peak palette cycler) is active.

### 2. Canvas Reflow Elimination, Caching, FPS Caps & Mobile DPR Cap
- **Files**: `ledfx_control/previews.js`, `ledfx_control/audio-eq.js`, `ledfx_control/control.css`, `ledfx_control/performance.js`
- **Changes**:
  - Replaced per-frame `canvas.clientWidth` / `clientHeight` layout reads in `renderTubeCanvas()` and `drawLayoutPreview()` with a shared `ResizeObserver` cache (`getCanvasCssSize()`).
  - Cached `getTubeDevices()` (`getTubeDevicesCached()`, 500 ms TTL) instead of re-filtering and sorting on every animation frame.
  - Replaced per-fixture `ctx.createRadialGradient(...)` allocations in the DMX spotlight preview loop with fast concentric alpha fills.
  - Capped live canvas DPR to `1` on narrow/mobile screens (`<= 680px`, `2` on desktop) across `previews.js`, `#hdrSpecCanvas`, and `#specCanvas` (up to 75% fewer pixels filled on 2x/3x phones).
  - Throttled `#hdrSpecCanvas` redraws to ~30 fps on desktop (`33 ms`) and ~20 fps on mobile (`50 ms`), and capped `scheduleTubePreview()` to ~30 fps on desktop (`33 ms`) and ~22 fps on mobile (`45 ms`).
  - Skipped redundant hover scene preview redraws when `frameIdx === lastFrameIdx` (the synthetic clip is 15 fps, eliminating 4× redundant `requestAnimationFrame` draws).
  - Switched the 60 ms top VU meter (`#eFill`) from `style.width` to `clip-path: inset(...)` to eliminate per-tick layout reflow while preserving the `100vw` green/amber/red thresholds.

### 3. Backend Python Hot-Path Trims
- **Files**: `ledfx/events.py`, `ledfx/virtuals.py`, `ledfx/effects/melbank.py`
- **Changes**:
  - Added `Events.has_other_listeners()` and short-circuited `Virtual._fire_update_event()` whenever no `VISUALISATION_UPDATE` client and no other `VIRTUAL_UPDATE` listener is registered — skipping per-frame pixel remaps, `.copy()`, `_oneshots` compositing, and event-loop dispatch when nobody is watching.
  - Replaced two boolean-mask array allocations in `Virtual.assemble_frame()` with in-place `np.clip(..., out=frame)` and combined `max_brightness * global_brightness` into a single `np.multiply` pass.
  - Gated `Melbanks.send_melbank_event()` on `has_listeners(Event.GRAPH_UPDATE)`, cached `Melbank.melbank_frequencies_list` (avoiding `.tolist()` allocations on every broadcast), and throttled UI `GraphUpdateEvent` broadcasts to ~30 Hz (`1 / 30` s per melbank, immediately bypassing throttle on `drop_now`) while keeping internal audio analysis & beat/gate detection running at full hop rate.

### 4. DMX Tab In-Place DOM Updates
- **File**: `ledfx_control/dmx.js`
- **Change**: Added structural signature tracking (`lastDmxStructKey`) + cached element references (`dmxCellCache`, `dmxBarCache`) in `renderDmxUI()` and `updateDmxLiveValues()`. Routine 600 ms polls now update channel readouts, fill heights, top swatch bars, inspector dot, and faders in-place with zero `innerHTML` rebuilds, and skip polling while `document.hidden`.

### 5. Background Timer Gating
- **File**: `ledfx_control/performance.js`
- **Change**: Gated the 1 s `updateStatus` / cycler countdown interval on `!document.hidden` so backgrounded mobile/desktop tabs stay idle.

---

## Remaining Optimizations (Optional / Future)
- **Binary WebSocket preview frames (`ledfx/api/websocket.py`)**: Adopt `binary: true` subscriptions per visible virtual to bypass base64 encoding and `JSON.parse` completely.
- **Optional Low-Bandwidth / Mobile Preview toggle in Settings**: Cap preview FPS further or pause live canvas previews automatically on phones.
