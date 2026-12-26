# `ledfx_control/` Module Map

Plain vanilla JS/CSS loaded via `<script defer>` in [`ledfx-control.html`](../ledfx-control.html) (no bundler; works over HTTP `/control` and `file://`).
Keep this table updated whenever scripts are added, reordered, or split.

## Load Order (`ledfx-control.html`)

| # | File | Responsibility | Key Shared Globals |
|---:|---|---|---|
| 0 | `control.css` | Stylesheet (responsive desktop + `<=680px` mobile) | — |
| 1 | `core.js` | API/WS client, state caches, toast/modal helpers, tube device discovery | `api()`, `devicesCache`, `virtualsCache`, `scenesCache`, `layoutProfilesCache`, `getTubeDevices()`, `invalidateTubeDevicesCache()`, `_safeCssColorVal()` |
| 2 | `effect-layouts.js` | Declarative field grouping, labels, and tooltips for Scene Designer | `EFFECT_FIELD_LAYOUTS` |
| 3 | `scenes-virtuals.js` | Main/deck scene grids, virtuals management, effect field form builder | `wireEffectFields()`, `_resolveCssColorToHex()` |
| 4 | `tubes-virtuals.js` | **Tubes** tab (`Tube Virtuals` & `Physical Tubes`, RGBW/gamma, WLED firmware UI) | `renderPhysicalTubes()` |
| 5 | `palettes.js` | 4-band & OKLCH parametric palette engine, swatches, slot mapping | `buildColorPatch()`, `resolveAutoPaletteSlotMap()`, `normHex()`, `shiftHexHue()` |
| 6 | `energy-scaling.js` | Declarative Master Energy scaling curves (mirrors `ledfx/energy_scaling.py`) | `KEY_ROLE_DEFAULTS`, `EFFECT_SCALING_OVERRIDES` |
| 7 | `performance.js` | Live performance helpers, cyclers, vibe macros, quick toggles | — |
| 8 | `hits.js` | Hold-to-FX pads, Break/Drop/Hit scene triggers, **Live Settings** hit UI | `hitDownSingleZone()`, `renderLiveHitSettingsUI()` |
| 9 | `palette-lab.js` | **Palette Lab** tab (`Color` / `Parametric` subtabs, Gradient/Curve Editor) | `hexToHsl()`, `hslToHex()`, `hexToHsv()`, `hsvToHex()` |
| 10 | `audio-eq.js` | **EQ & Spectrum** tab, 5-band EQ, Beat Gate & Timing, live spectrum | `hdrSpecCanvas` rendering |
| 11 | `previews.js` | Live 2D tube & DMX spotlight previews, multi-layout deck cards, Tube Optics | `drawTubePreview()`, `renderTubeCanvas()`, `mapVirtualFrameToDevicePixels()`, `getCanvasCssSize()` |
| 12 | `hype-drop.js` | Master Energy dial, Genre Packs, server `live_state` WS sync | `applyServerLiveState()`, `liveState` |
| 13 | `scene-designer.js` | **Scene Designer** tab, hover preview popover, Copy/Paste FX, raw-base toggle | — |
| 14 | `dmx.js` | **DMX** tab (`Patched Devices`, `DMX Virtuals`, `Device Types`, Address Map) | `renderDmxUI()` |
| 15 | `command-palette.js` | Quick Command Palette (`Ctrl+K` / `/`) | — |
