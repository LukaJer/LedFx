# Plan: Live Settings Hits Polish, Virtual Pruning, Editor Virtual Picker & Parent/TPL Workflow

Covers the four TODOs added in `fc2d7271`:
1. **Improve Live Settings Hits box** (`ledfx_control/hits.js`, `ledfx_control/control.css`, `ledfx-control.html`)
2. **Prune unused virtuals** (`tools/audit_virtuals.py`, `config/virtuals.json`, `config/layouts.json`, `config/scenes.json`, `config/devices.json`)
3. **Improve virtual selection in editor** (`ledfx-control.html`, `ledfx_control/audio-eq.js`, `ledfx_control/scene-designer.js`, `ledfx_control/tubes-virtuals.js`, `ledfx_control/core.js`, `ledfx_control/control.css`)
4. **Better workflow for Parent/TPL virtuals** (`ledfx/api/layouts.py`, `ledfx/configuration/models.py`, `ledfx_control/core.js`, `ledfx_control/audio-eq.js`, `ledfx_control/scene-designer.js`, `tests/`)

**Hard constraint:** All existing concrete scenes (`config/scenes.json`), layouts (`config/layouts.json`), and active/inherited virtuals (`config/virtuals.json`) must remain unbroken.

---

## Recommended Execution Order

1. **Phase 1 — Live Settings Hits Box** *(Low–Medium, isolated UI-only win)*
2. **Phase 2 — Prune Unused Virtuals** *(Low, cleans up the virtual list before improving pickers)*
3. **Phase 3 — Improve Virtual Selection in Editors** *(Low–Medium, builds on the clean virtual list)*
4. **Phase 4 — Better Parent/TPL Virtual Workflow** *(Medium, backend + UI sync & template management)*

---

## Phase 1: Improve Live Settings → Hits & Hold-to-FX Box *(Done)*

### Current Pain Points
- `#liveHitSettingsRoot` (`ledfx_control/hits.js:968–1325`) renders **5** `.live-hit-box` cards in a 2-column `.live-hit-grid`, leaving an awkward orphan 5th card in row 3.
- `Creative Overlays (Sparkles, Carve Strobe, Wash)` crams **7 rows** for 3 unrelated pads into one tall card while `Build Up` has only 2 rows.
- All 9 range sliders use bare `<input type="range">` inside `.live-set-row` (`126px | 1fr | 56px`, shared with other Live Settings cards) with **no range-end hints** (unlike Effects & Palette Lab, which use `.se-slider-hints`). In a 3-column grid, a 3-column inline row would only leave ~130px for the track — too narrow for two-sided hint labels.

### Changes
1. **Rebalance into 6 single-purpose / balanced cards** (`ledfx_control/hits.js` + `ledfx_control/control.css`):
   - Responsive grid: `repeat(3, minmax(0, 1fr))` on wide desktop (`>= 1240px`), `repeat(2, minmax(0, 1fr))` on medium, `1fr` below `860px` — zero orphan cards.
   - Cards (with matching pad-accent header dots):
     1. **Hold Strobe** (`hold-strobe`) — Color + Use Palette / Link DMX, Rate & Feel, Brightness
     2. **Hold Blinder & Dim** (`hold-blinder`, `hold-dim`) — Blinder Color + Link DMX, Blinder Bri, Release Fade, *(subtle divider)* Hold Dim Level
     3. **Sparkles** (`hold-sparkles`) — Color + Use Palette / Dark Carve, Source & Granularity, Density
     4. **Carve Strobe & Color Wash** (`hold-carve-strobe`, `hold-tint`) — Carve Rate, Carve Duty, *(subtle divider)* Wash Color + Use Palette, Wash Opacity
     5. **Bloom & Punch** (`bloom`, `punch`) — Shared Color Slot + Custom Picker, Punch Fade, Bloom Fade
     6. **Build Up** (`buildup`) — Duration, Extras (Pre-Drop Pulses, Drop Flash, Fire Queue)
   - **Hidden-pad indicator (partial-aware):** Dim an entire `.live-hit-box` with a `Hidden` header pill only when **all** pads in that card are hidden in **Visible Pads**. On combined 2-pad cards where only one pad is hidden (e.g. `hold-dim` or `hold-tint` on Default Master), show a subtle muted `Hidden` pill on that sub-section header/divider rather than dimming the active sibling pad.
2. **Effects-style stacked slider rows with `.se-slider-hints`** (`ledfx_control/hits.js` + `ledfx_control/control.css`):
   - Add a dedicated `.live-hit-slider` block (scoped to `.live-hit-box` so `.live-set-row` on other Live Settings cards is untouched) matching `.se-field` in Scene Designer: label left + monospace value badge right on top, full-width `<input type="range">` in the middle, and `.se-slider-hints` underneath.
   - Render all 9 sliders via `renderHitSliderRowHtml(...)`:
     - `strobeBri` (`20–100%`): `Less bright` ↔ `More bright`
     - `blinderBri` (`20–100%`): `Less bright` ↔ `More bright`
     - `blinderFadeMs` (`0–800ms`): `Hard cut` ↔ `Smooth tail`
     - `dimLevel` (`5–50%`): `Near black` ↔ `Half level`
     - `sparkleDensity` (`10–100%`): `Sparse` ↔ `Dense`
     - `carveDuty` (`15–75%`): `Brief cuts` ↔ `Heavy chop`
     - `tintOpacity` (`15–90%`): `Subtle tint` ↔ `Full wash`
     - `punchFadeMs` (`80–800ms`): `Snappy hit` ↔ `Long tail`
     - `bloomFadeMs` (`300–2500ms`): `Quick bloom` ↔ `Slow swell`
3. **Cache-bust:** Bump `hits.js` and `control.css` `?v=sdXXX` in `ledfx-control.html`.

### Verification
- `node --check ledfx_control/hits.js && bash tools/check_fork.sh`.
- Visual check in `/control` → Live Settings → Hits & Hold-to-FX at desktop (`>=1240px`), medium, and narrow widths.

---

## Phase 2: Prune Unused Virtuals *(Done)*

### Verified Audit Snapshot (`config/virtuals.json`: 55 virtuals stored as a JSON list, 13,919 lines; `devices.json`: 35; `layouts.json`: 6; `scenes.json`: 192)
Cross-referencing `virtuals.json`, `layouts.json`, `scenes.json`, `devices.json`, `live_settings.json`, `genre_packs.json`, and `config.json` shows **0 broken references** today and classifies unused entries as:

| Category | Virtual IDs | Verified Status / Action |
|---|---|---|
| **A. Unused logical virtuals** (`0` real scenes, not child-inherited) | `matrixcamtest-restalkohol` (0/0), `rotator3000-2` (0/0), `li-2` (0/0), `roworw` (0 real, 20 empty `{}` snapshots) | **Safe prune candidates** — remove from `config/virtuals.json` (preserving JSON list format), `config/layouts.json` (`libelle`), and empty `{}` keys in `config/scenes.json` after user confirmation. |
| **B. Orphaned legacy `dummy` devices & auto-virtuals** (`0` real scenes, 15–21 empty `{}` snapshots) | `gap-dragonfly`, `gap-matrixcamtest`, `matrixcamtest-mask`, `matrixcamtest-foreground`, `matrixcamtest-background`, `gap-remap`, `remap-mask`, `remap-foreground`, `remap-background` | **Verified 0 external segment references** (not referenced by any other virtual's segments or any layout's segments; only self-segmented). Must be removed from **both** `config/devices.json` and `config/virtuals.json` (otherwise LedFx recreates the device virtual on boot), plus empty `{}` keys in `config/scenes.json`. |
| **C. Child-inherited virtuals** (`0` direct scenes, used via `parent_layout_id: "duo"`) | `pair-ii-copy`, `pair-ii-matrix`, `pair-ii-pillars` | **KEEP** — actively resolved by `pair-ii` via `role_map` when inheriting `duo` scenes. |
| **D. Hardware device virtuals** | `wledbb00`–`wledbb09`, `rgb-par-*`, `washer-drgbw-*`, `superpar-1` | **KEEP** — owned by physical WLED/DMX devices. |
| **E. Stale empty scene snapshots & effect cache bloat** | Empty `{}` entries in `config/scenes.json` (for pruned/device virtuals); up to 52 historical cached `effects` per virtual in `config/virtuals.json` | Strip `{}` entries for pruned virtuals from `config/scenes.json`; optionally prune inactive cached `effects` in `virtuals.json` via a separate flag if desired. |

### Changes
1. Add an offline audit script (`tools/audit_virtuals.py`, read-only by default, `--prune` flag with explicit target list & JSON list/dict preservation) that verifies:
   - Active/inactive layout membership (`layouts.json`)
   - Parent/child `role_map` membership (`layouts.json`)
   - Real (non-empty) vs. empty `{}` scene references (`scenes.json`)
   - External segment references across both `virtuals.json` and `layouts.json`
   - Any mentions in `live_settings.json`, `genre_packs.json`, and `config.json`
2. Run the audit, confirm the exact prune list with the user, execute `--prune`, and validate all modified `config/*.json` files.
3. *(Optional UI enhancement)* Show a subtle **`0 scenes`** indicator in the Tube Virtuals selector option/meta so future unused virtuals stand out immediately.

### Verification
- `python3 tools/audit_virtuals.py` reports 0 broken scene/layout/segment references.
- `bash tools/check_fork.sh` passes and LedFx boots cleanly with zero missing-virtual warnings.

---

## Phase 3: Improve Virtual Selection in Editors *(Done)*

### Current Pain Points
1. **Tubes → Tube Virtuals (`#pane-virtuals`, `#arrVirtSel` in `ledfx_control/audio-eq.js:1699`):** Flat `<select>` dumping all non-DMX virtuals with no grouping by layout, no search, and no tube/scene-count context. *(Note: `refreshArranger` and `#arrVirtSel` live in `ledfx_control/audio-eq.js`, not `tubes-virtuals.js`; `previews.js` and `performance.js` also read `$('#arrVirtSel')?.value`.)*
2. **Scene Designer (`#pane-designer`, `#sdVirtChips` in `ledfx_control/scene-designer.js:1008`):** Flat chip row; checking **Show All Virtuals** appends all other virtuals alphabetically without layout grouping or search, and there is no jump-to-virtual-editor action from a virtual card.
3. **Layout Editor (`#pane-layout`, `#layoutVirtualsBox` in `ledfx_control/core.js:1185` + `ledfx_control/tubes-virtuals.js:5,37`):** Flat chip grid where `layoutVirtDmxOnly` currently defaults to **`true`**, hiding all tube virtuals until the user toggles `DMX Only` off; no search or tube-matching filter.

### Changes
1. **Shared virtual metadata helper** (`ledfx_control/core.js`):
   - `getVirtualMeta(vid)` returning `{ layouts: [...], isTemplate, parentLayoutId, parentVid, childVids, tubeIds, tubeCount, rows, grouping, mapping, sceneCount, isDmx }` computed from `layoutsCache`, `virtualsCache`, and `scenesCache`.
2. **Tubes → Tube Virtuals picker (`ledfx-control.html`, `ledfx_control/audio-eq.js`, `ledfx_control/control.css`):**
   - Add a compact **layout filter strip** (`All`, Templates, each Layout, `Unassigned`) + quick **filter input** above `#arrVirtSel`.
   - Group `#arrVirtSel` options with `<optgroup>` by owning layout (Templates first, then Active Layouts, Inactive Layouts, Unassigned) with concise suffixes: e.g. `Rotator3000 (6t · 46 scenes)`.
   - Add `◀` / `▶` quick-step buttons next to `#arrVirtSel` to cycle through the filtered list cleanly (keeping `#arrVirtSel.value` intact so `previews.js` and `performance.js` continue working unchanged).
3. **Scene Designer virtual selector (`ledfx-control.html`, `ledfx_control/scene-designer.js`, `ledfx_control/audio-eq.js`):**
   - Add a compact inline filter input in the **Layout Virtuals** header (shown when `Show All Virtuals` is on or a layout has `> 6` virtuals).
   - Group chips visually: **In Scene** (active in draft, colored dot) → **Layout Virtuals** → *(when Show All is on)* **Other Layouts** grouped by layout label.
   - Add a tiny `Edit ↗` button on each `.se-vcard` header:
     - For tube virtuals: switches to `#pane-virtuals`, sets `virtViewMode = 'virtuals'` + `syncVirtSubtabs()`, clears any filter hiding `vid`, selects `vid` in `#arrVirtSel`, and calls `loadArrangerFromVirtual(vid)`.
     - For DMX virtuals (`isDmxVirtualId(vid)`): switches to `#pane-dmx` (since DMX virtuals are excluded from `#arrVirtSel`).
4. **Layout Editor virtual selector (`ledfx-control.html`, `ledfx_control/core.js`, `ledfx_control/tubes-virtuals.js`):**
   - Replace the always-on `DMX Only` default with a clear filter bar above `#layoutVirtualsBox`: search input + mutually-clear quick filters (`All` / `Matching Tubes` / `DMX Only`), defaulting to `All` (or `DMX Only` automatically only when editing a DMX-only layout like `dmx-rig`).
   - Show tube count and owning-layout badge on each `.gchip` (e.g. `Duo Pillars · 2t`).

### Verification
- `node --check ledfx_control/core.js ledfx_control/audio-eq.js ledfx_control/scene-designer.js ledfx_control/tubes-virtuals.js && bash tools/check_fork.sh`.
- Manual check of switching/filtering virtuals and `Edit ↗` jumps across all 3 editors.

---

## Phase 4: Better Workflow for Parent / TPL Virtuals *(Done)*

### Current Pain Points (Verified Against `config/layouts.json` & `ledfx/api/layouts.py`)
1. **Parent templates are hidden from Layouts Overview:** `core.js:1014` & `1075` filter out `id === 'duo'` and any disabled parent layout from `#layoutsOverview`, making it impossible to open Edit on `duo` (`Pair`) from the Layouts tab.
2. **Real geometry drift already exists between `duo`, `pair-i`, and `pair-ii`:**
   - `duo` (`enabled: false`, `devices: [wledbb06, wledbb07]`): `duo-copy` (5 segs), `duo-matrix` (72 segs), `duo-pillars` (2 segs).
   - `pair-i` (`enabled: true`, `parent_layout_id: "duo"`, `devices: [wledbb06, wledbb07]`): has an **identity `role_map`** (`duo-copy → duo-copy`, `duo-matrix → duo-matrix`, `duo-pillars → duo-pillars`), sharing `duo`'s exact virtual IDs — and its saved `duo-pillars` snapshot has drifted to **5 segs** vs live `duo-pillars` (**2 segs**).
   - `pair-ii` (`enabled: false`, `parent_layout_id: "duo"`, `devices: [wledbb08, wledbb09]`): has dedicated derived virtuals (`role_map: duo-* → pair-ii-*`) — and `pair-ii-copy` has drifted to **2 segs** vs `duo-copy` (**5 segs**).
3. **Subtle backend traps in `_provision_from_parent` (`ledfx/api/layouts.py:118–232`):**
   - **Shared-ID mutation hazard:** Because `pair-i` has `role_map["duo-copy"] == "duo-copy"`, calling `_provision_from_parent` on a shared-ID child would treat `existing_child` as the parent virtual itself and overwrite the parent's segments if child devices differed.
   - **Stale parent snapshot:** `_provision_from_parent` reads `parent_profile.virtuals` (saved snapshot in `layouts.json`), NOT live `self._ledfx.virtuals`. Editing `duo-pillars` in Tube Virtuals (`#arrApplyBtn`) doesn't update `duo`'s layout snapshot until synced/saved.
   - **Shared-device conflict if isolating `pair-i`:** `pushDesignerLive()` in `scene-designer.js` previews `duo` scenes directly on `duo-*` virtuals (`wledbb06`/`wledbb07`). If `pair-i` is isolated into `pair-i-*` on those same tubes, `duo-*` and `pair-i-*` would both point at `wledbb06`/`wledbb07` (must ensure `duo-*` remain inactive when `pair-i` is active, or remap live preview via the active child).
4. **Misleading `TPL` pill in Scene Designer (`scene-designer.js:1575`):** Currently marks ANY disabled standalone layout (`single`, `dmx-rig`) as `TPL` even when it has no children.
5. **No Parent/Derived awareness in Tube Virtuals (`ledfx_control/audio-eq.js`):** Editing `duo-pillars` or `pair-ii-pillars` shows no template/derived relationship, drift indicator, or one-click sync.

### Changes
1. **Explicit Parent Templates section in `#pane-layout` (`ledfx-control.html`, `ledfx_control/core.js`):**
   - Remove the hardcoded `id === 'duo'` exclusion; classify a layout as a Parent Template when `parentTemplateIds.has(id)` or `p.is_template === true` (add optional backwards-compatible `is_template: bool = False` on `LayoutProfile` in `ledfx/configuration/models.py`).
   - Render a dedicated **Parent Templates (TPL)** subsection in `#pane-layout` above/below Saved Layouts where each template card shows:
     - `TPL` badge + child list (`Children: Pair I, Pair II`) + virtual count + drift indicator if any child differs
     - **Edit Template** (opens the Layout Editor for the template)
     - **+ New Child** (opens Layout Editor pre-filled with `parent_layout_id = tid` and `Auto-create virtuals from parent` checked)
     - **Sync to Children** (snapshots parent virtuals & propagates geometry/new virtuals to all child layouts)
2. **Backend Parent → Child Sync (`ledfx/api/layouts.py` + `ledfx/configuration/models.py` + tests):**
   - Add `action: "sync_children"` support on `POST /api/layouts` (validated in `_validate_post_payload` before create/update):
     - Payload: `{ action: "sync_children", id: "<parent_id>", snapshot_parent: true, isolate_shared: false }`.
     - When `snapshot_parent` is true (default), refreshes each virtual currently in `parent_profile.virtuals` from live `self._ledfx.virtuals` (`rows`, `grouping`, `segments`) before syncing, so edits made in Tube Virtuals are captured automatically.
     - Iterates every child layout (`child.parent_layout_id == parent_id`) with **per-child rollback** (so one child with a mismatched device count produces a warning without aborting other children):
       - **Shared-ID child guard (`child.role_map.get(pvid) == pvid`):**
         - Default (`isolate_shared: false`): Never mutates the parent virtual's segments; if child devices match parent devices, refreshes `child.virtuals[pvid]` snapshot metadata and reports it as synced (shared); if devices differ, emits a clear warning recommending isolation.
         - Opt-in (`isolate_shared: true`): Provisions dedicated `<child-id>-<suffix>` virtuals with remapped segments and updates `child.role_map` + `child.virtuals` (preserving existing scenes, which resolve via `role_map`).
       - **Derived child (`pair-ii`):** Re-runs `_provision_from_parent`, creating missing derived virtuals, updating `rows`, `grouping`, `mapping`, `rotate`, and remapped `segments` while preserving child virtual display names. Any extra/removed child virtuals are reported in `warnings` (never silently deleted).
     - Returns `{ status: "success", updated_layouts, created_virtuals, updated_virtuals, warnings, layouts }`.
   - Add unit tests in `tests/test_layouts_sync.py` covering: live parent snapshot + sync to derived child, shared-ID child guard (no parent overwrite), opt-in `isolate_shared`, per-child rollback on wrong device count, and preservation of existing scenes.
3. **Parent / Derived Awareness in Tube Virtuals (`ledfx_control/audio-eq.js`) & Scene Designer (`ledfx_control/scene-designer.js`):**
   - When editing a **Parent/TPL virtual** in `#pane-virtuals`:
     - Show a `TPL` banner/pill (`Template for Pair I, Pair II`).
     - Show an **"Apply & Sync to N Children"** button alongside **Apply to Virtual** (saves virtual config + segments, then calls `POST /api/layouts` with `action: "sync_children"`).
   - When editing a **Derived child virtual** in `#pane-virtuals`:
     - Show a compact banner: `Derived from Pair → Duo Pillars` with a **Jump to Parent** button and a **Drift** badge comparing live `rows`, `grouping`, `mapping`, and segment count against the parent virtual (plus a one-click **Sync from Parent** button).
   - In **Scene Designer**:
     - Fix `isTemplate` check (`scene-designer.js:1575`) so `TPL` only appears on actual parent templates (`parentIds.has(lid) || lp.is_template`), not disabled standalone layouts like `single` or `dmx-rig`.
     - When editing a `TPL` layout, show a subtle badge indicating which enabled child layout(s) inherit it (e.g. `Active child: Pair I`).

### Verification
- `uv run pytest -v --noconftest tests/test_layouts_sync.py` (plus any existing layout tests).
- `bash tools/check_fork.sh` and `.venv/bin/ruff check ledfx/api/layouts.py ledfx/configuration/models.py tests/test_layouts_sync.py`.
- End-to-end check: edit `duo-copy` / `duo-pillars` → sync to children → verify `pair-ii-copy` (2→5 segs) and `pair-i`'s `duo-pillars` snapshot (5→2 segs) align cleanly and existing `duo`/`pair-i` scenes still activate identically.

---

## Notes on `main` vs `plan-a4` Branching

- `plan-a4` (`8de503a6`) diverges substantially from `main` in `ledfx_control/core.js` (+676 lines), `ledfx_control/scene-designer.js` (+456 lines), `ledfx/api/layouts.py` (+56 lines, `semantic_roles` + `on_layout_disabled`), `ledfx/configuration/models.py`, and `config/layouts.json` + `config/virtuals.json`.
- `ledfx_control/hits.js` and `ledfx_control/audio-eq.js` have minimal/no conflicts between branches.
- Note: untracked `config/setups.json` is currently sitting in the `main` working tree (leftover from switching off `plan-a4`) and should not be accidentally committed to `main`.

---

## Open Questions Before Starting

1. **Phase 2 (`roworw` & 9 orphaned `dummy` devices):** All 9 `dummy` devices (`gap-*`, `*-mask`, `*-foreground`, `*-background`) are confirmed to have **0 external segment references** and **0 real scenes**. Prune all 4 unused logical virtuals (`matrixcamtest-restalkohol`, `rotator3000-2`, `li-2`, `roworw`) + all 9 orphaned `dummy` devices/virtuals, or keep any?
2. **Phase 4 (`pair-i` sharing `duo-*` virtuals):** Keep `pair-i` sharing `duo-*` virtuals by default (safest for Scene Designer live preview on `duo`), with opt-in `isolate_shared` available if you ever want separate `pair-i-*` virtuals?
3. **Branch target:** Because Phases 3 & 4 touch `core.js`, `scene-designer.js`, `layouts.py`, and `config/*.json` (which diverge heavily on `plan-a4`), do you want to implement on **`main`** first (and merge `main` → `plan-a4` later), or directly on **`plan-a4`**?
