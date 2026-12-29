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
- `ConfigStore` (`ledfx/configuration/store.py`) is the single reader/writer for `config.json` and portable domain files (`scenes.json`, `palettes.json`, `layouts.json`, `virtuals.json`, `devices.json`, `genre_packs.json`, `live_settings.json`, `setups.json` for `setups`/`setup_cues` while `active_setup_id` stays machine-local in `config.json`, and `dmx.json` for DMX `templates`/`fixtures` while `transport`/`com_port`/`refresh_rate` stay machine-local in `config.json`), using debounced atomic writes (only rewriting changed domain files), automatic splitting of stock/monolithic `config.json`, single-file full-snapshot backups in `/api/config`, and `SafeMode` (`ensure_writable`) when config is read-only or corrupt.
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

This fork extends LedFx with a live DJ controller (`/control`, `/dj`), USB-to-DMX512 universe, 5-band audio EQ + IIR kick/breakdown gate, 4×9 RGBW tube effects, 4-byte RGBW DDP (`0x1B`) + output gamma/dither + WLED firmware controls, layout profiles, genre packs, 4-band/OKLCH palettes, persistent overlays, and server-side `LivePerformanceManager` (`ledfx/live_state.py` + `ledfx/live/` mixins).

- **Full Fork Architecture Map:** [`docs/fork/ARCHITECTURE.md`](docs/fork/ARCHITECTURE.md) — read this when working on fork subsystems.
- **Frontend Load Order & Globals:** [`ledfx_control/README.md`](ledfx_control/README.md) — vanilla `<script defer>` module order and shared globals.
- **Offline Verification Runner:** `tools/check_fork.sh` — runs fork Python `unittest` suites, `tools/classvar_audit.py`, AST `Any`/`G004` checks, `node --check ledfx_control/*.js`, and `node --test tests/js` in one command.
- **Shared Unit-Test Fakes:** [`tests/fakes.py`](tests/fakes.py) — reusable `FakeVirtual`, `FakeEffect`, `FakeAudio`, and `make_events()` stubs for offline tests.
- **Tube Hardware Geometry:** Each WLED tube has 36 RGBW segments (4 per side, starting at the same side) — `grouping=4` addresses 9 rings; `grouping=1` addresses all 36 segments individually.
- **Planning, Bugs & Docs (`ROADMAP.md`, `BUGS.md`, `THOUGHTS.md`, `plans/`, `docs/fork/`):**
  - Open review findings live in `BUGS.md` (open-only); active plans/backlog live in `ROADMAP.md` (open-only) + `plans/`; human brainstorming notes live in `THOUGHTS.md` (keep for human input).
  - Always include `config/` changes in commits when config files change.
  - Keep `docs/fork/ARCHITECTURE.md`, `ledfx_control/README.md`, `tools/check_fork.sh`, `tests/fakes.py`, and `AGENTS.md` up to date as you work.
