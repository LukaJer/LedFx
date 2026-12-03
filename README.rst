.. raw:: html

   <div align="center">
     <img src="ledfx_assets/banner.png" alt="LedFx DJ Fork" width="420" />
     <h1>LedFx DJ Fork — Live Tube &amp; Audio Control</h1>
     <p>
       <strong>Low-latency live DJ lighting controller</strong> built on LedFx for 36-segment RGBW WLED tubes
       (<code>4 × 9</code> geometry) on Linux &amp; macOS.
     </p>
     <p>
       <img src="https://img.shields.io/badge/Python-3.11%E2%80%933.14-3776AB?style=flat-square&logo=python&logoColor=white" alt="Python 3.11-3.14" />
       <img src="https://img.shields.io/badge/Platform-Linux%20%7C%20macOS-1f2937?style=flat-square" alt="Linux & macOS" />
       <img src="https://img.shields.io/badge/Tubes-4%C3%979%20RGBW%20WLED-f59e0b?style=flat-square" alt="4x9 RGBW WLED Tubes" />
       <img src="https://img.shields.io/badge/UI-%2Fcontrol%20%7C%20%2Fdj-10b981?style=flat-square" alt="/control and /dj" />
       <img src="https://img.shields.io/badge/Package%20Manager-uv-6366f1?style=flat-square" alt="uv" />
     </p>
   </div>

.. image:: docs/_static/dj_control_2.jpg
   :alt: LedFx Control DJ Interface
   :align: center
   :width: 100%

|

Quick Start
===========

.. code-block:: bash

   # Install runtime, extras & dev dependencies
   uv sync --all-extras --dev

   # Launch LedFx (auto-opens /control; pass --no-open-ui to skip)
   uv run ledfx

Once running, the DJ controller is served directly by LedFx (auto-connects to ``location.host`` with zero CORS setup):

.. list-table::
   :widths: 30 70
   :header-rows: 1

   * - Endpoint
     - Purpose
   * - ``http://127.0.0.1:8888/control`` (or ``/dj``)
     - Local live DJ controller
   * - ``http://<your-lan-ip>:8888/control``
     - LAN access from tablet / second laptop
   * - ``http://127.0.0.1:8888/api/v2/docs``
     - Interactive OpenAPI 3.1 (Scalar) docs

----

What's Inside
=============

1. Live DJ Controller (``ledfx-control.html`` + ``ledfx_control/``)
------------------------------------------------------------------

- **Master Hype & Drop HUD:** Global intensity dial with **Chill / Groove / Peak** snaps, opt-in **Scale Bri**, **Filter Cycler**, **Cue on Drop**, **Drop Flash**, and a live **Energy** state badge (``BREAKDOWN`` / ``NORMAL`` / ``BUILD`` / ``DROP``).
- **Multi-Layout Decks:** Active layouts render side-by-side on **Main** with live **Sim View / Real View** tube previews (including active oneshot flash overlays), per-layout brightness, scene tag & orientation pills (``Vert Fit`` / ``Horiz Fit``), **Scene Variants** cycling, **Scene & Palette Cyclers**, **Vibe Macros**, and **Hold-to-FX Pads**.
- **Scene Designer:** Layout-scoped multi-virtual composer with live preview, tube coverage bar, effect & palette pickers, scene-specific virtual mapping overrides, collapsible **Scene Notes**, **Hide from Live**, and automatic reverse-mapping back to parent templates.
- **Palette Lab:** Interactive palette & 3-band role editor with HSL shift, reverse/rotate, and built-in palette restore.
- **EQ & Spectrum:** High-DPI log-frequency analyzer with draggable **Min Freq / Bass / Mid / High** zone dividers, live **AGC / Mel / Vol** readouts, and 5-band audio EQ.
- **Layouts & Virtuals:** Saved Layouts Overview with ``+ New Layout``, inheritance from parent templates (auto-naming ``Pair I``, ``Pair II``, ...), **Graphical Stage Grid** with **Flip X / Flip Y** & LED-0 start markers, plus **Virtuals & Tubes** with **Tube Arranger**.

Keyboard Shortcuts
^^^^^^^^^^^^^^^^^^

.. list-table::
   :widths: 20 80
   :header-rows: 1

   * - Key
     - Action
   * - ``1`` – ``9``
     - Trigger scenes in active deck / zone
   * - ``Z`` / ``X`` / ``C`` / ``V``
     - Hold-to-FX Pads: **Blackout** / **Strobe** / **Blinder** / **BPM Build Up**
   * - ``B`` / ``T`` / ``E`` / ``M``
     - Master **Blackout** / **Tap BPM** / **EQ Tab** / **Main Tab**

2. Tube-Native Effects (``ledfx/effects/tube_*.py``)
----------------------------------------------------

18 custom effects tailored to ``4 × 9`` RGBW tubes, with breakdown damping, drop accents, and symmetric multi-tube mirroring via ``TubeEffectBase``:

.. list-table::
   :widths: 24 76
   :header-rows: 1

   * - Category
     - Effects
   * - **Beat & Flash**
     - ``tube_beat_flash``, ``tube_kick_strobe``, ``tube_beat_pulse``, ``tube_ring_beat``, ``tube_solid_beat``, ``tube_gate``
   * - **Spatial & 2D**
     - ``tube_band_play``, ``tube_split_vu``, ``tube_piston``, ``tube_helix``, ``tube_strobe_helix``, ``tube_vortex``, ``tube_lighthouse``
   * - **Flow & Motion**
     - ``tube_tiktok``, ``tube_tide``, ``tube_echo``, ``tube_halo``, ``tube_wave``

3. Zero-Latency Audio Engine, 5-Band EQ & Drop Detector
-------------------------------------------------------

- **5-Band FFT EQ (``ledfx/effects/audio.py``):** Zero-latency frequency-domain EQ (``60 Hz``, ``250 Hz``, ``1 kHz``, ``4 kHz``, ``12 kHz``, ``-24`` to ``+24 dB``) applied in ``pre_process_audio()`` before melbank & beat detection, alongside ``input_gain``, ``autogain``, ``autogain_target``, and ``autogain_speed``.
- **Custom Beat Band & BPM:** ``beat_min_freq`` / ``beat_max_freq`` drive ``volume_beat_now()`` and ``beat_power()``, paired with 160 Hz biquad LPF BPM detection (with **Tap** default in ``/control``).
- **Drop & Breakdown Detector:** Envelope tracker freezes autogain during sustained breakdowns (``_breakdown_hold``) and streams live telemetry (``agc_gain``, ``mel_gain``, ``volume``, ``energy_state``, ``drop_now``, ``bass_ratio``) over ``GraphUpdateEvent``.

4. Physical Layout Profiles & Template Inheritance (``/api/layouts``)
---------------------------------------------------------------------

- **Layout Profiles (``ledfx/api/layouts.py``):** Stored in ``config/config.json`` with ``devices``, ``virtuals``, ``grid_cells``, ``scene_tag``, and ``orientation`` (``vertical`` / ``horizontal``).
- **Template Inheritance:** Child layouts (e.g. ``Pair I``, ``Pair II``) inherit scenes from a parent template (``Pair``) via ``role_map`` and optional ``provision_from_parent`` virtual auto-creation—activating/editing scenes on the template updates every derived pair automatically.
- **Device Auto-Reconnect Toggle:** ``auto_reconnect_devices`` in ``LedFxConfig`` paired with manual ``POST /api/devices/{id}`` reconnects and thread-safe device/audio locking.

----

Project Tracking & Docs
=======================

.. list-table::
   :widths: 25 75
   :header-rows: 1

   * - Document
     - Description
   * - `TODO.md <TODO.md>`_
     - Prioritized backlog with effort ratings (``Low`` / ``Medium`` / ``High`` / ``Extreme``)
   * - `IDEAS.md <IDEAS.md>`_
     - Rig, choreography & performance controller concepts
   * - `BUGS.md <BUGS.md>`_
     - Open findings and resolved bug log
   * - `AGENTS.md <AGENTS.md>`_
     - Fork architecture, conventions & tooling rules

----

Testing & Checks
================

.. code-block:: bash

   # Run isolated fork unit tests (no live server required)
   uv run --offline --isolated --locked --python 3.12 --group dev pytest -v --noconftest \
     tests/test_layouts.py \
     tests/test_audio_eq.py \
     tests/test_drop_detector.py \
     tests/test_oneshot_hits.py \
     tests/test_atmospheric_tube_effects.py \
     tests/test_house_pack_scenes.py \
     tests/test_melbank_config.py \
     tests/test_device_lifecycle_regressions.py \
     tests/test_device_config_locking.py

   # Run lint & formatting checks
   uv run prek run --all-files

   # Run strict Pyrefly type check against baseline
   uv run --isolated --locked --python 3.12 --group dev python tools/pyrefly_check.py --error-stale-baseline
