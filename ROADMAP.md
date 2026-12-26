# LedFx Fork Roadmap & Backlog

Single entry point for active plans, upcoming work, and ideas. Keep completed history in `git log` — delete finished items here instead of accumulating a graveyard.

- **Open Bugs:** [BUGS.md](BUGS.md)
- **Human Brainstorming / Notes:** [THOUGHTS.md](THOUGHTS.md)
- **Active Design Plans:** [`plans/`](plans/) (`A1`, `A2`, `A3`, `UI_main_tab_simplification`)
- **Reference Docs:** [`docs/fork/`](docs/fork/) (`EFFECT_DESIGN`, `PERFORMANCE`, `LATENCY`, `PALETTE_SLOTS`, `AUDIO_STARTUP`, `SLIDER_READOUTS`, `TUBE_SMOOTHNESS`, `UPSTREAM_SYNC`)

---

## Now — Active Plans (Phase 2, Tier 1)

- [ ] **Plan A1 — RGBW White-Channel Extraction + Output Gamma / Black-Crush** *(High · [plans/A1_rgbw_and_output_gamma.md](plans/A1_rgbw_and_output_gamma.md))*
  - `DDPRgbwSender` (`0x1B`), float64 `black_crush` / `output_gamma` / `temporal_dither`, and Physical Tubes bulk calibration UI.
- [ ] **Plan A2 (Waves 2–4) — Speed vs. Decay Semantics Audit** *(Medium · [plans/A2_speed_vs_decay_audit.md](plans/A2_speed_vs_decay_audit.md))*
  - *Wave 1 done.* Remaining: Wave 2 (hide dead `speed`/`reactivity` on static tube effects, `dt`-scale `TubeEffectBase.audio_data_updated()` & `rain.py`, wire `tube_beat_pulse` burst decay & decouple `tube_fluorescent`), Wave 3 (quadratic UI speed sliders, calmer defaults, wire `GenrePack.effect_feel`, dry-run stale-key cleanup), optional Wave 4 (unified `K=24.0` decay half-life + `scenes.json` migrator).
- [ ] **Plan A3 (Phase 4) — Creative Overlays & Server-Side Cyclers** *(Medium–High · [plans/A3_overlays_and_live_state.md](plans/A3_overlays_and_live_state.md))*
  - *Phases 1–3 done.* Remaining: `SparkleOverlay`, `BuildRiserOverlay` (replacing 200 ms browser `buildup` PUT bursts), toggleable Overlay Pads in `/control`, and server-side Palette/Scene/Smooth-Hue Cyclers.

---

## Next — Tier 2 Plans

- [ ] **Plan A4 — Setups / Cross-Layout Sync & Role-Based Portable Scenes** *(High)*
  - Multi-zone choreography (`front` + `back` + `DMX` + whole-rig sweeps), mirror frames/effects across pairs, and semantic layout roles (`all`, `odd`/`even`, `left`/`right`, `outer`/`inner`, `rings`, `dmx-wash`) so scenes don't need duplicating per layout.
- [ ] **Plan A5 — 2D Stage Layout + DMX Angles** *(Medium–High)*
  - Visual 2D stage placement (with angles/rotation) for tubes and DMX fixtures in the Layout Editor, feeding into a spatial 2D preview on Main.

---

## Backlog & Ideas

### Quick Wins & Maintainability
- [ ] **Quick Command Palette (`Ctrl+K` / `/`)** *(Low–Medium)* — fuzzy search overlay from anywhere in `/control` to jump to any scene, palette, genre pack, layout, or live action (`blackout`, `live mode`, etc.).
- [ ] **Audit & Merge Speed/Intensity-Only Scene Variations** *(Low–Medium)* — scan `config/scenes.json` (~205 scenes) for variations that only differ in speed/sensitivity/brightness (now covered by Master Energy & Genre Packs) and merge/prune redundant copies.
- [ ] **Frontend maintainability & guardrails (zero-build)** *(Medium)* — split `ledfx_control/scenes-virtuals.js` into `effect-layouts.js` (`EFFECT_FIELD_LAYOUTS`), scene grid/editor, and Tubes/Virtuals tab; add more `node --test` unit tests (`palettes.js`, `previews.js`); auto-cache-bust `/control` static assets in `ledfx/http_manager.py` (mtime/ETag).
- [ ] **Main Tab UI Simplification** *(Low–Medium · [plans/UI_main_tab_simplification.md](plans/UI_main_tab_simplification.md))* — quick vibe filter pills, curated Setlist bank, segmented `Core | Parametric | All` palettes, and tighter chrome.
- [ ] **Merge / port remaining upstream `LedFx/LedFx` commits** *(Medium–High · [docs/fork/UPSTREAM_SYNC.md](docs/fork/UPSTREAM_SYNC.md))* — selectively port remaining high-value fixes without conflicting manager/device/render-loop refactors.
- [ ] **Fix `Libelle` circular vs 2-column tube numbering (tbc)** *(Low–Medium)* — unify ordering or add a circular virtual for `Libelle` 6-tube effects.

### DJ Controller & Live Performance
- [ ] **Support for APC40 / WebMIDI controllers** *(Medium–High)* — map pads, faders, and knobs via browser WebMIDI (`navigator.requestMIDIAccess()`).
- [ ] **Ableton Link / MIDI Clock / Pioneer Pro DJ Link BPM & Phrase Sync** *(High · TBD)* — sample-accurate BPM + 4-beat phase (and 1/4/8/16-bar phrase alignment via Ethernet Pro DJ Link from Pioneer AIO/CDJs, independent of mixer).
- [ ] **BPM Phase Nudge (`-` / `+` / `Re-Sync`) & Beat-Quantized Scene/Drop Switching** *(High · Low–Medium)* — pitch-bend style phase nudge next to BPM, plus optional downbeat/bar-quantized activation for queued scenes and Drops.
- [ ] **Live Hardware Health Strip in Header** *(Low–Medium)* — compact online / FPS / dropped-frame / Wi-Fi RSSI indicator for `wledbb00`–`09`.
- [ ] **Setlist / Cue Stack (Ordered Performance Flow)** *(Medium)* — drag-to-order cue list pairing optional Scene + Palette + Master Energy % per cue, stepped via **Next Cue** / hotkey / MIDI.
- [ ] **Touch / iPad Kiosk Layout ("Performance Deck")** *(Medium–High)* — compact full-screen touch view for running `/control` on a tablet next to the decks.
- [ ] **Per-scene palette controls** *(Low–Medium)* — per-scene "Keep Palette" override (use scene's own default palette on load), per-scene "Ignore BG" toggle, and optional preferred palettes per scene.
- [ ] **Gradient Editor in Palette Lab + Palette Contrast Audit** *(Medium)* — bring the multi-stop gradient editor into `#pane-lab`, plus a live OKLCH `ΔL` contrast indicator between `BG` and each band.
- [ ] **Energy / Break / Drop / Queue settings & Genre Pack extras** *(Low–Medium)* — Break strip-back targets, Drop boost extras, optional 2s auto-Drop after Break release, **Ambient** Genre Pack, per-pack `onset_method`, and Vibe Macros layering on Variants.
- [ ] **Simple Virtual Layer Compositor (`Base` + `Motion/Pulse` + `Beat Flash/Carve` + `1–2 Spark` layers) (TBD)** *(High · evaluate real-tube styles first)* — compose standard layers with explicit blend/duck/carve modes at the `Virtual` level, plus separate Palette / Speed / Brightness controls per layer.

### Scenes & Layouts
- [ ] **Finish Tubes tab redesign (WIP)** *(Medium)* — Graphical Stage Grid physical layout polish and tube/segment order indicators.
- [ ] **Scene Designer "Hold to A/B" & Live Parameter Undo (`Ctrl+Z`)** *(Low–Medium)* — hold A/B to preview saved vs. draft, plus parameter-level undo.
- [ ] **Rank Variants by Energy (`I → II → III` = Chill → Groove → Peak)** *(Medium)* — order scene variants by energy with optional Master Energy auto-selection; consolidate redundant `Libelle` `tube_beat_flash` scenes.
- [ ] **"Port / Adapt Scene to Layout" in Scene Designer** *(Medium)* — auto-map any scene's virtuals/effects onto another layout's virtuals.
- [ ] **New Scenes & Packs** *(Low)* — Front-to-Back Depth Wave, Peak-Time Techno Pack (Industrial White + Single Accent, Laser Cage), Goa / Psytrance / Double Bass Pack, Breakdown / Vocal Sanctuary Scene, `LeRi` & `top`/`mid`/`bottom` zone scenes, and beat-focused derivatives of `Symmetric`, `tube_interference`, `tube_monolith_shadow`, and `tube_beat_flash`.
- [ ] **Rework scene energies vs. tags (TBD)** *(Low–Medium)* — mood-palette-style selection (matching energy/mood scenes on top + collapsible Other Scenes).

### Audio, BPM & Effects
- [ ] **Live hardware verification** *(Needs physical rig)* — verify AGC transitions, sound-to-light feel, Target & Hit pads, and Plan A1 RGBW/gamma on `wledbb00`–`09`.
- [ ] **Improve BPM detection (autocorrelation / comb-filter tracker)** *(High)* — bias toward `110–180 BPM` electronic tempos to replace noisy `aubio.tempo`.
- [ ] **Audio source profile (Booth / Line-In vs. Room Mic) + `CLIP` warning badge** *(Low–Medium)* — input pre-filtering/noise-floor presets and peak-level clip indicator on the top VU bar.
- [ ] **Beat Gate & Lockout refinements** *(Medium)* — configurable Beat Gate per scene/effect, tighter BPM-grid beat window, double-beat handling brainstorm, and long-term auto beat frequency detection / beat prediction.
- [ ] **Audio-reactive & energy-driven hue shift** *(Medium)* — subtle hue/intensity shift driven by mid/high energy or Master Energy.
- [ ] **Effect tweaks** *(Low–Medium)* — fix effects that struggle with fast music, clearer mirroring controls in UI, sparkles for `concentric`, more options for `real_strobe`, and finer base pulse settings for `tube_beat_flash`.
- [ ] **New Tube-Native Effect Ideas** *(backlog)* — `tube_chase`/`tube_relay`, `tube_meteor`, `tube_scanner` (360° moving-head beam), `tube_band_stack` (3-band totem), `tube_riser`, `tube_lava` (cylindrical 3D plasma), `tube_alt_pulse`, `tube_ember_drift`, `tube_prism_veil`, `tube_rain_mist`, `tube_tape_dub`, `tube_strobe_blackout`, `tube_bass_cannon`, `tube_sub_pressure`, `tube_eclipse`, `tube_furnace`, `tube_bunker_scan`.

### Packaging & Long Term
- [ ] **Config merger tool & `config/` Git submodule + `git pull` button in Settings** *(Medium)* — diff/merge configs across Linux & Mac rigs and hot-reload from a config repo.
- [ ] **Show app / build version number in UI** *(Low)* — LedFx version + short git commit hash in Settings.
- [ ] **Executable / AppImage creator (macOS & Linux)** *(Low–Medium)* — `linux-binary.spec` + `AppImage`, fix `sys._MEIPASS` asset paths in `http_manager.py`, bundle `/control` and seed `config/`.
- [ ] **Repo housekeeping & going public** *(Medium)* — GPL/fork attribution, `README.md`, scrub personal/local configs, `CONTRIBUTING.md`.
- [ ] **Long term** — Support mixed WLED devices (strips, matrices) + generalize Tubes → Devices tab; Live Mode toggle (hide setup tabs during a gig); True Live Mode (MIDI-driven modular live layering).
