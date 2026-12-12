# TODO

## Next Up
- [ ] **Better Scene Cards & Hover Preview** *(Low for cached snapshot thumbnails · Low–Medium for simulated JS mini-canvas · Medium–High for true backend-rendered preview)* — make scene cards visually distinct while staying minimalist, plus a floating mini-preview popover on hover without disturbing live LEDs

## Bugs & Quick Fixes
- [ ] **Breakdown Gate is still buggy for DnB** *(Low–Medium)* — investigate & tune Breakdown Gate (`bass_share`, `Gate TRH`, kick/beat support, and lockout interaction) specifically for Drum & Bass (~170–175 BPM breakbeats + heavy sub/Reese bass + dense high-frequency breaks)
- [ ] **DMX Address Map bars still updating when no DMX layout is active** *(Low)* — in the DMX tab's Address Map, fixture channel values/bars keep updating even when no DMX layout is active (ensure inactive DMX virtuals/devices stop driving or zero their universe channels)
- [ ] **Remove yellow hover border on layouts in Main tab** *(Low)* — remove the amber/yellow border highlight when hovering the mouse over layout cards on the Main tab
- [ ] **Fix `Libelle` circular vs 2-column tube numbering (tbc)** *(Low–Medium)* — `Libelle` 6-tube effects mix circular vs top-to-bottom 2-column order (unify ordering or add circular virtual)

## DJ Controller & Live Performance
- [ ] **Improve Master Energy bar layout (`#hypeSec`)** *(Low)* — tighten and rebalance the Master Energy bar layout (header, slider, parameter/action toggles, Break/Drop controls)
- [ ] **Live Mode toggle (hide setup/design tabs during a gig) (tbd)** *(Low)* — one-click Live Mode toggle that hides setup tabs (`Scene Designer`, `Palette Lab`, `Layouts`, `Tubes`, `DMX`, `Settings`) and keeps only `Main`, active layout decks, `Live Settings`, and `EQ & Spectrum`
- [ ] **Improve Vibe Macros** *(Low)*
- [ ] **Check Target & Hit controls** *(Low · needs hardware verification)* — Hold-to-FX pads & active-virtual filtering implemented; hardware verification still open
- [ ] **Add Gradient Editor to Palette Lab tab** *(Medium)* — bring the interactive multi-stop gradient editor into `#pane-lab` to edit/save custom gradients
- [ ] **Sync Hits toggle & Master Hits control** *(Medium)* — add a Master Hits strip and a per-layout option to tie layout hits to Master Hits
- [ ] **Energy / Break / Drop / Queue settings** *(Medium)* — configure Break strip-back targets, Drop boost intensity/extras, optional **2s auto-Drop after Break release**, and Scene Queue behavior (Break/Drop/Hit scene mapping & Auto Breakdown/Drop triggers are now in **Live Settings**)
- [ ] **Improve Vibe / Genre Pack settings** *(Low–Medium)* — add an **Ambient** preset pack and mood presets for selected palettes
- [ ] **Effects of Macros vs Variants (tbd)** *(Medium)* — define how Vibe Macros layer modifications on top of Variants
- [ ] **Support for APC40 controller (WebMIDI)** *(Medium–High)* — map Akai APC40 pads, faders, and knobs via browser WebMIDI (`navigator.requestMIDIAccess()`)
- [ ] **Transparent Overlay Effects (persistent `Virtual._oneshots` layers)** *(Medium–High)* — extend `Virtual._oneshots` into persistent toggleable/momentary composited overlay layers (Sparkles, Strobe/Blackout Gate, Build Riser, Dim/Tint) that blend additively or alpha-blended on top of any active scene without restarting it, optionally replacing or augmenting Break/Build-up scenes
- [ ] **Separate Palette / Speed / Brightness controls per layer (Main, Background, Flash)** *(High)* — independent controls for Main elements, Background (`background_color`, `background_brightness`, `bg_reactive_*`), and Flash/Beat (`beat_flash`, `flash_color`, `strobe_color`, `sparks_color`, `hit_color`)

## Scenes, Layouts & Setups
- [ ] **Finish Tubes tab redesign (WIP)** *(Medium)* — Graphical Stage Grid physical layout view polish and tube/segment order indicators
- [ ] **Scene Images / Icons** *(Low–Medium)* — optional icons or thumbnails on scene tiles
- [ ] **Improve Layouts tab** *(Medium)* — remaining polish beyond Edit-mode delete & all-tubes selection
- [ ] **DMX Stage Positioning in Layout Editor** *(Medium–High)* — visual 2D stage placement for DMX PARs, washers, strobes, and smoke machines inside the Layout Editor (feeding into the live DMX preview)
- [ ] **Rank Variants by Energy (`I → II → III` = Chill → Groove → Peak)** *(Medium)* — order scene variants from lowest to highest energy with an optional Master Energy toggle that auto-selects the matching variant when Energy crosses Chill/Groove/Peak thresholds
- [ ] **Combine similar `Libelle` `tube_beat_flash` scenes** *(Low)* — consolidate redundant Libelle `tube_beat_flash` variations into cleaner energy-ranked `I / II / III` variants
- [ ] **"Port / Adapt Scene to Layout" in Scene Designer** *(Medium)* — pick any existing scene (e.g. from `Libelle` or `Pair`) and auto-map its virtuals/effects onto another layout's virtuals with smart role/geometry matching
- [ ] **Rework scene energies vs. tags (TBD)** *(Low–Medium)* — explore separate energy/mood boxes or a mood-palette-style selection (matching energy/mood scenes on top + collapsible Other Scenes)
- [ ] **New scenes for `LeRi` and `top, mid, bottom`** *(Low)* — create dedicated scenes targeting `LeRi` and `top`/`mid`/`bottom` tube zones
- [ ] **Genre Pack Phase 2: `tube_beat_flash` feel overrides** *(Medium)* — populate `GenrePack.effect_feel` for `tube_beat_flash` (`decay_curve`, `attack_hold`, `base_decay`, `base_pulse`, `min_beat_gap`) while preserving active elements, `pick_mode`, `flash_style`, and triggers
- [ ] **Mirror from Pair / Cross-Layout Sync** *(High · alongside Setups)* — mirror frames or effects pixel-identically from another pair/zone, sync palettes across layouts, and combine with whole-rig effects
- [ ] **Setups (Multi-Zone Choreography)** *(Extreme)* — combine multiple Layouts with whole-rig effects spanning all tubes

## Audio, BPM & Effects
- [ ] **Reduce sound-to-LED latency — deeper code upgrades (see [LATENCY.md](LATENCY.md))** *(Medium)* — quick wins (`fft_size: 2048`, `sample_rate: 120`, Linux `PIPEWIRE_LATENCY=256/44100`) are done; remaining upgrades: zero-window-delay IIR bandpass kick detector (~30–40 ms savings) and audio-synced virtual render wakeup (~8–16 ms savings)
- [ ] **Energy/bass strength effect on effect speed** *(Medium)*
- [ ] **Energy effect on colors** *(Medium)*
- [ ] **Audio Auto-Gain (AGC) tuning** *(Medium · needs live audio testing)* — live AGC scale / `mel_gain` / `volume` readouts (`#agcReadout`) and `_breakdown_hold` freeze implemented; tuning during live transitions remains open
- [ ] **Check sound-to-light algorithm** *(Medium · needs live audio testing)*
- [ ] **Fix effects that struggle with fast music** *(Medium)*
- [ ] **Review effects/scene code & better mirroring settings** *(Medium)* — audit tube vs. 1D effect mirroring (`self.mirror` vs. `config.mirror`, `span` vs. `copy` virtuals) and expose clearer symmetry/mirroring controls per scene/effect
- [ ] **Speed (movement) vs. Decay (duration) semantics audit (TBD / brainstorm)** *(Medium)* — define a clear, consistent rule where `speed` controls element movement on a layout/virtual and `decay` controls element duration/trail length, then audit and adjust effects & saved scenes to match
- [ ] **Improve BPM detection (onset-envelope autocorrelation / comb-filter BPM tracker)** *(High)* — replace/augment `aubio.tempo` (which reads ~40 BPM too high on live tracks) with an onset-envelope autocorrelation / comb-filter BPM tracker biased toward `110–180 BPM` electronic tempos (plus optional Ableton Link / MIDI Clock); Tap is default in `/control` (`#autoBpmBtn`)
- [ ] **Refine Beat Gate & Beat Detection (TBD / brainstorm)** *(Medium)* — brainstorm further refinements to gate thresholds/modes, beat detection accuracy, and visual feedback on the EQ & Spectrum tab
- [ ] **Configurable Beat Gate per scene/effect** *(Medium)* — allow individual scenes or effects to override or bypass the global Beat/Bass Gate
- [ ] **Improve BPM Lockout & tighter BPM-grid beat detection limiter** *(Medium)* — improve existing `beat_lockout_pct` behavior and add a tighter BPM-expected-beat window / phase-locked gate to inhibit overtriggering
- [ ] **Zone boundary behavior: brickwall cut vs. rolloff (TBD)** *(Low–Medium)* — investigate how beat/bass/low-mid/high-mid/high zone edges behave (currently hard bin slices across overlapping triangular Mel filters) and whether smoother crossover rolloffs feel better
- [ ] **Auto beat frequencies & range detection + long-term beat prediction** *(High)* — automatically detect optimal kick/beat frequency bounds and eventually predict beats ahead of time to cancel audio/processing latency
- [ ] **Add sparkles to `concentric`** *(Low)*
- [ ] **Restructure effect settings for all used tube & classic effects** *(Medium)* — add `tube_beat_flash`-style grouped `EFFECT_FIELD_LAYOUTS` sections, clean labels, conditional toggles, and unused-key hiding for the remaining used `tube_*` effects (`tube_beat_pulse`, `tube_helix`, `tube_lighthouse`, `tube_kick_strobe`, `tube_strobe_helix`, `tube_piston`, `tube_ring_beat`, `tube_solid_beat`, `tube_gate`, `tube_split_vu`, `tube_wave`, `tube_tiktok`), top used classics (`strobe`, `scan`, `real_strobe`, `bar`, `rain`, `fade`, `scan_multi`, `power`, `gradient`, `plasma2d`, `concentric`, `energy`, `blade_power_plus`, `scroll_plus`, `lava_lamp`, `digitalrain2d`), and missing keys like `base_decay`/`energy_count_scale` in `tube_beat_flash`
- [ ] **RGBW support** *(High)*

## Packaging, Performance & Long Term
- [ ] **Split config file** *(Medium–High)* — split monolithic `config.json` into separate domain files (e.g. `scenes.json`, `palettes.json`, `layouts.json`, `dmx.json`, `genre_packs.json`, `live_settings.json`, plus machine-local `devices.json` / `audio.json`) for cleaner git diffs and effortless cross-laptop syncing
- [ ] **Config merger tool** *(Medium)* — CLI or UI tool to diff and selectively merge two `config.json` files (e.g. syncing scenes, palettes, layouts, genre packs, live settings, and DMX fixtures between Linux & Mac rigs without clobbering machine-specific audio/device settings)
- [ ] **Further refactoring? (TBD)** *(Medium–High)* — audit growing frontend (`ledfx_control/*.js`) and backend (`audio.py`, `tube_*.py`, custom APIs) modules for cleanup, deduplication, and maintainability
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
- [x] **Main tab layout clicks, Police easter egg scoping, Break/Drop restore hardening, DMX inactive preview zeroing & Physical Tubes online/connect UX** (`M33`–`M36`, `L18`)
- [x] **Bass / Beat Gate fix & rework** (`M37`, `M23`: `hybrid`/`energy`/`beat_timer` modes, steady-bass envelope tracking, switchable `Bass`/`Beat` Dampen buttons replacing ON/OFF toggle, and live spectrum-view gate indicator)
- [x] **Unified 4-band audio split (Bass / Low-Mid / High-Mid / High)** (`MelbanksConfig.max_frequencies = (250, 1000, 3500, 15000)` unified with `AudioAnalysisSource` `low_mids_power()` / `high_mids_power()` + backwards-compatible `mids_power()`, `POWER_FUNCS_MAPPING`, all 8 tube effect band/trigger selectors, and 4 draggable color-coded zones in EQ & Spectrum)
- [x] **Semantic 4-Band + Background Palettes, Diagonal-Split Alt Colors, Trigger-Driven Mapping & Palette Variants** (`ColorPalette` in `config.json` via `/api/palettes`, BG bar beneath 4 band blocks, optional per-band diagonal-split alt color with auto-contrasting fallback, trigger-driven `buildColorPatch()` with `beat → Low-Mid` & `Apply BG` toggle, grouped Palette Variants with re-click cycling, Variant Cycler mode, and upgraded Palette Lab)
- [x] **Lower Energy → Ambient Light & Stronger `tube_beat_flash` Energy Scaling** (collapsible **Energy Options & BG Tuning** drawer in `#hypeSec` with `Speed`/`Sens`/`Decay`/`Bri`/`Elements`/`Beat Skip`/`Ambience` cards, live BG Baseline / Chill BG Lift / Peak BG Darken / Zero-BG Wakeup sliders, and Break/Drop/Cycler cards; inverse `base_brightness`/`ember_brightness`/`background_brightness` lift in Chill & darkening in Peak, soft Chill `flash_brightness`, `min_beat_gap` speed scaling without `decay` collision, `base_decay` scaling, stronger `tube_beat_flash` element scaling, and integer-safe `beat_skip` cadence scaling)
- [x] **Better `tube_monolith_shadow` options & settings structure** (`tube_monolith_shadow.py` expanded with 8 `carve_mode`s incl. `center_in`/`bar_sweep`/`random_tube`/`alternate_tubes`, `tube_spread` stagger, 4-band `carve_trigger` & `spark_trigger`, `shadow_color` tint, `hum_speed`, `base_pulse` + `base_pulse_source`, `spark_enabled`, `spark_brightness`, `spark_style` `pixel`/`ring`/`bar`, `spark_placement` `anywhere`/`in_shadow`/`rim`, `spark_decay`, and a second independent `Static Sparks 2` layer `spark_2_*`; grouped `EFFECT_FIELD_LAYOUTS` sections in `scenes-virtuals.js` matching `tube_beat_flash`, plus trigger-aware palette & Master Energy decay support in `performance.js`)
- [x] **Groove / Breakdown Gate rework, Breakdown Mid/High Glow & Live EQ/BPM VU Meters** (AGC-invariant `bass_share()` + `beat_gate_threshold` replacing instant `min_volume` false triggers, fixed `volume_beat_now()` gate ordering, smooth `gate_flash_scale()` & `breakdown_glow()` in `audio.py` / `tube_base.py` / `tube_beat_flash.py`, clean zone-only spectrum above 5-Band EQ, matching draggable 2-bar VU meters for Breakdown Gate & Beat/BPM Lockout with live playhead + `Est. BPM` pill, prominent Dampen buttons, and live top-bar `#hdrGatePill`)
- [x] **Anti-jitter stateful Breakdown Gate, Reset Gate, Monolith BG mapping, Live Settings & Scene Notes in `config.json`, and Grouped Mood Palettes** (stateful `_gate_is_open` + `_gate_want_close_since` full `Gate Delay` hold + hysteresis & `1.6s` Bass Share decay in `audio.py`; `↺ Reset Gate` button; `tube_monolith_shadow` `base_color` mapped to palette BG; `LiveSettingsConfig` & `GET/PUT /api/live_settings` with localStorage migration; auto-saved `scene_notes` + migration; grouped Mood Palettes in Live Settings)
