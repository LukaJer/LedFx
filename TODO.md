# TODO

## Bugs & Quick Fixes
- [ ] **Fix flipped direction in `tube_beat_flash` for Pairs** *(Low)* — second tube fades at the wrong end in Pair layouts (`tube_beat_flash.py` / `layouts.py` segment order)
- [ ] **Fix Digital Rain settings (`tail`, `width`, `tail segments` have no visible effect + stray white segments)** *(Low–Medium)* — inspect `rain` / `digital_rain` rendering, gradient/palette color mapping (white segments when no white is in gradient), and config parameters
- [ ] **Allow all tubes when creating/editing layouts** *(Low)* — show all tubes (not only inactive ones) in the Layout Editor & Stage Grid, with conflict warning/handling on activation
- [ ] **Restrict layout deletion to Edit mode with confirmation + clarify `Apply`** *(Low)* — remove `Delete` from Overview cards, require `confirm()` inside Edit mode, and clarify what `Apply` does vs `Active` toggle
- [ ] **Show scene variants even when Scenes section is collapsed** *(Low)* — keep `.variant-bar` visible outside the collapsible scene grid on Main/Deck cards
- [ ] **Improve startup (1 reconnect try at boot, then manual Connect All)** *(Low)* — limit initial device reconnect attempts to 1 try at boot and rely on the UI Connect Offline/All button afterward
- [ ] **check if tube reconnect is really deactivated**
- [ ] **first specturm bar isn't at the beginning but offset**

## DJ Controller & Live Performance
- [ ] **Improve/change/fix sensitivity & speed sliders** *(Low)* — `unscaleAroundDefault()`, `inferSceneCtlPct()`, `dblclick` reset, and per-deck Sensitivity scoping done; further tuning across custom effect ranges remains open
- [ ] **Speed slider should mostly affect movement speed** *(Low)* — currently prioritizes movement keys in `buildSpeedPatch()` and falls back to `decay`/`gradient_roll`
- [ ] **Improve Vibe Macros** *(Low)*
- [ ] **Add Gradient Editor to Palette Lab tab** *(Medium)* — bring the interactive multi-stop gradient editor into `#pane-lab` to edit/save custom gradients
- [ ] **Check Target & Hit controls** *(Low · needs hardware verification)* — Hold-to-FX pads & active-virtual filtering implemented; hardware verification still open
- [ ] **Sync Hits toggle & Master Hits control** *(Medium)* — add a Master Hits strip and a per-layout option to tie layout hits to Master Hits
- [ ] **Rename Master Hype → Master Energy + parameter toggles & manual Buildup / Drop buttons** *(Medium)* — let user choose which parameters Master Energy scales (speed, decay, sensitivity, reactivity, brightness); replace auto phases with manual **Buildup** (quieter/stripped-back elements) and **Drop** (max brightness, speed, element count, etc.) buttons
- [ ] **Break Hit button (Buildup / Breakdown strip-back)** *(Medium)* — momentary or latched pad that keeps ambient/core elements running while muting high-energy layers/hits before a drop (see [IDEAS.md](IDEAS.md#break-hit-button-buildup--breakdown-strip-back))
- [ ] **Map scenes to Hits (Buildup, Drop, etc.)** *(Medium)* — assign saved scenes to momentary/latched Hit pads for buildup, drop, and custom performance cues
- [ ] **Separate Palette / Speed / Brightness controls per layer (Main, Background, Flash)** *(High)* — independent controls for Main elements, Background (`background_color`, `background_brightness`, `bg_reactive_*`), and Flash/Beat (`beat_flash`, `flash_color`, `strobe_color`, `sparks_color`, `hit_color`)
- [ ] **Effects of Macros vs Variants (tbd)** *(Medium)* — define how Vibe Macros layer modifications on top of Variants
- [ ] **effect queue with preview (for after the drop)**
- [ ] **Support for APC 40 Controller**
- [ ] **add option to keep palette when swithcing variants**
- [ ] **Cycle through Variants when clicking on a secne multiple times**

## Scenes, Layouts & Setups
- [ ] **Improve Layouts tab** *(Medium)* — remaining polish beyond Edit-mode delete & all-tubes selection
- [ ] **Change variants workflow (music-type packs on `tube_beat_flash`)** *(High)* — keep the variant's active elements and triggers, while applying genre/music-type packs (color types, decay: warm/slow for house/warehouse, snappy for techno)
- [ ] **Mirror from Pair / Cross-Layout Sync** *(High · alongside Setups)* — mirror frames or effects pixel-identically from another pair/zone, sync palettes across layouts, and combine with whole-rig effects
- [ ] **Setups (Multi-Zone Choreography)** *(Extreme)* — combine multiple Layouts with whole-rig effects spanning all tubes
- [ ] **shift Palettes for Scenes (=manual color cycle)**
- [ ] **Scene Images/Icons**

## Audio, BPM & Effects
- [ ] **Energy modifier for number of ring/bar elements in `tube_beat_flash`** *(Low)* — scale `flash_count` / `flash_2_count` dynamically with energy/drop state
- [ ] **Energy/bass strength effect on effect speed** *(Medium)*
- [ ] **Energy effect on colors** *(Medium)*
- [ ] **Audio Auto-Gain (AGC) tuning** *(Medium · needs live audio testing)* — live AGC scale / `mel_gain` / `volume` readouts (`#agcReadout`) and `_breakdown_hold` freeze implemented; tuning during live transitions remains open
- [ ] **Check sound-to-light algorithm** *(Medium · needs live audio testing)*
- [ ] **Fix effects that struggle with fast music** *(Medium)*
- [ ] **Improve BPM detection** *(High)* — `aubio.tempo` still reads ~40 BPM too high on live tracks even with 160 Hz LPF + confidence/median smoothing (`AudioAnalysisSource.detected_bpm`); Tap is default in `/control` (`#autoBpmBtn`)
- [ ] **RGBW support** *(High)*
- [ ] **Beat Detection Threshold and Beat only active when Bass present feature**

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
