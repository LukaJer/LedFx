# Fork Architecture Reference

Detailed map of the custom DJ / live-performance additions in this LedFx fork.
Keep this file in sync whenever subsystems, endpoints, or major UI modules are added or refactored.

## 1. DJ Controller (`ledfx-control.html` + `ledfx_control/`)

Live controller served by `HttpServer` (`ledfx/http_manager.py`) at `/control` and `/dj` (with auto-cache-busting `?v=<mtime>`), with static assets in `ledfx_control/` served at `/ledfx_control` (also works via `file://` with `<script defer>` — see [`ledfx_control/README.md`](../../ledfx_control/README.md) for load order and shared globals).

- **Performance & Responsiveness (`docs/fork/PERFORMANCE.md`):** Responsive across desktop and mobile (`<=680px` DPR=1 cap, `ResizeObserver` canvas size caching, smart tab/visibility `visualisation_update` WS gating, in-place DMX poll DOM updates, and background timer gating).
- **Top Chrome & Global Controls:** Segmented VU meter top bar (`#eFill`), unified `.top-chrome` header with full-width live spectrum (`#hdrSpecCanvas`), clickable live Breakdown Gate pill (`#hdrGatePill`), Quick Command Palette (`Ctrl+K`/`/`), Compact Mode toggle, and 2-row `.hdr-fx-box` (BPM, Master Blackout/Whiteout, Energy HUD when AGC is ON, momentary **SMOKE** + **Auto-Puff**, and **STROBE**).
- **Master Energy & Decks:** Top **Master Energy** dial (`#hypeSec` with Chill/Groove/Peak snaps, Break/Drop, Scene Queue, and collapsible **Energy Options & BG Tuning** drawer with `Speed`/`Sens`/`Decay`/`Bri`/`Elements`/`Beat Skip`/`Ambience` cards, live BG Baseline / Chill Lift / Peak Darken / Zero-BG Wakeup sliders, and Drop/Break/Cycler automation cards). Multi-layout decks with unified live tube & DMX spotlight previews (`previews.js`, `Sim | Real` & `Grid | Optics` Tube Optics frosted diffuser-bleed / borderless blend / 4-side wrap / inverse-gamma preview), minimalist SVG effect glyphs on scene tiles, and a floating 300 ms hover preview popover backed by `POST /api/scenes/{scene_id}/preview` (`ledfx/api/scene_preview.py`).
- **Tabs:** **Main**, **Layouts**, **Tubes** (`Tube Virtuals | Physical Tubes`, excluding DMX, with bulk & per-tube RGBW/gamma calibration and WLED firmware controls), **DMX**, **Scene Designer** (parent-only pill layout selector with active-scene dots, auto-open active scene per layout, single smart **Save** button, `Copy FX`/`Paste FX`, auto-saved quick tags, unified `0%–100%` / `-100%..+100%` slider readouts), **Palette Lab** (`Color Palettes | Parametric Palettes`, interactive multi-stop Gradient & Curve Editor), **Live Settings** (Genre/Vibe Packs, Break/Drop/Hit scene mapping, Auto Breakdown/Drop, Smoke Auto-Puff & Strobe), **EQ & Spectrum** (zone-only spectrum, 5-Band EQ, live `1024/2048` FFT & `Mean/RMS/Punch` selectors, Beat Gate & Timing with draggable `Gate TRH`/`THR` and sweeping BPM Lockout playhead), and **Settings** (Connection/Audio/Interface, split Config Files inspector/reload/import/export, Full Snapshots, Diagnostics).

## 2. USB-to-DMX512 Universe & Fixture Patcher

Files: `ledfx/dmx_universe.py`, `ledfx/devices/dmx_usb.py`, `ledfx/api/dmx.py`, `ledfx/configuration/models.py`, `ledfx_control/dmx.js`.

- Shared 512-channel universe supporting `sim` (no hardware), `enttec_pro`, and `open_dmx` (FTDI RS-485) over `pyserial`.
- **Parent DMX Fixture Templates** (`DmxFixtureTemplate`: `r`/`g`/`b`/`w`/`dimmer`/`strobe`/`smoke`/`const:<N>`, multi-zone `pixel_count`) and **cloned Fixture Instances** (`DmxFixtureInstance`: `name`, `template_id`, `start_address`, linked `device_id`) managed via `/api/dmx` (including `group_virtual` to stitch color fixtures into a multi-pixel LedFx virtual, and kind-wide `smoke`/`strobe` triggers). Color fixtures auto-create `dmx_usb` LedFx devices/virtuals.
- **DMX Tab:** `Patched Devices | DMX Virtuals | Device Types` subtabs, collapsible Universe & Add/Edit drawers, interactive **DMX Address Map** (`Mode: Push`/`Overlap`, `⇤`/`⇥` address swap, single-device inspector with throttled per-channel faders), and **DMX Virtuals** manager.

## 3. Audio DSP, 5-Band EQ, Groove/Breakdown Gate & IIR Kick Detector

Files: `ledfx/effects/audio.py`, `ledfx/effects/audio_dsp/{eq,iir_kick,breakdown_gate,band_power,bpm_beat,reactive}.py`, `ledfx/effects/melbank.py`, `ledfx/virtuals.py`, `ledfx/events.py`, `ledfx/configuration/models.py`, `ledfx/api/utils.py`.

- `MelbanksConfig.max_frequencies` defaults to `(250, 1000, 3500, 15000)` Hz (Bass / Low-Mid / High-Mid / High) as the single unified source of truth for melbanks and `AudioAnalysisSource` band powers (`beat_power()`, `bass_power()`, `lows_power()`, `low_mids_power()`, `high_mids_power()`, backwards-compatible `mids_power()`, `high_power()`, `POWER_FUNCS_MAPPING`).
- `AudioInputConfig`: live-editable `fft_size` (`1024`/`2048`), `eq_enabled`, `eq_low` (60 Hz), `eq_low_mid` (250 Hz), `eq_mid` (1 kHz), `eq_high_mid` (4 kHz), `eq_high` (12 kHz), `input_gain`, `autogain`, `autogain_target`, `autogain_speed`, `input_profile` (`booth`|`room_mic`|`laptop_mic`; `laptop_mic` enables a 45 Hz rumble HPF on raw PCM, mirrors positive low-end EQ into IIR kick/bass RMS, and relaxes reverb-smeared `bass_punch` / low-end floors in the Breakdown Gate).
- `AudioAnalysisConfig`: `band_power_mode` (`mean`|`rms`|`punch`), `beat_min_freq`, `beat_max_freq`, `beat_threshold`, `beat_bass_gate`, `beat_gate_threshold`, `beat_gate_delay`, `beat_gate_dampen`, `beat_gate_target`, `beat_gate_mode`, `beat_gate_inhibit_sputter`, `beat_gate_inhibit_sparks`, `active_bpm`, `beat_lockout_pct` (all in `PERMITTED_KEYS["audio"]`).
- Zero-window-delay C-speed `aubio.digital_filter` HPF→LPF kick bandpass (`_update_iir_kick_and_bass`) directly on raw PCM for ~30–40 ms faster `volume_beat_now()` triggers and rhythmic `bass_punch()` modulation; AGC-invariant `bass_share()` (`0..1`); stateful anti-jitter gate (`POST /api/audio/energy/reset`); smooth `gate_flash_scale()`, `gate_sputter_scale()`, `gate_spark_scale()`, `breakdown_glow()`; `AudioInputSource.wait_for_audio_hop()` phase-locking audio-reactive `Virtual.thread_function()` loops; smoothed `detected_bpm()` and Envelope-Driven Drop & Breakdown Detector (`_update_energy_envelope`).

## 4. Tube-Native & Classic Effect Additions

Files: `ledfx/effects/tube_*.py`, `ledfx/effects/power.py`, `ledfx/effects/rain.py`, `ledfx/effects/scan_multi.py`, `ledfx/virtuals.py`, `ledfx/effects/oneshots/oneshot.py`.

- **Tube Hardware Geometry:** Each WLED tube has 36 RGBW segments (4 per side, starting at the same side of the tube) — `grouping=4` treats each 4-segment ring as 1 ring-segment for linear effects, while `grouping=1` addresses all 36 segments individually for spirals/2D effects.
- **`TubeEffectBase` (`tube_base.py`):** 4×9 RGBW tube geometry, shared `parse_rgb`, `tube_phase_offsets`, `TubeAudioFrame`, `TubeBandTracker`, `eval_tube_trigger()`, `read_gate_scales()`, `is_breakdown_inhibited()`, `blend_overlay_rgb()` (dark-carve alpha-blending), `mirror_tube_sides()` + `_should_mirror_sides()`, and symmetric `mirror` handling (`self.mirror = False` to bypass 1D strip reversal).
- **Custom/Enhanced Effects:** `tube_beat_pulse.py`, `tube_beat_flash.py`, `tube_piston.py`, `tube_twinkle.py` (ambient non-audio-reactive), `tube_fluorescent.py`, `tube_monolith_shadow.py`, `rain.py` (smooth `speed`), `scan_multi.py` (4-band mode, independent band stepping, eye shapes, blend modes).
- **Virtual & Event Optimizations:** `Virtual._flush_simple_segments()` supports split-device `mapping: "copy"` across reordered 4×9px tube bars; `Virtual._fire_update_event()` skips copy/dispatch with no listener and applies active `_oneshots` for Sim View parity; `Melbanks.send_melbank_event()` throttles UI broadcasts to 30 Hz (bypassed on `drop_now`); `Virtuals.create_from_config()` keeps virtuals belonging exclusively to disabled layouts inactive on boot.

## 5. Device Output Conditioning, 4-Byte RGBW DDP (`0x1B`) & WLED Firmware API

Files: `ledfx/devices/utils/output_conditioning.py`, `ledfx/devices/utils/ddp_rgbw_sender.py`, `ledfx/devices/{__init__,ddp,wled,udp,e131,dmx_usb}.py`, `ledfx/api/{wled_info,wled_discover}.py`, `ledfx/mdns_manager.py`.

- `Device.Config` adds opt-in float64 output conditioning (`output_gamma`, `black_crush`, 4-phase ordered `temporal_dither` masked to non-zero channels, never mutating upstream pixel buffers).
- `DDPDevice`/`WLEDDevice` add `white_mode` (`None`/`Zero`/`Accurate`/`Brighter`/`Dual`), `white_gain`, and `white_tint`, switching between 3-byte `DDPSender` (`0x0B`) and 4-byte `DDPRgbwSender` (`0x1B`).
- `/api/devices/{device_id}/wled_info` exposes `/json/info`+`/json/cfg` diagnostics, allowlisted safe `POST /json/cfg` writes (`no-gc`, `maxbri`, `timeout`, `light.gc.*`, `hw.led.{rgbwm,maxpwr}`, `wifi.sleep`), fresh-tube provisioning, and reboot.
- `/api/wled/discover` + `ZeroConfRunner.scan_wled_devices()` browse `_wled._tcp.local.` mDNS services, classify discovered tubes (`matched` / `ip_changed` / `new`), heal drifted DHCP IPs in place (`heal_wled_device_address()`), and support 1-click add/provision from the Physical Tubes tab.
- `LedFxConfig.auto_reconnect_devices` (default `True`, in `PERMITTED_KEYS["core"]`) controls background offline retries; `WLEDDevice.resolve_address()` actively probes `/json/info` before marking raw-IP devices online.

## 6. Physical Layout Profiles, Genre Packs, Live Settings & 4-Band Palettes

Files: `ledfx/api/{layouts,genre_packs,palettes,live_settings}.py`, `ledfx/configuration/models.py`, `ledfx_control/{hype-drop,palettes,palette-lab,energy-scaling,performance,scene-designer}.js`.

- **Layouts:** `LedFxConfig.layout_profiles` (`dict[str, LayoutProfile]`) and `active_layout_id` store named virtual `segments`/`rows`/`grouping` mappings with optional `scene_tag` filtering (`/api/layouts`). Disabling a layout deactivates its exclusive virtuals (persisting `active: False` and zeroing DMX channels) and excludes them from `All Zones`.
- **Genre Packs & Live Settings:** `LedFxConfig.genre_packs` (`House`, `DnB`, `Techno`, `Warehouse`, plus user packs with 3-point `min`/`mid`/`max` `EnergyRange`, `palettes`, `effect_feel`, and optional `audio_tuning` such as `tempo_range` applied non-destructively on pack switch) via `/api/genre_packs`; `LedFxConfig.live_settings` (`LiveSettingsConfig`) via `/api/live_settings`.
- **Semantic 4-Band + BG Palettes:** `LedFxConfig.palettes` (`kind: "color" | "parametric"`, `bg`/`low`/`low_mid`/`high_mid`/`high`, optional `alt` diagonal splits, `group`, `variant_label`, OKLCH `default_hue` & `slots`) via `/api/palettes`, driving trigger-aware `buildColorPatch()`, per-scene `effect.config.palette_slots` overrides, `0°–360°` live Base Hue, and Palette/Scene Cycler modes.

## 7. Persistent Overlays & Backend Live Performance State

Files: `ledfx/effects/overlays/layers.py`, `ledfx/energy_scaling.py`, `ledfx/palettes_engine.py`, `ledfx/roles.py`, `ledfx/live_state.py`, `ledfx/live/{_base,composer,holds,triggers,cyclers,sync,setups}.py`, `ledfx/api/{overlays,overlay,live_state,live_state_action,setups}.py`.

- **`OverlayLayer`:** `SolidHoldOverlay`, `DimOverlay`, `StrobeOverlay`, `SparkleOverlay`, `BuildRiserOverlay` extending `Oneshot` with named `overlay_id` slots, `z_order`, explicit `blend_mode` (`alpha`/`additive`/`multiply`/`carve`/`max`), indefinite persistence, smooth release, and strict `update(dt, audio)` vs. idempotent `apply()` separation (`/api/overlays`, `/api/overlays/{overlay_id}`).
- **`Virtual` Base vs. Runtime Config & Frame Mirror:** Canonical `_base_effect_config` (persisted in `virtuals.json`, read by Scenes & Scene Designer) separated from in-place `apply_runtime_effect_config()` (zero disk writes, zero flicker) with pre-activation composition on `Virtuals.set_effect()`. Lock-safe `_mirror_targets` / `push_mirrored_frame()` (`copy`, `reverse_tubes`, `flip_lr`, `reverse_pixels`) pushes leader frames to followers at render rate while keeping follower overlays independent.
- **Portable Roles (`ledfx/roles.py`):** Canonical semantic layout roles (`all`, `copy`, `matrix`, `rings`, `left`/`right`, `odd`/`even`, `outer`/`inner`, `top`/`mid`/`bottom`) with deterministic fallback chains, collision deduplication, dynamic cross-layout inference, and DMX isolation (`resolve_scene_for_layout()`).
- **`LivePerformanceManager` (`ledfx/live_state.py` facade + `ledfx/live/` mixins):**
  - `_base.py`: `GLOBAL_ZONE`, `RIG_ZONE` (`"__rig__"`), `_PREF_FIELDS`, `_norm_zone`, `TYPE_CHECKING` `_LiveStateHost` stub.
  - `composer.py`: `ComposerMixin` (zone/scope resolution including `"__rig__"`, Master Energy scaling, OKLCH & 4-band palette mapping, Live Hue Shift, follower modifiers, `compose_effect_config`, `recompose`).
  - `holds.py`: `HoldsMixin` (overlay-backed Master/Zone Blackout/Whiteout & Hold-to-FX pads).
  - `triggers.py`: `TriggersMixin` (atomic zero-flash `activate_scene`, Whole-Rig vs. member-zone DDP arbitration, Break/Drop/Hit momentary stacks, Scene Queue, Auto-Breakdown/Drop).
  - `cyclers.py`: `CyclersMixin` (server-side Scene/Palette/Hue Cyclers and `_cycler_loop`).
  - `sync.py`: `SyncMixin` (acyclic depth-1 cross-layout `scene_link` and `frame_mirror` coordination).
  - `setups.py`: `SetupsMixin` (Named Rig Setups persisted in `config/setups.json`, auto-provisioned `rig-<id>-*` Whole-Rig spatial virtuals, DDP conflict arbitration, and atomic Multi-Zone Cues via `/api/setups` and `/api/cues`).
  - Exposed at `GET/PATCH/PUT /api/live_state`, `POST /api/live_state/action`, and `Event.LIVE_STATE_UPDATE` WS broadcast.
