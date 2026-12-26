# Execution Roadmap & Planning Order

Recommended execution order, dependencies, and effort levels for the next autonomous code waves and architectural design plans (while testing offline / before returning to the physical WLED tubes).

---

## Phase 1 — Self-Contained Code Waves

Execute in this order to avoid merge conflicts and avoid building new features on top of known bugs:

### 1. Clear Open Medium & Low Fork Bugs ([BUGS.md](BUGS.md))
- **Effort:** Medium
- **Depends on:** Nothing *(do first so line references match and `audio.py`, `tube_*.py`, `previews.js`, and `scenes-virtuals.js` are clean before downstream work)*
- **Scope:**
  - **9 Open Mediums:** `M1` (`/control` packaging), `M9` / `M10` / `M31` (audio beat/band/live-update fixes), `M11` (`Bleep` reactive BG), `M12` (`--open-ui` / config dir), `M20` (`connect()` layout/device race & editor cleanup), `M21` (Gradient Editor / Scene Studio / `loadEffectSliders`), `M29` (House Pack conflicts & test fix).
  - **Open Lows (`L3`–`L30`):** HTML/CSS escaping, HTTPS/WSS support, Pyrefly strict types, `LayoutsEndpoint` validation, `dt`-scaled `_flash` & wrapped `_phase`, backup endpoint hardening, Scene Preview `pitch()`/`NaN` guards, `ConfigStore` dry-run repair fix, and frontend dead-code/state-sync cleanups.
- **Verification:** `node --check ledfx_control/*.js`, targeted `.venv/bin/python` assertions, and `BUGS.md` updated.

### 2. Refactor `ledfx/effects/audio.py` & Shared `tube_*.py` Helpers ([TODO.md](TODO.md))
- **Effort:** High *(high regression risk around locks, live config reloads, circular imports, and DSP hot paths)*
- **Depends on:** #1 (`BUGS.md` audio & tube fixes landed first)
- **Parallelizable with:** #3 and #4 (no file overlap)
- **Scope:**
  - Split `ledfx/effects/audio.py` (~2,800 lines) into focused submodules (input/EQ/AGC, IIR kick & bass punch, BPM tracking, Breakdown Gate, band powers) while preserving 100% backwards-compatible imports.
  - Deduplicate repeated trigger evaluation, Breakdown Gate scaling, and spark/flash blending boilerplate across `ledfx/effects/tube_*.py` into `tube_base.py` / shared helpers.
- **Why before future effect work:** Makes subsequent Speed vs. Decay, Overlay, and RGBW changes much cleaner across all tube effects.

### 3. Restructure Effect Settings (`EFFECT_FIELD_LAYOUTS`) ([TODO.md](TODO.md))
- **Effort:** Medium
- **Depends on:** #1 (`M21`, `L19`, `L29` cleanups in `scenes-virtuals.js` and tube effects)
- **Parallelizable with:** #2 and #4
- **Scope:**
  - Add `tube_beat_flash`-style grouped sections, readable labels, conditional toggles, and `HIDDEN_KEYS` cleanup for all remaining used `tube_*` effects (~12 effects) and top classic effects (~15 effects), plus missing keys in `tube_beat_flash`.

### 4. "Tube Optics" Diffuser-Bleed Preview Mode ([EFFECT_DESIGN.md](EFFECT_DESIGN.md))
- **Effort:** Medium
- **Depends on:** #1 (`L16`, `L25`, `L28` cleanups in `ledfx_control/previews.js`)
- **Parallelizable with:** #2 and #3
- **Scope:**
  - Add a `Grid | Optics` toggle alongside `Sim | Real` on the live tube preview in `ledfx_control/previews.js`.
  - Simulate longitudinal ring blur, 4-side diffuser wrap bleed, and LED perceptual brightness (inverse gamma) so real-world contrast/washover is immediately visible on a laptop without physical tubes.

---

## Phase 2 — Architectural & Design Plans (Write Plans Before Coding)

All plans below involve UX taste, data-model tradeoffs, or physical hardware verification. Draft them at **High** effort (can be researched & written **in parallel** with zero code conflicts) and review before implementing.

### Tier 1 — Highest Leverage Now
1. **Transparent Overlay Effects (`Virtual._oneshots` persistent layers)**
   - **Why now:** Direct architectural pre-step to **True Live Mode / APC40**, and immediately useful live (persistent Sparkles, Strobe/Blackout Gate, Build Riser, Ambient Wash/Tint composited over any scene without restarting it).
2. **RGBW White-Channel Extraction + Output Gamma / Contrast Curve**
   - **Why now:** Directly addresses real-world saturation, clean whites/ambient fills, and contrast from [EFFECT_DESIGN.md](EFFECT_DESIGN.md); having the WLED DDP/RGBW plan ready lets us test hardware behavior immediately once back with the physical tubes.
3. **Speed vs. Decay Semantics Audit**
   - **Why now:** Addresses the "effects feel too turbo" issue in [THOUGHTS.md](THOUGHTS.md) and establishes consistent `speed` (movement) vs. `decay` (duration/trail) rules *before* building or retuning more scenes and new tube effects.

### Tier 2 — Follow-Up Plans (Build on Tier 1)
4. **Setups / Cross-Layout Sync**
   - Multi-zone choreography (`front` + `back` + `DMX` + whole-rig sweeps), cleanest to finalize once per-virtual Overlays are designed.
5. **2D Stage Layout + DMX Angles**
   - Visual 2D stage placement with angles/rotation for tubes and DMX fixtures feeding into Main View (pairs naturally with **Tube Optics**, does not block core engine work).

---

## Summary Checklist

- [x] **Phase 1.1** — Clear remaining Medium & Low fork bugs in `BUGS.md` *(Medium)*
- [x] **Phase 1.2** — Refactor `audio.py` & shared `tube_*.py` helpers *(High)*
- [ ] **Phase 1.3** — Restructure `EFFECT_FIELD_LAYOUTS` for remaining tube & classic effects *(Medium)*
- [ ] **Phase 1.4** — Implement **Tube Optics** diffuser-bleed preview toggle *(Medium)*
- [ ] **Phase 2 (Tier 1)** — Draft detailed plans: **Transparent Overlays**, **RGBW + Contrast**, **Speed vs. Decay** *(High, parallel)*
- [ ] **Phase 2 (Tier 2)** — Draft detailed plans: **Setups / Cross-Layout Sync**, **2D Stage Layout + DMX Angles** *(High, parallel)*
