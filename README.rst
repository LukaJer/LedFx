.. raw:: html

   <div align="center">
     <img src="ledfx_assets/banner.png" alt="LedFx DJ Fork" width="420" />
     <h1>LedFx DJ Fork</h1>
     <p>
       <strong>Low-latency live DJ lighting controller</strong> built on LedFx for 36-segment RGBW WLED tubes
       (<code>4 × 9</code> geometry), USB-DMX512 fixtures, and real-time audio-reactive shows.
     </p>
     <p>
       <img src="https://img.shields.io/badge/Python-3.11%E2%80%933.14-3776AB?style=flat-square&logo=python&logoColor=white" alt="Python 3.11-3.14" />
       <img src="https://img.shields.io/badge/Platform-Linux%20%7C%20macOS-1f2937?style=flat-square" alt="Linux & macOS" />
       <img src="https://img.shields.io/badge/Tubes-4%C3%979%20RGBW%20WLED-f59e0b?style=flat-square" alt="4x9 RGBW WLED Tubes" />
       <img src="https://img.shields.io/badge/UI-%2Fcontrol%20%7C%20%2Fdj-10b981?style=flat-square" alt="/control and /dj" />
       <img src="https://img.shields.io/badge/DMX512-USB%20Universe-8b5cf6?style=flat-square" alt="DMX512" />
       <img src="https://img.shields.io/badge/Package%20Manager-uv-6366f1?style=flat-square" alt="uv" />
     </p>
   </div>

.. image:: docs/_static/dj_control_2.jpg
   :alt: LedFx Control DJ Interface
   :align: center
   :width: 100%

|

Highlights
==========

.. list-table::
   :widths: 28 72
   :header-rows: 1

   * - Area
     - What it brings
   * - **Live DJ Controller**
     - Zero-build web UI at ``/control`` & ``/dj`` with multi-layout decks, Master Energy dial, Break/Drop/Hit pads, Scene & Palette Cyclers, and ``Sim | Real`` + ``Optics`` previews.
   * - **Server-Side Live State**
     - Non-destructive runtime modifiers (Energy, OKLCH & 4-band palettes, Hue Shift, persistent Overlays) synced across all connected clients over WebSockets.
   * - **24 Tube-Native Effects**
     - Purpose-built for ``4 × 9`` RGBW tubes with breakdown damping, drop accents, and symmetric multi-tube mirroring.
   * - **Zero-Latency Audio DSP**
     - 5-band FFT EQ, C-speed IIR kick detector, Groove/Breakdown Gate, Drop Detector, and audio-hop phase-locked rendering.
   * - **4-Byte RGBW & Gamma**
     - Native DDP ``0x1B`` RGBW white extraction, float64 output gamma, black crush, temporal dithering, and WLED firmware controls.
   * - **USB-to-DMX512 Universe**
     - 512-channel universe (``sim`` / ``enttec_pro`` / ``open_dmx``) with reusable fixture templates, address map, and smoke/strobe triggers.

----

Quick Start
===========

.. code-block:: bash

   # Install runtime, extras & dev dependencies
   uv sync --all-extras --dev

   # Launch LedFx (auto-detects ./config/ and opens /control; pass --no-open-ui to skip)
   uv run ledfx

.. note::

   When run from the repo, LedFx automatically loads portable domain configs from ``./config/``
   and creates a machine-local, gitignored ``config/config.json`` on first launch. Pass ``-c <path>`` to override.

.. list-table::
   :widths: 36 64
   :header-rows: 1

   * - Endpoint
     - Purpose
   * - ``http://127.0.0.1:8888/control`` *(or ``/dj``)*
     - Local live DJ controller
   * - ``http://<your-lan-ip>:8888/control``
     - LAN access from a tablet or second laptop
   * - ``http://127.0.0.1:8888/api/v2/docs``
     - Interactive OpenAPI 3.1 (Scalar) documentation

----

Controller & Shortcuts
======================

The controller is organized into focused live and prep tabs:

- **Main:** Master Energy dial (``Chill / Groove / Peak``), Break/Drop, Scene Queue, multi-layout decks with live previews, 4-band & OKLCH Parametric Palettes, Cyclers, and Hold-to-FX pads.
- **Scene Designer & Palette Lab:** Layout-scoped multi-virtual composer with hover previews, ``Copy/Paste FX``, per-scene palette slot locks, and live OKLCH/4-band palette editing.
- **Tubes & DMX:** Physical tube RGBW/gamma calibration + WLED firmware drawer, and a 512-channel DMX fixture patcher with interactive Address Map.
- **EQ & Spectrum / Live Settings / Layouts:** Real-time log-frequency analyzer with draggable Beat Gate thresholds, Genre/Vibe Packs (``House``, ``DnB``, ``Techno``, ``Warehouse``), and template-inherited stage layouts.

.. list-table::
   :widths: 22 78
   :header-rows: 1

   * - Shortcut
     - Action
   * - ``1`` – ``9``
     - Trigger scenes in active deck / zone
   * - ``Z`` / ``X`` / ``C`` / ``V``
     - Hold-to-FX Pads: **Blackout** / **Strobe** / **Blinder** / **BPM Build Up**
   * - ``B`` / ``T`` / ``E`` / ``M``
     - Master **Blackout** / **Tap BPM** / **EQ Tab** / **Main Tab**
   * - ``Ctrl+K`` / ``/``
     - Quick Command Palette

----

Tube-Native Effects
===================

Tailored to ``4 × 9`` RGBW tubes via ``TubeEffectBase`` (``ledfx/effects/tube_*.py``):

.. list-table::
   :widths: 24 76
   :header-rows: 1

   * - Category
     - Effects
   * - **Beat & Flash**
     - ``tube_beat_flash``, ``tube_kick_strobe``, ``tube_beat_pulse``, ``tube_ring_beat``, ``tube_solid_beat``, ``tube_gate``
   * - **Spatial & 2D**
     - ``tube_band_play``, ``tube_split_vu``, ``tube_piston``, ``tube_helix``, ``tube_strobe_helix``, ``tube_vortex``, ``tube_lighthouse``, ``tube_monolith_shadow``
   * - **Flow & Ambient**
     - ``tube_tiktok``, ``tube_tide``, ``tube_echo``, ``tube_halo``, ``tube_wave``, ``tube_amp_glow``, ``tube_break_relay``, ``tube_fluorescent``, ``tube_reese_swell``, ``tube_twinkle``

----

Documentation
=============

.. list-table::
   :widths: 30 70
   :header-rows: 1

   * - Document
     - Description
   * - `docs/fork/ARCHITECTURE.md <docs/fork/ARCHITECTURE.md>`_
     - Full technical map of fork subsystems, APIs, DSP, overlays, and live state
   * - `ledfx_control/README.md <ledfx_control/README.md>`_
     - Frontend ``<script defer>`` module load order and shared globals
   * - `ROADMAP.md <ROADMAP.md>`_
     - Active plans, upcoming tiers, and prioritized backlog
   * - `plans/ <plans/>`_
     - Detailed design plans (``A1``–``A6``, UI & cleanup plans)
   * - `BUGS.md <BUGS.md>`_
     - Open bugs and review findings
   * - `AGENTS.md <AGENTS.md>`_
     - Contributor & AI agent conventions, commands, and tooling rules

----

Testing & Checks
================

.. code-block:: bash

   # Fast offline fork verification (Python unit tests, ClassVar audit, AST checks, JS syntax & unit tests)
   ./tools/check_fork.sh

   # Full lint & formatting checks
   uv run prek run --all-files

   # Strict Pyrefly type check against baseline
   uv run --isolated --locked --python 3.12 --group dev python tools/pyrefly_check.py --error-stale-baseline
