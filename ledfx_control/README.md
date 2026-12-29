# `ledfx_control/` Module Map

Plain vanilla JS/CSS loaded via `<script defer>` in [`ledfx-control.html`](../ledfx-control.html) (no bundler; works over HTTP `/control` and `file://`).
Keep this table updated whenever scripts are added, reordered, or split.

## Load Order (`ledfx-control.html`)

| # | File | Responsibility | Key Shared Globals |
|---:|---|---|---|
| 0 | `control.css` | Stylesheet (responsive desktop + `<=680px` mobile) | — |
| 1 | `color-utils.js` | Shared hex/CSS color parsing, sanitization, HSL/HSV conversion, hue shifting | `HEX6_RE`, `normHex()`, `_safeCssColorVal()`, `_resolveCssColorToHex()`, `hexToHsl()`, `hslToHex()`, `hexToHsv()`, `hsvToHex()`, `shiftHexHue()` |
| 2 | `core.js` | API/WS client, state caches, toast/modal helpers, tube device discovery, semantic roles & portable scene resolution (`ledfx/roles.py` mirror) | `api()`, `devicesCache`, `virtualsCache`, `scenesCache`, `layoutsCache`, `getTubeDevices()`, `invalidateTubeDevicesCache()`, `CANONICAL_ROLES`, `effectiveSemanticRoles()`, `resolveSceneForLayout()`, `isPortableScene()` |
| 3 | `effect-layouts.js` | Declarative field grouping, labels, and tooltips for Scene Designer | `EFFECT_FIELD_LAYOUTS` |
| 4 | `scenes-virtuals.js` | Main/deck scene grids, virtuals management, modular effect field form builder | `wireEffectFields()`, `wireGradientFieldRow()`, `wireColorFieldRow()`, `attachPaletteSlotBadge()` |
| 5 | `tubes-virtuals.js` | **Tubes** tab (`Tube Virtuals` & `Physical Tubes`, RGBW/gamma, WLED firmware UI) | `renderPhysicalTubes()`, `renderTubeCardHtml()`, `renderWledFirmwareDrawerHtml()` |
| 6 | `palettes.js` | 4-band & OKLCH parametric palette engine, swatches, slot mapping | `buildColorPatch()`, `resolveAutoPaletteSlotMap()` |
| 7 | `energy-scaling.js` | Declarative Master Energy scaling curves (mirrors `ledfx/energy_scaling.py`) | `KEY_ROLE_DEFAULTS`, `EFFECT_SCALING_OVERRIDES` |
| 8 | `performance.js` | Live performance helpers, cyclers, vibe macros, quick toggles | — |
| 9 | `hits.js` | Hold-to-FX pads, Break/Drop/Hit scene triggers, **Live Settings** hit UI | `hitDownSingleZone()`, `dispatchHoldStartAction()`, `renderLiveHitSettingsUI()` |
| 10 | `palette-lab.js` | **Palette Lab** tab (`Color` / `Parametric` subtabs, Gradient/Curve Editor) | — |
| 11 | `audio-eq.js` | **EQ & Spectrum** tab, 5-band EQ, Beat Gate & Timing, live spectrum | `hdrSpecCanvas` rendering |
| 12 | `previews.js` | Live 2D tube & DMX spotlight previews, multi-layout deck cards, Tube Optics | `drawTubePreview()`, `renderTubeCanvas()`, `mapVirtualFrameToDevicePixels()`, `getCanvasCssSize()` |
| 13 | `hype-drop.js` | Master Energy dial, Genre Packs, server `live_state` WS sync | `applyServerLiveState()`, `syncLiveGlobalFromServer()`, `syncLiveZonesFromServer()`, `liveState` |
| 14 | `setups.js` | Named Rig Setups manager, Whole-Rig spatial deck state, Multi-Zone Cues bar & snapshot capture | `loadSetupsAndCues()`, `syncSetupsFromLiveState()`, `wholeRigState`, `getSyntheticWholeRigProfile()` |
| 15 | `scene-designer.js` | **Scene Designer** tab, hover preview popover, Copy/Paste FX, raw-base toggle | — |
| 16 | `dmx.js` | **DMX** tab (`Patched Devices`, `DMX Virtuals`, `Device Types`, Address Map) | `renderDmxUI()` |
| 17 | `command-palette.js` | Quick Command Palette (`Ctrl+K` / `/`) | — |
