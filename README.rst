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

   # Launch LedFx (auto-detects ./config/ and opens /control; pass --no-open-ui to skip)
   uv run ledfx

.. note::

   When run from the repo, LedFx automatically uses ``./config/`` whenever ``config.json``
   or any of the git-tracked portable domain files (``layouts.json``, ``scenes.json``,
   ``palettes.json``, ``virtuals.json``, ``devices.json``, ``genre_packs.json``,
   ``live_settings.json``, ``dmx.json``) are present, creating a machine-local, gitignored
   ``config/config.json`` on first launch. Pass ``-c <path>`` to override.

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

- **Unified Header FX Bar:** Full-width live spectrum, **BPM** (Tap default / Auto toggle), Master **Blackout / Whiteout**, live **Energy** state badge (``BREAKDOWN`` / ``NORMAL`` / ``BUILD`` / ``DROP``), momentary **SMOKE** + **Auto-Puff**, and **DMX STROBE**.
- **Master Energy & Drop HUD:** Global intensity dial with **Chill / Groove / Peak** snaps, momentary/latchable **Break** strip-back, momentary **Drop** + **Scene Queue** (Shift+click / right-click), and a collapsible **Energy Options & BG Tuning** drawer containing 7 scaling toggle cards (**Speed**, **Sensitivity**, **Decay**, **Brightness**, **Elements**, **Beat Skip**, **Ambience**), live ambience sliders (**BG Baseline**, **Chill BG Lift**, **Peak BG Darken**, **Zero-BG Wakeup**), and automation cards (**Filter Cycler**, **Cue on Drop**, **Drop Flash**, **Auto Break/Drop**).
- **Multi-Layout Decks:** Active layouts render side-by-side on **Main** with live **Sim View / Real View** tube & DMX spotlight previews (including active oneshot flash overlays), per-layout brightness, scene tag & orientation pills (``Vert Fit`` / ``Horiz Fit``), **Scene Variants** re-click cycling (``I → II → III → I``), **Keep Palette** live-color preservation, **Apply BG** toggle, **Semantic 4-Band + BG Palettes** (BG bar below 4 band blocks, optional diagonal-split alt colors, grouped **Palette Variants** with re-click cycling, **Palette Moods**, ``↻ Shift``), **Scene & Palette Cyclers** (including **Next Variant** mode), **Vibe Macros**, and **Hold-to-FX Pads** (including per-layout **Hit Scene**).
- **Live Settings:** Unified **Genre / Vibe Packs** (``House``, ``DnB``, ``Techno``, ``Warehouse`` + custom packs with 3-point ``min``/``mid``/``max`` Energy Range sliders and Mood Palette pools), **Smoke Machine** Auto-Puff, **DMX Strobe** target/rate/dimmer, and per-layout **Break / Drop / Hit Scene** mapping with **Auto Breakdown / Auto Drop** triggers.
- **Scene Designer & Palette Lab:** Layout-scoped multi-virtual composer with live preview, tube coverage bar, effect & palette pickers, scene-specific virtual mapping overrides, collapsible **Scene Notes**, **Hide from Live**, automatic reverse-mapping back to parent templates, plus **Palette Lab** (persisted to ``config/config.json`` via ``/api/palettes``) with live search, horizontal bordered variant groups, ``BG`` + 4 bands editor, optional diagonal-split alt colors, HSL shift, reverse/rotate, and built-in palette restore.
- **EQ & Spectrum:** High-DPI log-frequency analyzer with draggable **Min Freq / Bass / Low-Mid / High-Mid / High** zone dividers, stationary **THR** beat threshold line, **Beat Gate & Timing** (``hybrid``/``energy``/``beat_timer`` modes with live ``GATE ACTIVE`` / ``GATE OPEN`` / ``GATE OFF`` indicator), live **AGC / Mel / Vol** readouts, and 5-band audio EQ.
- **Dedicated Tubes, DMX, Layouts & Settings Tabs:** Separate **Tubes** tab (``Tube Virtuals | Physical Tubes`` with **Tube Arranger**), **DMX** tab (``Patched Devices | DMX Virtuals | Device Types`` with interactive **DMX Address Map**), **Layouts** tab (inheritance from parent templates, **Graphical Stage Grid** with **Flip X / Flip Y**), and combined **Settings** tab (Connection, Sim View, **Reload Config**, Diagnostics).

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

23 custom effects tailored to ``4 × 9`` RGBW tubes, with breakdown damping, drop accents, and symmetric multi-tube mirroring via ``TubeEffectBase``:

.. list-table::
   :widths: 24 76
   :header-rows: 1

   * - Category
     - Effects
   * - **Beat & Flash**
     - ``tube_beat_flash``, ``tube_kick_strobe``, ``tube_beat_pulse``, ``tube_ring_beat``, ``tube_solid_beat``, ``tube_gate``
   * - **Spatial & 2D**
     - ``tube_band_play``, ``tube_split_vu``, ``tube_piston``, ``tube_helix``, ``tube_strobe_helix``, ``tube_vortex``, ``tube_lighthouse``, ``tube_monolith_shadow``
   * - **Flow & Atmospheric**
     - ``tube_tiktok``, ``tube_tide``, ``tube_echo``, ``tube_halo``, ``tube_wave``, ``tube_amp_glow``, ``tube_break_relay``, ``tube_fluorescent``, ``tube_reese_swell``

3. Zero-Latency Audio Engine, 5-Band EQ, Beat Gate & Drop Detector
------------------------------------------------------------------

- **5-Band FFT EQ (``ledfx/effects/audio.py``):** Zero-latency frequency-domain EQ (``60 Hz``, ``250 Hz``, ``1 kHz``, ``4 kHz``, ``12 kHz``, ``-24`` to ``+24 dB``) applied in ``pre_process_audio()`` before melbank & beat detection, alongside ``input_gain``, ``autogain``, ``autogain_target``, and ``autogain_speed``.
- **Custom Beat Band, Bass Gate & BPM:** ``beat_min_freq`` / ``beat_max_freq`` and ``beat_threshold`` drive ``volume_beat_now()`` and ``beat_power()``, with ``beat_bass_gate`` / ``beat_gate_target`` (``Beat + Bass`` vs ``Bass Only``) damping quiet breakdowns, paired with 160 Hz biquad LPF BPM detection (with **Tap** default in ``/control``).
- **Drop & Breakdown Detector:** Envelope tracker freezes autogain during sustained breakdowns (``_breakdown_hold``) and streams live telemetry (``agc_gain``, ``mel_gain``, ``volume``, ``energy_state``, ``drop_now``, ``bass_ratio``, ``bass_gate_active``) over ``GraphUpdateEvent``.

4. USB-to-DMX512 Universe & Fixture Patcher (``/api/dmx``)
----------------------------------------------------------

- **Shared 512-Channel Universe (``ledfx/dmx_universe.py``, ``ledfx/devices/dmx_usb.py``):** Supports ``sim`` (no hardware), ``enttec_pro``, and ``open_dmx`` (FTDI RS-485) over ``pyserial``.
- **Fixture Templates & Instances (``ledfx/api/dmx.py``):** Reusable **Parent Fixture Templates** (``r``/``g``/``b``/``w``/``dimmer``/``strobe``/``smoke``/``const:<N>``, multi-zone ``pixel_count``) cloned into patched **Fixture Instances** with auto-created ``dmx_usb`` devices/virtuals, multi-fixture ``group_virtual`` stitching, and kind-wide ``smoke``/``strobe`` triggers.

5. Physical Layout Profiles, Genre Packs & Palettes (``/api/layouts``, ``/api/genre_packs``, ``/api/palettes``)
-------------------------------------------------------------------------------------------------------------

- **Layout Profiles (``ledfx/api/layouts.py``):** Stored in ``config/config.json`` with ``devices``, ``virtuals``, ``grid_cells``, ``scene_tag``, and ``orientation`` (``vertical`` / ``horizontal``).
- **Template Inheritance:** Child layouts (e.g. ``Pair I``, ``Pair II``) inherit scenes from a parent template (``Pair``) via ``role_map`` and optional ``provision_from_parent`` virtual auto-creation—activating/editing scenes on the template updates every derived pair automatically.
- **Unified Genre / Vibe Packs (``ledfx/api/genre_packs.py``):** Persisted ``GenrePack`` profiles (``House``, ``DnB``, ``Techno``, ``Warehouse`` + user packs) driving 3-point Master Energy curves and Mood Palette grouping/cycling.
- **Semantic 4-Band + BG Palettes (``ledfx/api/palettes.py``):** Persisted ``ColorPalette`` entries (``bg``, ``low``, ``low_mid``, ``high_mid``, ``high``, optional per-band ``alt`` splits, ``group`` & ``variant_label``) with trigger-driven effect color mapping (``beat`` → ``low_mid``) and ``Apply BG`` control.
- **Device Auto-Reconnect Toggle:** ``auto_reconnect_devices`` in ``LedFxConfig`` paired with manual ``POST /api/devices/{id}`` reconnects and thread-safe device/audio locking.

----

Project Tracking & Docs
=======================

.. list-table::
   :widths: 25 75
   :header-rows: 1

   * - Document
     - Description
   * - `ROADMAP.md <ROADMAP.md>`_
     - Single entry point for active plans, upcoming tiers, and prioritized backlog & ideas
   * - `BUGS.md <BUGS.md>`_
     - Open bugs and review findings (open-only; fixed history lives in ``git log``)
   * - `THOUGHTS.md <THOUGHTS.md>`_
     - Human scratchpad for open design questions and brainstorming
   * - `plans/ <plans/>`_
     - Active architectural & feature design plans (``A1``, ``A2``, ``A3``, etc.)
   * - `docs/fork/ <docs/fork/>`_
     - Reference docs (``EFFECT_DESIGN``, ``PERFORMANCE``, ``LATENCY``, ``PALETTE_SLOTS``, ``UPSTREAM_SYNC``, etc.)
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
     tests/test_palettes_api.py \
     tests/test_device_lifecycle_regressions.py \
     tests/test_device_config_locking.py

   # Run lint & formatting checks
   uv run prek run --all-files

   # Run strict Pyrefly type check against baseline
   uv run --isolated --locked --python 3.12 --group dev python tools/pyrefly_check.py --error-stale-baseline
