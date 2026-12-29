# LedFx Fork Roadmap & Backlog

Single entry point for active plans, upcoming work, and ideas. Keep completed history in `git log` — delete finished items here instead of accumulating a graveyard.

- **Open Bugs:** [BUGS.md](BUGS.md)
- **Human Brainstorming / Notes:** [THOUGHTS.md](THOUGHTS.md)
- **Active Design Plans:** [`plans/`](plans/) (`A1`, `A2`, `A3`, `A6`, `UI_main_tab_simplification`, `UPSTREAM_feature_reconciliation`)
- **Reference Docs:** [`docs/fork/`](docs/fork/) (`EFFECT_DESIGN`, `PERFORMANCE`, `LATENCY`, `PALETTE_SLOTS`, `AUDIO_STARTUP`, `SLIDER_READOUTS`, `TUBE_SMOOTHNESS`, `UPSTREAM_SYNC`)

---

## Next — Tier 2 Plans

- [ ] **Plan A4 — Setups / Cross-Layout Sync & Role-Based Portable Scenes** *(High)*
  - Multi-zone choreography (`front` + `back` + `DMX` + whole-rig sweeps), mirror frames/effects across pairs, and semantic layout roles (`all`, `odd`/`even`, `left`/`right`, `outer`/`inner`, `rings`, `dmx-wash`) so scenes don't need duplicating per layout.
- [ ] **Plan A5 — 2D Stage Layout + DMX Angles** *(Medium–High)*
  - Visual 2D stage placement (with angles/rotation) for tubes and DMX fixtures in the Layout Editor, feeding into a spatial 2D preview on Main.

---

## Backlog & Ideas

### Quick Wins & Maintainability
- [ ] **Port settled upstream `LedFx/LedFx` `v3.0.0` safety & perf fixes (Phase 4)** *(Medium · [plans/UPSTREAM_feature_reconciliation.md](plans/UPSTREAM_feature_reconciliation.md) · [docs/fork/UPSTREAM_SYNC.md](docs/fork/UPSTREAM_SYNC.md))* — Phases 1–3 complete; once `v3.0.0` / `v3.0.1` is tagged, selectively port the conflict-free safety/perf fixes listed in Phase 4.
- [ ] **Lightweight Playwright Browser Smoke Test for `/control`** *(Low–Medium)* — headless browser check verifying `/control` loads with zero console errors, switches tabs, opens drawers, and decodes binary WS frames cleanly.
- [ ] **Fix `Libelle` circular vs 2-column tube numbering (tbc)** *(Low–Medium)* — unify ordering or add a circular virtual for `Libelle` 6-tube effects.

### DJ Controller & Live Performance
- [ ] **Support for APC40 / WebMIDI controllers** *(Medium–High)* — map pads, faders, and knobs via browser WebMIDI (`navigator.requestMIDIAccess()`).
- [ ] **Ableton Link / MIDI Clock / Pioneer Pro DJ Link BPM & Phrase Sync** *(High · TBD)* — sample-accurate BPM + 4-beat phase (and 1/4/8/16-bar phrase alignment via Ethernet Pro DJ Link from Pioneer AIO/CDJs, independent of mixer).
- [ ] **BPM Phase Nudge (`-` / `+` / `Re-Sync`) & Beat-Quantized Scene/Drop Switching** *(High · Low–Medium)* — pitch-bend style phase nudge next to BPM, plus optional downbeat/bar-quantized activation for queued scenes and Drops.
- [ ] **WLED Fresh-Tube Provisioning (Push Default Config + Name)** *(Low–Medium)* — one-click template push to newly flashed WLED tubes (tube name / mDNS hostname, 36px SK6812 RGBW defaults, DDP sync, `no-gc`, `maxbri`, `wifi.sleep`, ABL current limit) directly from Physical Tubes.
- [ ] **Setlist / Cue Stack (Ordered Performance Flow)** *(Medium)* — drag-to-order cue list pairing optional Scene + Palette + Master Energy % per cue, stepped via **Next Cue** / hotkey / MIDI.
- [ ] **Touch / iPad Kiosk Layout ("Performance Deck")** *(Medium–High)* — compact full-screen touch view for running `/control` on a tablet next to the decks (multi-client safe via `LivePerformanceManager`).
- [ ] **Improve Live Settings Hits box** *(Low–Medium)* — cleaner layout and add the same slider range hints used in Effects (e.g. less bright / more bright).
- [ ] **Silence / Intermission Scene Controls in `/control`** *(Low)* — surface the existing backend `SilenceSceneController` (`ledfx/silence_scene.py`) as a quick toggle + scene/timeout picker in Live Settings / Settings for automatic warm ambient lighting between sets.
- [ ] **Per-scene palette & audio-hue controls** *(Low–Medium · [plans/A6_music_aware_hue_and_scene_color.md](plans/A6_music_aware_hue_and_scene_color.md))* — compact "Color Behavior" block in Scene Designer: per-scene "Use Scene Colors" override, per-scene "Lock Scene BG" toggle, optional preferred palettes, and per-scene **Audio Hue Tracking** (`Off` / `Melodic` / `Energy` / `Both`, `±deg` range, `Melodic Bands` / `Non-BG` / `All` target) with a global mute override in Live Settings.
- [ ] **Gradient Editor in Palette Lab + Palette Contrast Audit** *(Medium)* — bring the multi-stop gradient editor into `#pane-lab`, plus a live OKLCH `ΔL` contrast indicator between `BG` and each band.
- [ ] **Energy / Break / Drop / Queue settings & Genre Pack extras** *(Low–Medium)* — Break strip-back targets, Drop boost extras, optional 2s auto-Drop after Break release, **Ambient** Genre Pack, per-pack `onset_method`, and Vibe Macros layering on Variants.
- [ ] **Simple Virtual Layer Compositor (`Base` + `Motion/Pulse` + `Beat Flash/Carve` + `1–2 Spark` layers) (TBD)** *(High · evaluate real-tube styles first)* — compose standard layers with explicit blend/duck/carve modes at the `Virtual` level, plus separate Palette / Speed / Brightness controls per layer.

### Scenes & Layouts
- [ ] **Prune unused virtuals** *(Low)* — audit and clean up stale/redundant virtuals in `config/virtuals.json`.
- [ ] **Improve virtual selection in editor** *(Low–Medium)* — make selecting/switching virtuals in the editor clearer and faster (grouping, filtering, or search).
- [ ] **Better workflow for Parent/TPL virtuals** *(Medium)* — streamline creating, editing, and managing Parent/template virtuals and their derived virtuals.
- [ ] **Finish Tubes tab redesign (WIP)** *(Medium)* — Graphical Stage Grid physical layout polish, drag-and-drop spatial tube reordering, and tube/segment order indicators.
- [ ] **Tagged / Searchable Visual Effect Picker in Scene Designer** *(Low–Medium)* — replace the flat effect `<select>` dropdown with a searchable picker with capability tags (`Tube-Native`, `Kick/Beat`, `Snare/Hat`, `Ambient`, `Symmetric`) and mini preview badges.
- [ ] **Scene Designer "Hold to A/B" & Live Parameter Undo (`Ctrl+Z`)** *(Low–Medium)* — hold A/B to preview saved vs. draft, plus parameter-level undo.
- [ ] **Rank Variants by Energy (`I → II → III` = Chill → Groove → Peak) & Trim Deferred Scene Overlap** *(Medium)* — order scene variants by energy with optional Master Energy auto-selection, and revisit deferred scene audit candidates in `config/scenes.json`:
  - **Tier 3 — `Libelle` `Beat Flash I–VII` (7 `tube_beat_flash` variants on `rotator3000`):** 1 single-layer (`II`), 3 `ring` 2nd-layer (`I` `high_mids`+`mirror`, `III` `high_mids`, `VI` `highs`), 3 `bar` 2nd-layer (`IV` `beat`, `V` `high_mids`, `VII` `highs` — `V` & `VII` differ only in `flash_2_trigger` + base brightness/colors). Candidate to trim to 3–4 distinct presets (1 single-layer + 1 ring + 1–2 bar).
  - **Tier 2 — Orientation/flip/mirror pairs (kept for now):** `Blinker` / `Blinker II` (`pixels`, `flip` only), `Strobe Pillars` / `Strobe Pillars II` (`tube_lighthouse`, `Vertical` vs `Horizontal`), `Zenter` / `Zenter II` (`blade_power_plus`, `flip` + feel), `Spin9000` / `Spin9000 II` (`scroll_plus`, `mirror` + `threshold`), `Beat Flash` / `Beat Flash III` (`tube_beat_flash`, `mirror` + `beat_skip`).
- [ ] **"Port / Adapt Scene to Layout" in Scene Designer** *(Medium)* — auto-map any scene's virtuals/effects onto another layout's virtuals.
- [ ] **New Scenes & Packs** *(Low)* — Front-to-Back Depth Wave, Peak-Time Techno Pack (Industrial White + Single Accent, Laser Cage), Goa / Psytrance / Double Bass Pack, Breakdown / Vocal Sanctuary Scene, `LeRi` & `top`/`mid`/`bottom` zone scenes, and beat-focused derivatives of `Symmetric`, `tube_interference`, `tube_monolith_shadow`, and `tube_beat_flash`.
- [ ] **Rework scene energies vs. tags (TBD)** *(Low–Medium)* — mood-palette-style selection (matching energy/mood scenes on top + collapsible Other Scenes).

### Audio, BPM & Effects
- [ ] **Live hardware verification** *(Needs physical rig)* — verify AGC transitions, sound-to-light feel, Target & Hit pads, and Plan A1 RGBW/gamma on `wledbb00`–`09` ([checklist](plans/A1_rgbw_and_output_gamma.md)).
- [ ] **Improve BPM detection (autocorrelation / comb-filter tracker)** *(High)* — bias toward `110–180 BPM` electronic tempos to replace noisy `aubio.tempo`.
- [ ] **Audio `CLIP` warning badge & input noise-floor presets** *(Low)* — peak-level clip indicator on the top VU bar (Booth / Line-In vs. Room Mic PCEN profile toggle is now live in Audio & EQ).
- [ ] **Beat Gate & Lockout refinements** *(Medium)* — configurable Beat Gate per scene/effect, tighter BPM-grid beat window, double-beat handling brainstorm, and long-term auto beat frequency detection / beat prediction.
- [ ] **Music-aware audio features (Melodic Centroid + Tonality & Snare/Hat triggers)** *(Medium · [plans/A6_music_aware_hue_and_scene_color.md](plans/A6_music_aware_hue_and_scene_color.md))* — compute log-weighted Melodic Centroid (`250 Hz–6 kHz`, slow rolling baseline delta) + Tonality (spectral flatness/peakiness) in `audio_dsp/` with an EQ tab live meter; feed per-scene Audio/Energy Hue Shift (via `LivePerformanceManager`), and optionally expose `Snare` / `Hi-Hat` triggers (from existing `aubio.drums`) and centroid-driven sparkle height for `tube_*` effects.
- [ ] **Effect tweaks** *(Low–Medium)* — fix effects that struggle with fast music, clearer mirroring controls in UI, sparkles for `concentric`, more options for `real_strobe`, and finer base pulse settings for `tube_beat_flash`.
- [ ] **New Tube-Native Effect Ideas** *(backlog)* — `tube_chase`/`tube_relay`, `tube_meteor`, `tube_scanner` (360° moving-head beam), `tube_band_stack` (3-band totem), `tube_riser`, `tube_lava` (cylindrical 3D plasma), `tube_alt_pulse`, `tube_ember_drift`, `tube_prism_veil`, `tube_rain_mist`, `tube_tape_dub`, `tube_strobe_blackout`, `tube_bass_cannon`, `tube_sub_pressure`, `tube_eclipse`, `tube_furnace`, `tube_bunker_scan`.

### Packaging & Long Term
- [ ] **Config merger tool & `config/` Git submodule + `git pull` button in Settings** *(Medium)* — diff/merge configs across Linux & Mac rigs and hot-reload from a config repo.
- [ ] **Show app / build version number in UI** *(Low)* — LedFx version + short git commit hash in Settings.
- [ ] **Executable / AppImage creator (macOS & Linux)** *(Low–Medium)* — `linux-binary.spec` + `AppImage`, fix `sys._MEIPASS` asset paths in `http_manager.py`, bundle `/control` and seed `config/`.
- [ ] **Repo housekeeping & going public** *(Medium)* — GPL/fork attribution, `README.md`, scrub personal/local configs, `CONTRIBUTING.md`.
- [ ] **Long term** — Support mixed WLED devices (strips, matrices) + generalize Tubes → Devices tab; Live Mode toggle (hide setup tabs during a gig); True Live Mode (MIDI-driven modular live layering).
