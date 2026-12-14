# Performance Optimizations

Audit of real performance bottlenecks across `/control` (desktop & mobile) and the LedFx Python backend.

---

## Completed

### 1. Smart `visualisation_update` WebSocket Subscription
- **Files**: `ledfx_control/performance.js`
- **Change**: Added `needsVisSubscription()` + stateful `_visSubscribed` guard in `syncVisSubscription()`, wired to tab switches (`#tabs`), `visibilitychange`, and WebSocket reconnects.
- **Impact**: Automatically unsubscribes from `visualisation_update` whenever the active tab has no visible pixel preview (`EQ & Spectrum`, `Palette Lab`, `Live Settings`, `DMX`, `Settings`) or the browser tab is backgrounded — cutting hundreds of JSON/base64 pixel frames per second over Wi-Fi and eliminating background CPU/battery drain on mobile.

### 2. Canvas Reflow Elimination, Caching & Mobile DPR Cap
- **Files**: `ledfx_control/previews.js`, `ledfx_control/audio-eq.js`
- **Changes**:
  - Replaced per-frame `canvas.clientWidth` / `clientHeight` layout reads in `renderTubeCanvas()` and `drawLayoutPreview()` with a shared `ResizeObserver` cache (`getCanvasCssSize()`).
  - Cached `getTubeDevices()` (`getTubeDevicesCached()`, 500 ms TTL) instead of re-filtering and sorting on every animation frame.
  - Replaced per-fixture `ctx.createRadialGradient(...)` allocations in the DMX spotlight preview loop with fast concentric alpha fills.
  - Capped live canvas DPR to `1` on narrow/mobile screens (`<= 680px`, `2` on desktop) across `previews.js`, `#hdrSpecCanvas`, and `#specCanvas` (up to 75% fewer pixels filled on 2x/3x phones).
  - Throttled `#hdrSpecCanvas` redraws to ~30 fps on desktop (`33 ms`) and ~20 fps on mobile (`50 ms`).

### 3. Backend Python Hot-Path Trims
- **Files**: `ledfx/events.py`, `ledfx/virtuals.py`, `ledfx/effects/melbank.py`
- **Changes**:
  - Added `Events.has_other_listeners()` and short-circuited `Virtual._fire_update_event()` whenever no `VISUALISATION_UPDATE` client and no other `VIRTUAL_UPDATE` listener is registered — skipping per-frame pixel remaps, `.copy()`, `_oneshots` compositing, and event-loop dispatch when nobody is watching.
  - Gated `Melbanks.send_melbank_event()` on `has_listeners(Event.GRAPH_UPDATE)` and throttled UI `GraphUpdateEvent` broadcasts to ~30 Hz (`1 / 30` s per melbank, immediately bypassing throttle on `drop_now`) while keeping internal audio analysis & beat/gate detection running at full hop rate.

### 4. DMX Tab In-Place DOM Updates
- **File**: `ledfx_control/dmx.js`
- **Change**: Added structural signature tracking (`lastDmxStructKey`) + cached element references (`dmxCellCache`, `dmxBarCache`) in `renderDmxUI()` and `updateDmxLiveValues()`. Routine 600 ms polls now update channel readouts, fill heights, top swatch bars, inspector dot, and faders in-place with zero `innerHTML` rebuilds, and skip polling while `document.hidden`.

### 5. Background Timer Gating
- **File**: `ledfx_control/performance.js`
- **Change**: Gated the 1 s `updateStatus` / cycler countdown interval on `!document.hidden` so backgrounded mobile/desktop tabs stay idle.

---

## Remaining Optimizations (Optional / Future)
- **Avoid duplicate device + virtual visualization streams (`ledfx/core.py`)**: Allow clients to opt out of `DEVICE_UPDATE` frames when virtual frames already cover the active preview.
- **Optional Low-Bandwidth / Mobile Preview toggle in Settings**: Cap preview FPS or pause live canvas previews automatically on phones.
