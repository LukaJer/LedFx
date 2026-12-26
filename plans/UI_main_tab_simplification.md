# Main Tab UI Simplification — Live Control Ergonomics

> **Status:** Ideas & design notes (non-destructive, zero backend changes required for most items)
> **Context:** Snapshot of current library & `/control` Main tab ([ledfx-control.html](../ledfx-control.html#L174-L309)):
> - **205 scenes** (top tags: `dynamic` 75, `house` 54, `chill` 46, `trippy` 41, `techno` 36, `industrial` 28, `hypnotic` 24, `peak` 22, `dark` 20)
> - **71 palettes** (64 Color + 7 Parametric; **47 ungrouped** color palettes; Genre Packs contain **19–37 palettes** each: `techno` 37, `house` 25, `dnb` 23, `warehouse` 19)

---

## 1. Tame the Scene Wall (205 Scenes)

- **Quick Vibe / Energy Filter Pills in the Scenes header**:
  - `★ Setlist | Chill | Groove | Peak | Dark | Trippy | All` (backed by existing `scene_tags`).
  - One click narrows a 50–60 scene layout down to 8–12 immediately playable tiles.
- **Curated "Live Setlist / Favorites" Bank (`★`)**:
  - Pin **8–16 go-to scenes** per Genre Pack (or per night) and show *only* those by default.
  - Keep a single `Show All (N)` toggle (plus future `Ctrl+K` Command Palette) for digging deeper without cluttering the live grid.
- **Merge Redundant Speed / Intensity Variants** *(Track B2)*:
  - Collapse scenes that only differ by speed, brightness, or decay once Master Energy + Plan A2.1 scaling reliably handles the Chill → Peak sweep.

---

## 2. Tame the Palette Wall (71 Palettes, 19–37 per Genre Pack)

- **Segmented Tabs Instead of Side-by-Side Boxes**:
  - Replace the cramped side-by-side `Color Palettes | Parametric` split (`#mainPalSplitBoxes`) with a compact header pill: `Core (8) | Parametric (7) | All (64)`.
  - **Parametric (7 recipes) + Base Hue slider** can cover dozens of static color palettes live — making Parametric either a default view or a compact 1-row strip dramatically reduces tile count.
- **Core Picks vs. "More in Pack" Drawer**:
  - Currently packs like `techno` (37) and `house` (25) still produce a wall of tiles.
  - Surface **6–8 Core palettes** per pack at the top and tuck the rest under a collapsed `More in Pack (N) ▸` drawer.
- **Group the 47 Ungrouped Palettes**:
  - Grouping related colorways into variants lets re-click cycling replace 3–4 separate tiles with 1 tile.
- **Compact Swatch-Only Pills**:
  - Tighter color-bar pills with short labels (or active/hover name) instead of tall multi-line tiles.

---

## 3. Declutter Main Tab Chrome (Instant Vertical Relief)

- **Remove or Tuck Static Help Paragraphs**:
  - Vibe Macros (2 lines), Palette Cycler (`.pal-help`, 4 lines), and Hold-to-FX Pads (2 lines) permanently occupy vertical space on the Main tab. Move them into `?` tooltips or remove them.
- **Collapse Cycler & Timing Rows Until Needed**:
  - Show a compact `[Scene Cycle: OFF ▾]` / `[Pal Cycle: OFF ▾]` pill inline in the card header.
  - Expand the divider / mode / shuffle / `All` / `None` controls only when Cycle is enabled or toggled open.
  - Similarly tuck `QNT / INT / TRANS` + `Perform-Lock` into a compact bar or expandable row on Hold-to-FX Pads.
- **Demote or Collapse Vibe Macros**:
  - Since **Genre Packs + Master Energy + Palettes** already handle mood, speed, and sensitivity, Vibe Macros sitting *above* Scenes pushes the primary scene grid down.
  - Move Vibe Macros below Scenes, or make it collapsible/optional in **Settings**.

---

## 4. "Gig / Compact Density" Toggle (Zero-Scroll Single Screen)

A single `Compact` toggle in the top chrome that switches `/control` into a zero-scroll live layout:
1. Hides help paragraphs, `Update Scene`, `Hit Settings →`, and collapsed cycler config rows.
2. Defaults Scenes to `★ Setlist` (top 8–16) and Palettes to `Core` (top 8) or `Parametric (7) + Base Hue`.
3. Fits **Master Energy + Tube Preview + Scenes + Palettes + Hold-to-FX Pads** cleanly on a single screen with zero scrolling.

---

## Recommended Starting Slice (Highest Bang-for-Buck)

1. **Vibe/Favorites filter pills** on the Scenes card.
2. **Tabbed `Core | Parametric | All`** Palette box (replacing side-by-side split).
3. **Tuck static help paragraphs + collapse Cycler rows** when OFF + move Vibe Macros below Scenes.
