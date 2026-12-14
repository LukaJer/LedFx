# AGENTS.md

Guidance for AI coding agents working in the LedFx repository.

## Project Overview

LedFx (`pyproject.toml`, version `2.2.0`) is a network-based LED effect controller written in Python (`>=3.11,<3.15`) using `asyncio` and `aiohttp`. It analyses audio input (via `sounddevice`, `aubio-ledfx`, `samplerate-ledfx`, `audio-hotplug`), renders pixel effects with NumPy, and streams frames to LED devices over network/serial protocols (via `ledfx-senders`, WLED/DDP, E1.31, Art-Net, LIFX, OpenRGB, Hue, Nanoleaf, Twinkly, Flux, etc.).

Dependencies and environments are managed with `uv` (`uv.lock`) and built with `pdm-backend`.

## Common Commands

```bash
# Install all dependencies (runtime + extras + dev tools)
uv sync --all-extras --dev

# Run LedFx from source
uv run ledfx

# Run the full test suite (boots a live LedFx subprocess + LIFX emulator via tests/conftest.py)
uv run pytest -v --timeout=120

# Run isolated unit/spec tests without booting the live LedFx server
uv run pytest -v --noconftest tests/api_v2/test_committed_spec.py tests/api_v2/test_spec_lint.py

# Run all CI lint, formatting, and static checks
uv run prek run --all-files

# Run Pyrefly strict type checker against the pyrefly_errors.json baseline
uv run --isolated --locked --python 3.12 --group dev python tools/pyrefly_check.py --error-stale-baseline

# Prune fixed errors from pyrefly_errors.json (never use --update-baseline to silence new errors)
uv run --isolated --locked --python 3.12 --group dev python tools/pyrefly_check.py --prune-baseline

# Regenerate the committed OpenAPI v2 spec (run on Linux / Python 3.12 with all extras)
uv run ledfx --dump-openapi openapi/ledfx-v2.json
```

## Repository Layout

- `ledfx/` — Main Python package:
  - `__main__.py` — CLI entry point, logging setup, argument parsing.
  - `core.py` — `LedFxCore` lifecycle, event loop, thread pool, and subsystem orchestration.
  - `events.py` — `Event` definitions and `Events` pub/sub dispatcher.
  - `errors.py` — Domain exceptions (`LedFxError`, `NotFound`, `Conflict`, `Invalid`, `Unavailable`, `SafeMode`) mapped to HTTP responses.
  - `utils.py` — Shared utilities, `BaseRegistry`, and `RegistryLoader`.
  - `virtuals.py`, `scenes.py`, `playlists.py`, `presets.py`, `transitions.py`, `silence_scene.py` — Virtual strips/matrices, scenes, playlists, presets, transitions, and silence-scene automation.
  - `devices/` — `Device` base class and protocol implementations.
  - `effects/` — `Effect` / `DummyEffect` base classes, audio analysis (`audio.py`, `melbank.py`), oneshots, and effect plugins.
  - `configuration/` — Pydantic v2 config models (`LedFxConfig`, `PluginConfig`, `TypedConfig`), `ConfigStore`, schema/field helpers, and `migrations/`.
  - `api/` — Legacy v1 `RestEndpoint` handlers, WebSocket handler, origin policy, and `v2/` typed REST API.
  - `integrations/` — Spotify, MQTT / Home Assistant, QLC+.
  - `nowplaying/` — MPRIS (Linux), SMTC (Windows), and album art / gradient extraction.
  - `sendspin/` — Sendspin audio streaming integration (`python_version >= 3.12`).
- `tests/` — Pytest suite; `tests/conftest.py` launches a live LedFx server with `LEDFX_API_VALIDATE_RESPONSES=1` and an emulated LIFX matrix device.
- `openapi/` — Committed OpenAPI 3.1 spec (`ledfx-v2.json`) and `oasdiff-levels.txt`.
- `tools/` — Maintenance scripts (`pyrefly_check.py`, `classvar_audit.py`, `update_scalar.py`, `bump_frontend_version.py`).
- `ledfx_frontend/` — Prebuilt frontend bundle (excluded from linting/typechecking; do not hand-edit).
- `ledfx_assets/` — Bundled icons, shaders/assets, and static resources.
- `docs/` — Sphinx + MyST documentation (`docs/api_v2.md` documents the v2 API contract).

## Architecture & Conventions

### Core & Lifecycle
- `LedFxCore` (`ledfx/core.py`) owns the `asyncio` event loop, `ThreadPoolExecutor`, `ConfigStore`, and managers (`Devices`, `Virtuals`, `Effects`, `Scenes`, `PlaylistManager`, `Integrations`, `HttpServer`, `ZeroConfRunner`, `NowPlayingService`, `SilenceSceneController`).
- Do **not** import or use `sounddevice` in `ledfx/__main__.py` (explicitly warned at top of file).

### Plugin Discovery (`BaseRegistry`)
- `Device`, `Effect`, `RestEndpoint`, and `Integration` subclasses are auto-discovered via `BaseRegistry` and `RegistryLoader` (`ledfx/utils.py`).
- Decorate intermediate/abstract base classes with `@BaseRegistry.no_registration` so they are not registered as concrete plugins.

### Configuration (`ledfx/configuration/`)
- `ConfigStore` (`ledfx/configuration/store.py`) is the single reader/writer for `config.json` and portable domain files (`scenes.json`, `palettes.json`, `layouts.json`, `virtuals.json`, `devices.json`, `genre_packs.json`, `live_settings.json`, and `dmx.json` for DMX `templates`/`fixtures` while `transport`/`com_port`/`refresh_rate` stay machine-local in `config.json`), using debounced atomic writes (only rewriting changed domain files), automatic splitting of stock/monolithic `config.json`, single-file full-snapshot backups in `/api/config`, and `SafeMode` (`ensure_writable`) when config is read-only or corrupt.
- Plugin configs inherit from `PluginConfig` (frozen Pydantic v2 `BaseModel` with `extra="allow"` and `defer_build=True`). `PluginConfig.__pydantic_init_subclass__` preserves subclass field declaration order for `/api/schema` and UI forms.
- Access plugin config through `TypedConfig` (`plugin.config`) and mutate only via `update_config()` (direct assignment to `plugin.config` raises `AttributeError`).
- `Device.OUTPUT_KEYS` lists config keys that require rebuilding the underlying device output when changed.

### REST API: v1 vs v2
- **v1 (`ledfx/api/`)**: `RestEndpoint` subclasses; keeps legacy HTTP 200 failure envelopes for backwards compatibility.
- **v2 (`ledfx/api/v2/`)**: New API work goes here. Typed `Router` handlers under `/api/v2` with strict Pydantic request validation, RFC 9457 `application/problem+json` error responses from `LedFxError`, and auto-generated OpenAPI 3.1 schema (`openapi/ledfx-v2.json`) served at `/api/v2/openapi.json` and `/api/v2/docs` (Scalar).
- When changing `/api/v2` routes or models:
  - Bump `API_VERSION` in `ledfx/api/v2/core/app.py` (minor for additions, major for breaking changes).
  - Regenerate `openapi/ledfx-v2.json` and keep it within `SPEC_BUDGET_BYTES` (`tests/api_v2/test_committed_spec.py`).

## Code Quality & Tooling Rules

- **Ruff (`pyproject.toml`, `.pre-commit-config.yaml`)**: `G004` is enabled — always use lazy `%s` formatting in `_LOGGER.*(...)` calls, never f-strings.
- **Pyrefly (`pyproject.toml`)**: Configured with `preset = "strict"`, `python-platform = "linux"`, and `explicit-any = "error"`. Use `object` or concrete types instead of `Any`. Existing diagnostics are ratcheted in `pyrefly_errors.json`; new errors fail CI.
- **ClassVar Audit**: `tools/classvar_audit.py` verifies `ClassVar` annotations match their literal values.
- **Vendored/Generated Files**: Do not manually edit `ledfx_frontend/` or `ledfx/api/v2/docs/scalar.standalone.js` (use `python tools/update_scalar.py --sync` if `SCALAR_VERSION` changes).

## Custom DJ / Fork Additions

- **DJ Controller (`ledfx-control.html` + `ledfx_control/`)**: Live controller served by `HttpServer` (`ledfx/http_manager.py`) at `/control` and `/dj`, with static assets in `ledfx_control/` (`control.css`, `core.js`, `scenes-virtuals.js`, `performance.js`, `audio-eq.js`, `previews.js`, `hype-drop.js`, `scene-designer.js`, `dmx.js`) served at `/ledfx_control` (also works via `file://` with `<script defer>`). Responsive across desktop and mobile (`<=680px` DPR=1 cap, `ResizeObserver` canvas size caching, smart tab/visibility `visualisation_update` WS gating, in-place DMX poll DOM updates, and background timer gating — see `PERFORMANCE.md`). Includes a segmented VU meter top bar (`#eFill`), a unified `.top-chrome` header with full-width live spectrum (`#hdrSpecCanvas`), clickable live Breakdown Gate pill (`#hdrGatePill`), and a 2-row `.hdr-fx-box` (BPM, Master Blackout/Whiteout, Energy HUD when AGC is ON, momentary **SMOKE** + **Auto-Puff**, and **STROBE**), a **Live Settings** tab (`#pane-live-settings` for Genre/Vibe Packs, Break/Drop/Hit scene mapping, Auto Breakdown/Drop, Smoke Auto-Puff & Strobe) and a matching **Settings** tab (`#pane-diag` with Connection/Audio/Interface cards, split Config Files inspector/reload/import/export, Full Snapshots, and Diagnostics) sharing a 2-column `.live-set-grid` + horizontal `.live-set-row` hybrid layout with subtle muted 3 px left accents, the top **Master Energy** dial (`#hypeSec` with Chill/Groove/Peak snaps, Break/Drop, Scene Queue, and a collapsible **Energy Options & BG Tuning** drawer with `Speed`/`Sens`/`Decay`/`Bri`/`Elements`/`Beat Skip`/`Ambience` cards, live BG Baseline / Chill Lift / Peak Darken / Zero-BG Wakeup sliders, and Drop/Break/Cycler automation cards), multi-layout decks with unified live tube & DMX spotlight previews (`previews.js` `mapVirtualFrameToDevicePixels`), Scene & Palette Cyclers, Scene Designer (parent-only pill layout selector with active-scene dots, auto-open active scene per layout, single smart **Save** button, auto-saved quick tags, unified `0%–100%` / `-100%..+100%` slider readouts with raw hover tooltips and low/high endpoint hints), interactive multi-stop Gradient & Curve Editor, Vibe Macros, Hold-to-FX Pads, a dedicated **Tubes** tab (`Tube Virtuals | Physical Tubes`, excluding DMX devices/virtuals), and **EQ & Spectrum** (clean zone-only spectrum above 5-Band EQ with live `1024/2048` FFT & `Mean/RMS/Punch` Band Power selectors, `%`-aligned dimensionless readouts, followed by **Beat Gate & Timing** with live Bass Share / Punch / Gate Output VU + draggable `Gate TRH`, live `Est. BPM` pill, Beat Level VU + draggable `THR`, and live sweeping BPM Lockout playhead).
- **USB-to-DMX512 Universe & Fixture Patcher (`ledfx/dmx_universe.py`, `ledfx/devices/dmx_usb.py`, `ledfx/api/dmx.py`, `ledfx/configuration/models.py`, `ledfx_control/dmx.js`)**: Shared 512-channel universe supporting `sim` (no hardware), `enttec_pro`, and `open_dmx` (FTDI RS-485) over `pyserial`. Uses **Parent DMX Fixture Templates** (`DmxFixtureTemplate`: `r`/`g`/`b`/`w`/`dimmer`/`strobe`/`smoke`/`const:<N>`, multi-zone `pixel_count`) and **cloned Fixture Instances** (`DmxFixtureInstance`: `name`, `template_id`, `start_address`, linked `device_id`) managed via `/api/dmx` (including `group_virtual` to stitch color fixtures into a multi-pixel LedFx virtual, and kind-wide `smoke`/`strobe` triggers). Color fixtures auto-create `dmx_usb` LedFx devices/virtuals. The **DMX** tab features `Patched Devices | DMX Virtuals | Device Types` subtabs, collapsible Universe & Add/Edit drawers, an interactive **DMX Address Map** (white-bordered device boxes with live RGB/Smoke/Strobe bars, compacted `+N free` gap pills, `Mode: Push`/`Overlap`, `⇤`/`⇥` address swap, and single-device inspector with throttled per-channel faders), and a **DMX Virtuals** manager for grouped and per-fixture DMX virtuals.
- **Zero-Latency 5-Band Audio EQ, Unified 4-Band Split, Gain, BPM, Groove/Breakdown Gate, IIR Kick Detector & Audio-Synced Render Wakeup (`ledfx/effects/audio.py`, `ledfx/effects/melbank.py`, `ledfx/virtuals.py`, `ledfx/events.py`, `ledfx/configuration/models.py`, `ledfx/api/utils.py`)**: `MelbanksConfig.max_frequencies` defaults to `(250, 1000, 3500, 15000)` Hz (Bass / Low-Mid / High-Mid / High) and serves as the single unified source of truth for both melbanks and `AudioAnalysisSource` band powers (`beat_power()`, `bass_power()`, `lows_power()`, `low_mids_power()`, `high_mids_power()`, backwards-compatible `mids_power()`, `high_power()`, plus `POWER_FUNCS_MAPPING` and tube effect band/trigger selectors). `AudioInputConfig` exposes live-editable `fft_size` (`1024` / `2048`), `eq_enabled`, `eq_low` (60 Hz), `eq_low_mid` (250 Hz), `eq_mid` (1 kHz), `eq_high_mid` (4 kHz), `eq_high` (12 kHz), `input_gain`, `autogain`, `autogain_target`, and `autogain_speed`; `AudioAnalysisConfig` adds `band_power_mode` (`mean` | `rms` | `punch`), `beat_min_freq`, `beat_max_freq`, `beat_threshold`, `beat_bass_gate`, `beat_gate_threshold`, `beat_gate_delay`, `beat_gate_dampen`, `beat_gate_target`, `beat_gate_mode`, `beat_gate_inhibit_sputter`, `beat_gate_inhibit_sparks`, `active_bpm`, and `beat_lockout_pct` (all permitted in `PERMITTED_KEYS["audio"]`). `Melbank` auto-tunes smoothing (`mel_smoothing.alpha_decay = 0.45`, `mel_gain.alpha_rise = 0.60`) when `fft_size <= 1024` and interpolates/equalizes narrow sub-bass bins on `log_bass`/`matt_mel`; `AudioAnalysisSource` computes fractional `5×N` boundary-bar zone weights in `freq_power()` (`mean`/`rms`/`punch`), runs a zero-window-delay C-speed `aubio.digital_filter` HPF→LPF kick bandpass (`_update_iir_kick_and_bass`) directly on raw PCM for ~30–40 ms faster `volume_beat_now()` triggers and rhythmic `bass_punch()` modulation (so flat DnB/techno sub/Reese drone pads close the Groove gate reliably instead of holding it open), computes AGC-invariant `bass_share()` (`0..1`), stateful anti-jitter gate (`_gate_is_open` + `_gate_want_close_since` enforcing true `beat_gate_delay` hold with re-open hysteresis, resettable via `POST /api/audio/energy/reset` / `↺ Reset Gate`), smooth `gate_flash_scale()`, `gate_sputter_scale()`, `gate_spark_scale()`, and `breakdown_glow()`, while `AudioInputSource.wait_for_audio_hop()` phase-locks audio-reactive `Virtual.thread_function()` loops to fresh audio hops (~8–16 ms latency reduction). Also runs smoothed `detected_bpm()` (with outlier rejection & breakdown freeze) and the **Envelope-Driven Drop & Breakdown Detector** (`_update_energy_envelope`).
- **Tube-Native & Classic Effect Additions (`ledfx/effects/tube_*.py`, `ledfx/effects/power.py`, `ledfx/effects/rain.py`, `ledfx/virtuals.py`, `ledfx/effects/oneshots/oneshot.py`)**: `TubeEffectBase` (`tube_base.py`) provides 4x9 RGBW tube geometry, beat/audio envelope helpers (with smooth `gate_flash_scale` flash inhibition and `breakdown_glow` mid/high decay stretch), shared `mirror_tube_sides()` + `_should_mirror_sides()` X-side mirroring, and symmetric `mirror` handling (`self.mirror = False` to bypass 1D strip reversal); `tube_beat_pulse.py` adds `symmetry_mode`, `origin`, `direction`, `wave_count`, `mirror_sides`, smoothed `audio_punch` + beat shockwave rings, and `bg_layer` (`off`/`counter_wave`/`glow`); `tube_beat_flash.py` includes `base_decay` for the resting Base Layer, `energy_count_scale`, smooth Groove Gate flash inhibition, breakdown mid/high glow, and black (`#000000`) flash alpha-blending; `tube_piston.py` & `power.py` alpha-blend sparks so `#000000` visibly carves through bright backgrounds; `tube_twinkle.py` provides a non-audio-reactive ambient tube effect (steady/breathing base, static or drifting 1-element ornament rings, and autonomous sine-bell fairy-light twinkles, powering the calm `Xmas I`–`V` scenes and `Xmas` palette group); `tube_fluorescent.py` uses 4 clean color roles (`base_color`, `wave_color`, `tube_color`/`tube_alt_color`, `element_2_color`) with auto-derived arc & cathode end-cap tints, 2-way 4-band+BG palette mapping, and Breakdown Gate sputter/strike inhibition; `tube_monolith_shadow.py` renders negative-space industrial monolith glow (`hum_speed`, optional `base_pulse` + `base_pulse_source`) carved by 8 shadow modes (`slice_up`/`slice_down`/`center_split`/`center_in`/`bar_sweep`/`random_tube`/`alternate_tubes`/`blackout_dip`), `tube_spread`, 4-band `carve_trigger` & `spark_trigger`, tinted `shadow_color`, and two independent static spark layers (`spark_enabled`, `spark_brightness`, `spark_style`, `spark_placement`, `spark_decay`, plus `spark_2_*`), grouped cleanly in `EFFECT_FIELD_LAYOUTS`; `rain.py` adds a smooth interpolated `speed` slider (`0.05–2.0`). `Virtual._flush_simple_segments()` supports split-device `mapping: "copy"` across reordered 4×9px tube bars, `Virtual._fire_update_event()` skips pixel copy/event dispatch when no visualization listener is active and applies active `_oneshots` on a copied frame for Sim View parity, `Melbanks.send_melbank_event()` gates on `GRAPH_UPDATE` listeners and throttles UI broadcasts to 30 Hz (bypassed on `drop_now`), and `Virtuals.create_from_config()` keeps virtuals belonging exclusively to disabled layouts inactive on boot.
- **Device Auto-Reconnect Toggle (`auto_reconnect_devices`)**: `LedFxConfig.auto_reconnect_devices` (default `True`, permitted in `PERMITTED_KEYS["core"]`) controls whether `NativePacketDevice` (`ledfx/devices/native_packet.py`) and `WLED` (`ledfx/devices/wled.py`) automatically schedule background retries for offline devices.
- **Physical Layout Profiles (`ledfx/api/layouts.py`, `ledfx/configuration/models.py`)**: `LedFxConfig.layout_profiles` (`dict[str, LayoutProfile]`) and `LedFxConfig.active_layout_id` store named virtual `segments`/`rows`/`grouping` mappings with optional `scene_tag` filtering, managed via `GET/POST/PUT/DELETE /api/layouts` and the **Layouts** tab in `ledfx-control.html`. Disabling a layout deactivates its exclusive virtuals (persisting `active: False` and zeroing DMX universe channels) and excludes them from `All Zones` live targets.
- **Unified Genre / Vibe Packs, Live Settings & Semantic 4-Band + BG Palettes (`ledfx/api/genre_packs.py`, `ledfx/api/palettes.py`, `ledfx/api/live_settings.py`, `ledfx/configuration/models.py`, `ledfx_control/hype-drop.js`, `ledfx_control/performance.js`, `ledfx_control/scene-designer.js`)**: `LedFxConfig.genre_packs` (`dict[str, GenrePack]` with 3-point `min`/`mid`/`max` `EnergyRange`, `palettes`, and Phase-2 `effect_feel`) and `LedFxConfig.active_genre_pack_id` persist global genre packs (`House`, `DnB`, `Techno`, `Warehouse`, plus user-created packs) via `GET/POST/PUT/DELETE /api/genre_packs`, managed in **Live Settings** with unified 3-handle range sliders and grouped Mood Palette chips. `LedFxConfig.live_settings` (`LiveSettingsConfig`) persists Smoke Auto-Puff, DMX/Tubes Strobe, per-layout Break/Drop/Hit scene mappings, Auto Breakdown/Drop, and Pack Drive toggles via `GET/PUT /api/live_settings`, and Scene Designer auto-saves `scene_notes` directly to `config.json`. `LedFxConfig.palettes` (`list[ColorPalette]` with `bg`, `low`, `low_mid`, `high_mid`, `high`, optional per-band `alt` diagonal splits, `group`, and `variant_label`) persists via `GET/POST /api/palettes`, driving trigger-aware `buildColorPatch()` (`beat` → `low_mid`, `tube_monolith_shadow` `base_color` → `bg`, 2-way `tube_fluorescent` mapping, auto-contrasting alt fallback, `Apply BG` toggle without double-adding `background_color` on `base_color` tube effects), BG-bar palette swatches, grouped Palette Variants with re-click cycling, non-destructive per-zone live **Hue Shift** slider (`-180°..+180°` with palette-relative colorbar, auto-reset on palette click), Palette Lab per-layout `From Active:` pills, and `Next Variant` Palette Cycler modes. Drives Master Energy piecewise scaling curves, Palette Mood grouping (mood palettes on top + persistent collapsible Other Palettes + auto-checked cycle pool across Main & decks), live-color per-layout `Keep Palette`, and re-click scene variant cycling (`I → II → III → I`).
- **Tube Hardware Geometry**: Each WLED tube has 36 RGBW segments (4 per side, starting at the same side of the tube) — `grouping=4` treats each 4-segment ring as 1 ring-segment for linear effects, while `grouping=1` addresses all 36 segments individually for spirals/2D effects.
- **Known bugs, backlog, ideas & thoughts (`BUGS.md`, `TODO.md`, `IDEAS.md`, `THOUGHTS.md`)**: Open review findings live in `BUGS.md`, active feature/fix tasks live in `TODO.md`, future rig ideas live in `IDEAS.md`, and open design questions/brainstorming live in `THOUGHTS.md`. Update them whenever you find/fix bugs or add/plan fork features, and keep `AGENTS.md` in sync.
