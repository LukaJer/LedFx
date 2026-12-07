# TODO

## Bugs & Quick Fixes
- [ ] **Fix tube segment ordering & direction (`Pair` flipped direction + `Libelle` circular vs 2-column numbering)** *(Low–Medium)* — second tube in `Pair` fades at wrong end (`layouts.py` / `tube_beat_flash.py`), and `Libelle` 6-tube effects mix circular vs top-to-bottom 2-column order (unify ordering or add circular virtual)
- [ ] **Allow all tubes when creating/editing layouts** *(Low)* — show all tubes (not only inactive ones) in the Layout Editor & Stage Grid, with conflict warning/handling on activation
- [ ] **Restrict layout deletion to Edit mode with confirmation + clarify `Apply`** *(Low)* — remove `Delete` from Overview cards, require `confirm()` inside Edit mode, and clarify what `Apply` does vs `Active` toggle

## DJ Controller & Live Performance
- [ ] **Live Mode toggle (hide setup/design tabs during a gig)** *(Low)* — one-click Live Mode toggle that hides setup tabs (`Scene Designer`, `Palette Lab`, `Layouts`, `Virtuals & Tubes`, `DMX`, `Settings`) and keeps only `Main`, active layout decks, `Live Settings`, and `EQ & Spectrum`
- [ ] **Improve Vibe Macros** *(Low)*
- [ ] **Improve Palettes (dedicated Background + ~4 Element color slots)** *(Medium)* — structure palettes with an explicit background color plus ~4 distinct element/accent colors so effects map cleanly across layers
- [ ] **Check Target & Hit controls** *(Low · needs hardware verification)* — Hold-to-FX pads & active-virtual filtering implemented; hardware verification still open
- [ ] **Add Gradient Editor to Palette Lab tab** *(Medium)* — bring the interactive multi-stop gradient editor into `#pane-lab` to edit/save custom gradients
- [ ] **Sync Hits toggle & Master Hits control** *(Medium)* — add a Master Hits strip and a per-layout option to tie layout hits to Master Hits
- [ ] **Energy / Break / Drop / Queue settings tab** *(Medium)* — dedicated tab to configure Break strip-back targets, Drop boost intensity/extras, and Scene Queue behavior
- [ ] **Breakdown / drop detection for auto scenes & hits** *(Medium)* — use the audio envelope breakdown/drop detector to automatically trigger mapped breakdown/drop scenes or hit pads
- [ ] **Map scenes to Hits / Break & Drop (Continuous vs. Hit scenes)** *(Medium)* — distinguish continuous base scenes from momentary/latched Hit scenes, and allow assigning dedicated scenes (likely per-layout, tbd) to **Break** (instead of strip-back) and **Drop** (instead of boost) as well as custom Hit pads; releasing a Hit scene always snaps back to the exact previous continuous scene state (including live palette/speed tweaks)
- [ ] **Effects of Macros vs Variants (tbd)** *(Medium)* — define how Vibe Macros layer modifications on top of Variants
- [ ] **Support for APC40 controller (WebMIDI)** *(Medium–High)* — map Akai APC40 pads, faders, and knobs via browser WebMIDI (`navigator.requestMIDIAccess()`)
- [ ] **Separate Palette / Speed / Brightness controls per layer (Main, Background, Flash)** *(High)* — independent controls for Main elements, Background (`background_color`, `background_brightness`, `bg_reactive_*`), and Flash/Beat (`beat_flash`, `flash_color`, `strobe_color`, `sparks_color`, `hit_color`)

## Scenes, Layouts & Setups
- [ ] **Merge similar scenes (consolidate energy-only duplicates)** *(Low–Medium)* — audit `config/config.json` scenes that mainly differ in speed/intensity and merge them into cleaner base scenes now that Master Energy handles Chill/Groove/Peak scaling
- [ ] **Finish Virtuals & Tubes redesign (WIP)** *(Medium)* — Virtuals/Tubes subtab split, Graphical Stage Grid physical layout view with per-virtual `Flip Y`/`Flip X` toggles, and tube/segment order indicators
- [ ] **Split into dedicated Tubes tab & DMX tab (devices + virtuals each)** *(Medium)* — have a dedicated **Tubes** tab with physical WLED tubes + tube virtuals, and include both DMX devices/fixtures and DMX virtuals inside the **DMX** tab
- [ ] **Scene Images / Icons** *(Low–Medium)* — optional icons or thumbnails on scene tiles
- [ ] **Improve Layouts tab** *(Medium)* — remaining polish beyond Edit-mode delete & all-tubes selection
- [ ] **DMX Stage Positioning in Layout Editor** *(Medium–High)* — visual 2D stage placement for DMX PARs, washers, strobes, and smoke machines inside the Layout Editor (feeding into the live DMX preview)
- [ ] **Change variants workflow (music-type packs on `tube_beat_flash`) + Keep Palette & re-click cycling** *(High)* — keep the variant's active elements/triggers while applying genre packs (warm/slow decay for house/warehouse, snappy for techno), add a **Keep Palette** option when switching variants, and ensure re-clicking a scene cycles variants
- [ ] **Mirror from Pair / Cross-Layout Sync** *(High · alongside Setups)* — mirror frames or effects pixel-identically from another pair/zone, sync palettes across layouts, and combine with whole-rig effects
- [ ] **Setups (Multi-Zone Choreography)** *(Extreme)* — combine multiple Layouts with whole-rig effects spanning all tubes

## Audio, BPM & Effects
- [ ] **Bass Gate target setting (Bass only vs. Beat + Bass)** *(Low)* — add a selector in `Beat Gate & Timing` (`beat_gate_target`) to choose whether the gate dampens only `bass` or both `beat` and `bass`
- [ ] **Time-averaging filter for beat detection (tightly coupled to BPM)** *(Medium)* — smooth/gate beat triggers around the active BPM beat interval / phase window to reject off-beat double triggers and jitter
- [ ] **Energy/bass strength effect on effect speed** *(Medium)*
- [ ] **Energy effect on colors** *(Medium)*
- [ ] **Audio Auto-Gain (AGC) tuning** *(Medium · needs live audio testing)* — live AGC scale / `mel_gain` / `volume` readouts (`#agcReadout`) and `_breakdown_hold` freeze implemented; tuning during live transitions remains open
- [ ] **Check sound-to-light algorithm** *(Medium · needs live audio testing)*
- [ ] **Fix effects that struggle with fast music** *(Medium)*
- [ ] **Review effects/scene code & better mirroring settings** *(Medium)* — audit tube vs. 1D effect mirroring (`self.mirror` vs. `config.mirror`, `span` vs. `copy` virtuals) and expose clearer symmetry/mirroring controls per scene/effect
- [ ] **Sparkle settings for `tube_piston`** *(Low)* — add configurable sparkle/glitter overlay controls (amount, color, high-band sensitivity) to `ledfx/effects/tube_piston.py`
- [ ] **`tube_monolith_shadow` settings layout & accent punch** *(Low)* — organize settings cleanly in the Scene Editor and improve accent separation / higher spark intensity in `ledfx/effects/tube_monolith_shadow.py`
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
