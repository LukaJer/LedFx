# Per-Scene Effect Color Palette Slot Mapping & Lock

> **Status: Implemented** (`ledfx_control/palettes.js`, `ledfx_control/scenes-virtuals.js`, `ledfx_control/scene-designer.js`, `ledfx_control/control.css`, `ledfx-control.html`).

Implementation plan for allowing individual effect color fields in Scene Designer / effect settings to choose which semantic palette slot they read from (`Auto`, `BG`, `Low`, `Low-Mid`, `High-Mid`, `High`) or lock (`Fixed`) against palette changes.

## Motivation

Currently, `buildColorPatch()` in `ledfx_control/performance.js` maps each effect's color fields automatically (e.g., `tube_echo` binds `bloom_color` to `bloom_trigger`). If `bloom_trigger` is `lows`, `bloom_color` is forced to the palette's `low` color even when the user wants it to read `high` or `high_mid`, or wants a specific color (e.g., `#000000` carve/shadow or pure white flash) to stay untouched across palette switches.

## Design Decisions

- **Slot choices**: `Auto` (showing resolved default, e.g. `Auto (High)`) + the 5 direct semantic slots (`BG`, `Low`, `Low-Mid`, `High-Mid`, `High`).
- **Lock control**: Dedicated lock toggle icon (`🔓` / `🔒`) on the color row instead of a dropdown entry.
- **Manual hex edits**: Picking a custom hex in the color picker does **not** auto-lock; a color is only locked when explicitly toggled.
- **Scope**: Per-scene / per-virtual (stored in `effect.config.palette_slots`).
- **UI**: Compact inline controls on each color row (`[■] [Auto (High) ▾] [🔓]`), replacing the always-visible hex label (hex remains in the swatch hover tooltip and color picker).

---

## Implementation Plan

### 1. Data Model (Zero Backend Schema Changes)
- Store overrides inside `effect.config.palette_slots` as a sparse `{ [colorKey]: slot }` dictionary, e.g.:
  ```json
  "palette_slots": {
    "bloom_color": "high_mid",
    "base_color": "fixed"
  }
  ```
- `PluginConfig` (`extra="allow"` in `ledfx/configuration/plugin.py`) preserves unknown UI-only keys automatically across `Effect.update_config()`, `PUT /virtuals/{id}/effects`, `scenes.json`, `virtuals.json`, `Keep Palette`, and scene copies/variants.
- Valid values: `'bg'`, `'low'`, `'low_mid'`, `'high_mid'`, `'high'`, `'fixed'`. Absent key = `Auto`.
- Always send the full updated `palette_slots` dict on `PUT /virtuals/{id}/effects` (including `{}` when all overrides are cleared) so removed overrides are cleared on the running virtual.

### 2. Palette Resolution (`ledfx_control/palettes.js`)
- **`buildColorPatch(effType, effConfig, colors, opts)`**:
  - After computing the default patch (unless `opts?.ignoreSlotOverrides` is true), apply `effConfig.palette_slots`:
    - `'fixed'` / `'locked'` → `delete patch[colorKey]` (protected from palette clicks, Palette Cycler, `Keep Palette`, Hue Shift, and Scene Designer palette bar).
    - `'bg'` → `patch[colorKey] = cBg` when `applyBg` is ON; otherwise omit (`delete patch[colorKey]`).
    - `'low' | 'low_mid' | 'high_mid' | 'high'` → `patch[colorKey] = pickBandColor(pal, slot, roleMap)`.
- **`resolveAutoPaletteSlotMap(effType, effConfig)`**:
  - Calls `buildColorPatch()` with a 9-color sentinel palette (`bg`, `low`, `low_mid`, `high_mid`, `high`, and 4 `alt` slots; `applyBg: true, ignoreSlotOverrides: true`) to resolve each color field's live `Auto` slot (`BG`, `Low`, `Low-Mid`, `High-Mid`, `High`, or `* Alt`) with zero duplicated mapping logic.

### 3. Scene Designer & Effect Field UI (`ledfx_control/scenes-virtuals.js`, `ledfx_control/scene-designer.js`, `ledfx_control/control.css`)
- Add `'palette_slots'` to `SE_SKIP_KEYS` in `scenes-virtuals.js` so it never renders as a raw text input.
- Update color field rows in `renderSingleEffectField()` from `[■] #ff00aa` to:
  ```
  [■]  [Auto (High) ▾]  [🔓]
  ```
  - **Swatch (`[■]`)**: Opens the color picker as before (hex shown on hover `title`).
  - **Slot `<select>`**: Options `Auto (<resolved>)`, `BG`, `Low`, `Low-Mid`, `High-Mid`, `High`. Subtle highlight (`.is-custom`) when overridden; disabled/dimmed while locked.
    - Changing the slot updates `draft.config.palette_slots` and immediately previews the resulting color from the card's active palette (`draft._paletteName` in `PALETTES`, falling back to `curPalette`) if available.
    - Changing a trigger/band dropdown on the same virtual (e.g. `bloom_trigger`, `trigger_source`) live-refreshes the `Auto (...)` labels on that virtual's color rows.
  - **Lock button (`🔓` / `🔒`)**: Toggles `'fixed'` in `palette_slots`, caching the previous non-fixed slot in `data-prev-slot` so unlocking restores it cleanly.
- In `scene-designer.js`:
  - Pass `{ ignoreSlotOverrides: true }` in `effectSupportsPalette()` so the Palette bar stays visible even when all color fields on a virtual are locked.
  - Show `'All colors on this virtual are locked'` toast if applying a palette produces an empty patch on a palette-capable effect.

### 4. Cache-Busters, Verification & Docs
- Bump `?v=sdXX` in `ledfx-control.html` for `control.css`, `scenes-virtuals.js`, `performance.js`, `scene-designer.js`.
- Run `node --check` on all edited JS files and a Node unit check covering `buildColorPatch` / `resolveAutoPaletteSlotMap` (`bg` + `applyBg`, all 4 band slots, `fixed` lock, `tube_echo`, `roleMap`).
- Update `TODO.md`, `todo_board.html`, and `AGENTS.md` once implemented.
