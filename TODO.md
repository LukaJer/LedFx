# TODO

## DJ Controller & Live Performance
- [x] Split HTML (`ledfx-control.html` + `ledfx_control/*`)
- [x] Scene Cycler on the main tab similar to the color cycler (`previews.js` deck cards + `performance.js` `deckSceneCycleState`)
- [x] Toggle to use tapped/manual BPM or auto-recognized BPM (`#autoBpmBtn`)
- [x] Momentary "Hold-to-FX" Performance Pads (`Z`/`X`/`C`/`V` shortcuts, non-destructive oneshot Blackout/Blinder overlays, BPM Build Up, per-layout `FX Settings` for Strobe & Palette Punch, Sim View oneshot rendering)
- [x] Master Energy / "Hype" Macro Dial (`hype-drop.js`, Chill/Groove/Peak snaps, optional `Scale Bri` default OFF, Scene Cycler tag filter, `Cue on Drop` & `Drop Flash`)
- [ ] **Improve/change/fix sensitivity & speed sliders** *(Low)* — `unscaleAroundDefault()`, `inferSceneCtlPct()`, `dblclick` reset, and per-deck Sensitivity scoping done; further tuning across custom effect ranges remains open
- [ ] **Speed slider should mostly affect movement speed** *(Low)* — currently prioritizes movement keys in `buildSpeedPatch()` and falls back to `decay`/`gradient_roll`
- [ ] **Improve Vibe Macros** *(Low)*
- [x] **Improve color picker** *(Low–Medium)*
- [x] **Show gradient in effect settings only when needed** *(Low)*
- [ ] **Check Target & Hit controls** *(Low)* — Hold-to-FX pads & active-virtual filtering implemented; hardware verification still open
- [ ] **Sync Hits toggle & Master Hits control** *(Medium)* — option to sync Hold-to-FX hits across active layouts plus a master Hits strip
- [ ] **Map scenes to Hits (Buildup, Drop, etc.)** *(Medium)* — assign saved scenes to momentary/latched Hit pads for buildup, drop, and custom performance cues
- [ ] **Separate Palette / Speed / Brightness controls per layer (Main, Background, Flash)** *(Medium)* — independent controls for Main elements, Background (`background_color`, `background_brightness`, `bg_reactive_*`), and Flash/Beat (`beat_flash`, `flash_color`, `strobe_color`, `sparks_color`, `hit_color`), adapting to the active effect schema (`ledfx-control.html`, `ledfx_control/*`)
- [ ] **Break Hit button (Buildup / Breakdown strip-back)** *(Medium)* — momentary or latched pad that keeps ambient/core elements of the active scene running while muting high-energy layers/hits before a drop (see [IDEAS.md](IDEAS.md#break-hit-button-buildup--breakdown-strip-back))
- [ ] **Add  a Gradient Editor in Palettes Tab**

## Scenes, Layouts & Setups
- [x] Scene tab (`#pane-scenes` Scene Editor & Creator)
- [x] Better separation between virtuals and tubes in the Virtuals tab (`Virtuals & Tubes` + `#virtViewSeg` toggle)
- [x] When creating/editing a layout, choose which scenes to copy from other layouts
- [x] Minimal / Deep House Pack (`front`/`back` `Candle Shimmer`, `Sunset Horizon`, `Deep Pulse`, `Minimal Afterglow`, and `Deep House Duo` in `config/config.json`)
- [x] **Scene Variants / Grouping** *(Medium)* — group similar scenes (even with different underlying effects/virtuals) into one card with variant pills, stored in `config.json` (optional `scene_group` + `variant_label` on `Scene`); re-clicking an active grouped tile cycles to the next variant; do not auto-group existing scenes until the user specifies which ones to group
- [x] **Parent `Duo` Layout Template & Inherited Scenes** *(Medium)* — `LayoutProfile` (`parent_layout_id`, `role_map`, `orientation`), `POST /api/layouts` `provision_from_parent`, `PUT /api/scenes` `layout_id`/`role_map` remapping, and DJ Controller `+ New Pair` / deck `role_map` inheritance & `Vert Fit`/`Horiz Fit` orientation filter (`ledfx/api/layouts.py`, `ledfx/scenes.py`, `ledfx_control/*`)
- [ ] **Setups** *(Medium)* Multiple Layouts combined, with effects for the whole setup (Multi-Zone Choreography)
- [ ] **Mirror from Pair / Cross-Layout Sync** *(Medium · alongside Setups)* — mirror frames or effects pixel-identically from another pair/zone, sync palettes across layouts, and combine with whole-rig effects spanning all tubes
- [ ] **Improve layout tab** *(Medium)*
- [x] **Audit scene/layout create & modify flows for accidental overwrites** *(Low)* — clarify which buttons are temporary vs. persisted config changes

## Audio, BPM & Effects
- [x] Autogain settings / gain settings
- [x] Envelope-Driven Drop & Breakdown Detector (`AudioAnalysisSource._update_energy_envelope`, AGC `_breakdown_hold` freeze, `GraphUpdateEvent` telemetry, `TubeEffectBase` breakdown damping / drop accent, `#stEnergyPill` HUD)
- [ ] **Audio Auto-Gain (AGC) tuning** *(Medium · needs live audio testing)* — live AGC scale / `mel_gain` / `volume` readouts (`#agcReadout`) and `_breakdown_hold` freeze implemented; tuning during live transitions remains open
- [ ] **Check sound-to-light algorithm** *(Medium · needs live audio testing)*
- [ ] **Improve BPM detection** *(Medium)* — `aubio.tempo` still reads ~40 BPM too high on live tracks even with 160 Hz LPF + confidence/median smoothing (`AudioAnalysisSource.detected_bpm`); Tap is default in `/control` (`#autoBpmBtn`)
- [ ] **Fix effects that struggle with fast music** *(Medium)*
- [ ] **Energy/bass strength effect on effect speed** *(Low)*
- [ ] **Energy effect on colors** *(Low)*
- [ ] **RGBW support** *(Medium)*

## Packaging, Performance & Long Term
- [ ] **Performance improvements** *(Low for UI/API batching · Medium–Large for deep render/network profiling)*
- [ ] **Executable / AppImage creator** *(Medium–Large)*
- [ ] **Long term: remove unused features, vastly improve mapping & scene creation** *(Large)*
