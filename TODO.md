# TODO

## Next Up
- [ ] **Palettes with Background (dedicated Background + ~4 Element color slots)** *(Medium)* — structure palettes with an explicit background color plus ~4 distinct element/accent colors so effects map cleanly across layers, background handling (e.g. ignore or keep) TBD, fix plaette application for new effects
- [ ] **Better Scene Cards & Hover Preview** *(Low for cached snapshot thumbnails · Low–Medium for simulated JS mini-canvas · Medium–High for true backend-rendered preview)* — make scene cards visually distinct while staying minimalist, plus a floating mini-preview popover on hover without disturbing live LEDs
- [ ] **split mids into lower and upper mids**
- [ ] **option do drop for 2s after break release**
- [ ] **future of speed and sensitivity sliders**
- [ ] **improve Vibe/Genre settings (Ambient, any maybe mood presets for selected palettes)**
- [ ] **lower energy should bring min more ambient light (e.g. higher background brightness, lower beat pulse)**
- [ ] **rework scene energies vs tags (e.g. separate boxes for different energies/moods) or have a similar selection as mood palettes**
- [ ] **effect idea: base canon: fires three rings from the tube sides which fly toward the middle on each beat or so**
- [ ] **add notes/thoughts.md** so that the todo doesn't get spammed
- [ ] **better tube monolith options**
- [ ] **BUG layouts aren't clickable on the Main tab**
- [ ] **auto beat frequencies and range detection, long term: beat prediction so processing delay gets removed**
- [ ] **scenes for LeRi and top, mid, bottom**

## Bugs & Quick Fixes
- [ ] **Fix `Libelle` circular vs 2-column tube numbering (tbc)** *(Low–Medium)* — `Libelle` 6-tube effects mix circular vs top-to-bottom 2-column order (unify ordering or add circular virtual)

## DJ Controller & Live Performance
- [ ] **Improve Master Energy bar layout (`#hypeSec`)** *(Low)* — tighten and rebalance the Master Energy bar layout (header, slider, parameter/action toggles, Break/Drop controls)
- [ ] **Live Mode toggle (hide setup/design tabs during a gig) (tbd)** *(Low)* — one-click Live Mode toggle that hides setup tabs (`Scene Designer`, `Palette Lab`, `Layouts`, `Tubes`, `DMX`, `Settings`) and keeps only `Main`, active layout decks, `Live Settings`, and `EQ & Spectrum`
- [ ] **Improve Vibe Macros** *(Low)*
- [ ] **Check Target & Hit controls** *(Low · needs hardware verification)* — Hold-to-FX pads & active-virtual filtering implemented; hardware verification still open
- [ ] **Add Gradient Editor to Palette Lab tab** *(Medium)* — bring the interactive multi-stop gradient editor into `#pane-lab` to edit/save custom gradients
- [ ] **Sync Hits toggle & Master Hits control** *(Medium)* — add a Master Hits strip and a per-layout option to tie layout hits to Master Hits
- [ ] **Energy / Break / Drop / Queue settings** *(Medium)* — configure Break strip-back targets, Drop boost intensity/extras, and Scene Queue behavior (Break/Drop/Hit scene mapping & Auto Breakdown/Drop triggers are now in **Live Settings**)
- [ ] **Effects of Macros vs Variants (tbd)** *(Medium)* — define how Vibe Macros layer modifications on top of Variants
- [ ] **Support for APC40 controller (WebMIDI)** *(Medium–High)* — map Akai APC40 pads, faders, and knobs via browser WebMIDI (`navigator.requestMIDIAccess()`)
- [ ] **Separate Palette / Speed / Brightness controls per layer (Main, Background, Flash)** *(High)* — independent controls for Main elements, Background (`background_color`, `background_brightness`, `bg_reactive_*`), and Flash/Beat (`beat_flash`, `flash_color`, `strobe_color`, `sparks_color`, `hit_color`)

## Scenes, Layouts & Setups
- [ ] **Finish Tubes tab redesign (WIP)** *(Medium)* — Graphical Stage Grid physical layout view polish and tube/segment order indicators
- [ ] **Scene Images / Icons** *(Low–Medium)* — optional icons or thumbnails on scene tiles
- [ ] **Improve Layouts tab** *(Medium)* — remaining polish beyond Edit-mode delete & all-tubes selection
- [ ] **DMX Stage Positioning in Layout Editor** *(Medium–High)* — visual 2D stage placement for DMX PARs, washers, strobes, and smoke machines inside the Layout Editor (feeding into the live DMX preview)
- [ ] **Genre Pack Phase 2: `tube_beat_flash` feel overrides** *(Medium)* — populate `GenrePack.effect_feel` for `tube_beat_flash` (`decay_curve`, `attack_hold`, `base_decay`, `base_pulse`, `min_beat_gap`) while preserving active elements, `pick_mode`, `flash_style`, and triggers
- [ ] **Mirror from Pair / Cross-Layout Sync** *(High · alongside Setups)* — mirror frames or effects pixel-identically from another pair/zone, sync palettes across layouts, and combine with whole-rig effects
- [ ] **Setups (Multi-Zone Choreography)** *(Extreme)* — combine multiple Layouts with whole-rig effects spanning all tubes

## Audio, BPM & Effects
- [ ] **Energy/bass strength effect on effect speed** *(Medium)*
- [ ] **Energy effect on colors** *(Medium)*
- [ ] **Audio Auto-Gain (AGC) tuning** *(Medium · needs live audio testing)* — live AGC scale / `mel_gain` / `volume` readouts (`#agcReadout`) and `_breakdown_hold` freeze implemented; tuning during live transitions remains open
- [ ] **Check sound-to-light algorithm** *(Medium · needs live audio testing)*
- [ ] **Fix effects that struggle with fast music** *(Medium)*
- [ ] **Review effects/scene code & better mirroring settings** *(Medium)* — audit tube vs. 1D effect mirroring (`self.mirror` vs. `config.mirror`, `span` vs. `copy` virtuals) and expose clearer symmetry/mirroring controls per scene/effect
- [ ] **Improve BPM detection** *(High)* — `aubio.tempo` still reads ~40 BPM too high on live tracks even with 160 Hz LPF + confidence/median smoothing (`AudioAnalysisSource.detected_bpm`); Tap is default in `/control` (`#autoBpmBtn`)
- [ ] **RGBW support** *(High)*

## Packaging, Performance & Long Term
- [ ] **Performance improvements** *(Low for UI/API batching · High for deep render/network profiling)*
- [ ] **Executable / AppImage creator** *(High)*
- [ ] **Long term: remove unused features, vastly improve mapping & scene creation** *(Extreme)*

## Completed
- [x] Split HTML (`ledfx-control.html` + `ledfx_control/*`)
- [x] Scene Cycler on the main tab similar to the color cycler (`previews.js` deck cards + `performance.js` `deckSceneCycleState`)
- [x] Toggle to use tapped/manual BPM or auto-recognized BPM (`#autoBpmBtn`)
- [x] Momentary "Hold-to-FX" Performance Pads (`Z`/`X`/`C`/`V` shortcuts, non-destructive oneshot Blackout/Blinder overlays, BPM Build Up, per-layout `FX Settings` for Strobe & Palette Punch, Sim View oneshot rendering)
- [x] Master Energy / "Hype" Macro Dial (`hype-drop.js`, Chill/Groove/Peak snaps, optional `Scale Bri` default OFF, Scene Cycler tag filter, `Cue on Drop` & `Drop Flash`)
- [x] Improve color picker
- [x] Show gradient in effect settings only when needed
- [x] Scene tab replaced by Scene Designer (`#pane-designer`) with Hide-from-Live controls & Scene Notes (uncollapsed under Layout Virtuals + list snippets)
- [x] Better separation between virtuals and tubes in the Virtuals tab (`Virtuals & Tubes` + `#virtViewSeg` toggle)
- [x] When creating/editing a layout, choose which scenes to copy from other layouts
- [x] Minimal / Deep House Pack (`front`/`back` `Candle Shimmer`, `Sunset Horizon`, `Deep Pulse`, `Minimal Afterglow`, and `Deep House Duo` in `config/config.json`)
- [x] Scene Variants / Grouping (`scene_group` + `variant_label` on `Scene`, variant pills & cycling)
- [x] Parent `Pair` Layout Template & Inherited Scenes (`parent_layout_id`, `role_map`, `orientation`, `provision_from_parent`, `Vert Fit`/`Horiz Fit` filter)
- [x] Audit scene/layout create & modify flows for accidental overwrites
- [x] Autogain settings / gain settings
- [x] Envelope-Driven Drop & Breakdown Detector (`AudioAnalysisSource._update_energy_envelope`, AGC `_breakdown_hold` freeze, `GraphUpdateEvent` telemetry, `TubeEffectBase` breakdown damping / drop accent, `#stEnergyPill` HUD)
- [x] Startup & device auto-reconnect (`async_initialize_devices` non-blocking at boot, `auto_reconnect_devices = false` enforced in `NetworkedDevice`/`WLED`/`NativePacketDevice`, non-blocking `thread_executor.shutdown(wait=False, cancel_futures=True)`)
- [x] Fix first spectrum bar offset in EQ & Spectrum (`audio-eq.js` `drawSpectrum()` left edge aligned to `padL`)
- [x] Improve Digital Rain (`digitalrain2d.py` pixel-accurate NumPy rendering, `element_size`, `direction`, `white_head` toggle, and beat/onset reactivity)
- [x] Show scene variants even when Scenes section is collapsed (`previews.js` `.variant-bar` moved above `[data-fold-body="scenes"]`)
- [x] Shift Palettes for Scenes (`shiftPaletteColors()` + `↻ Shift` button in Main and Deck Palette headers)
- [x] Tune Speed & Sensitivity sliders + Energy decay scaling (`scaleFromBase` smoothed to 0.35x–2.8x, full movement-speed & sensitivity key audit, Master Energy dial inversely scales `decay`)
- [x] Energy modifier for ring/bar element count in `tube_beat_flash` (`energy_count_scale` slider scaling `flash_count` / `flash_2_count` on breakdown/drop)
- [x] Master Energy upgrades + Scene Queue (`hype-drop.js` / `ledfx-control.html`: renamed to Master Energy, 5 parameter toggles `Speed`/`Sens`/`Decay`/`Bri`/`Elements`, momentary + latchable **Break** strip-back, momentary **Drop** that fires queued scene or boosts current scene while held, Shift+click/right-click scene queueing with color-swatch preview bar)
- [x] Beat detection threshold & Bass/Break gate (`beat_threshold` + `beat_bass_gate` in `AudioAnalysisConfig` / `AudioAnalysisSource.bass_present()`, gating `volume_beat_now()`, `beat_power()`, `bass_power()`, and `lows_power()` during quiet parts & breakdowns, with `Beat Thresh` slider & `Bass Gate` toggle in EQ & Spectrum)
- [x] USB-to-DMX512 subsystem & DMX tab (`dmx_universe.py`, `dmx_usb.py`, `api/dmx.py`, `dmx.js`: Sim/ENTTEC Pro/Open DMX universe, Parent Fixture Templates with visual channel-slot builder, cloned Fixture Instances, interactive DMX Address Map with live RGB/Smoke/Strobe bars + Push/Overlap mode + swap, Group into Virtual, live DMX spotlight preview in `previews.js`, `DMX Only` virtual filter, unified 2-row header FX box with Smoke/Auto-Puff/DMX Strobe, and `Live Settings` + combined `Settings` tabs)
- [x] Split into dedicated **Tubes** tab (`Tube Virtuals | Physical Tubes`, excluding DMX devices/virtuals) and **DMX** tab (`Patched Devices | DMX Virtuals | Device Types`)
- [x] `tube_monolith_shadow` settings layout (`Color` pickers, grouped fields) & crisp high-intensity accent spark separation + `tube_piston` sparkle controls (`sparkle_amount`, `sparkle_sensitivity`, `sparkle_decay`)
- [x] Layout Editor all-tubes selection (with active-in-other-layout indicator) & Edit-mode-only layout deletion with `confirm()`
- [x] Bass Gate target selector (`Beat + Bass` vs `Bass Only` via `beat_gate_target`) & live `GATE ACTIVE` / `GATE OPEN` / `GATE OFF` indicator pill in EQ & Spectrum
- [x] Per-layout **Break / Drop / Hit Scene** mapping with exact live-virtual snapshot & restore on release, **Hit Scene** Hold-to-FX pad, and **Auto Breakdown / Auto Drop** triggers in Live Settings & Master Energy bar (`hype-drop.js`, `performance.js`)
- [x] Consolidated 11 duplicate standalone scenes in `config/config.json` (Pair, Single Tube, DMX; Libelle untouched) and renamed surviving scenes
- [x] Unified **Genre / Vibe Packs** (`ledfx/api/genre_packs.py`, `LedFxConfig.genre_packs` / `active_genre_pack_id`), **Master Energy genre ranges** (`House`, `DnB`, `Techno`, `Warehouse` + custom create/edit/save/delete in Live Settings), **Palette Moods** (mood palettes on top + collapsible Other Palettes + auto-checked cycle pool), per-layout **Keep Palette** live-color preservation + Variant Bar `Keep Pal` toggle, and **re-click variant cycling** (`I → II → III → I`) on Main & Deck scene tiles
- [x] **BPM-coupled beat filter & Auto BPM smoothing** (`active_bpm` & `beat_lockout_pct` in `AudioAnalysisConfig`, BPM-scaled rolling baseline + refractory lockout in `volume_beat_now()`, longer median + outlier rejection + breakdown freeze in `detected_bpm()`, active BPM sync from `/control`, and **BPM Lockout** slider + `Off` / `DnB 38%` / `4/4 68%` pills in EQ & Spectrum)
- [x] **Live preview rendering & tube flip/orientation refactor** (unified `mapVirtualFrameToDevicePixels()` in `previews.js`, pending-segment simulation via `virtualOverrides` in `drawVirtualsPreview()`, fixed `loadArrangerFromVirtual()` `tubeInvRotMap` override bug, split-device `copy` in `virtuals.py`, shared `TubeEffectBase.mirror_tube_sides()` across all tube effects, and unit tests in `tests/test_tube_mapping_and_mirror.py`)
- [x] **Scene Designer UX & `tube_beat_pulse` upgrades** (parent-only pill layout selector with live active-scene dots, auto-open active scene per layout, single smart **Save** button with overwrite-only confirmation, `Helix I`/`Helix II` variants with `mirror_sides`, smoothed `audio_punch` + beat shockwave rings, and `bg_layer` `off`/`counter_wave`/`glow`)
