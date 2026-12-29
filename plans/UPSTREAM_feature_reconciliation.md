# Upstream vs. Fork Feature Reconciliation Plan

**Status:** Active design plan (created 2026-12-29, audited against `LedFx/LedFx` `main` up to `34192f0f` / `v3.0.0rc1`)
**Related Docs:** [`docs/fork/UPSTREAM_SYNC.md`](../docs/fork/UPSTREAM_SYNC.md), [`docs/fork/ARCHITECTURE.md`](../docs/fork/ARCHITECTURE.md), [`plans/A6_music_aware_hue_and_scene_color.md`](A6_music_aware_hue_and_scene_color.md)

---

## 1. Purpose

Selective porting from upstream `LedFx/LedFx` (Waves 1–7 + 3.0 RC fixes) introduced several upstream audio, beat, normalization, and effect features alongside our fork's custom DJ / WLED RGBW tube stack. At the same time, upstream `3.0.0` adds more features (WLED telemetry polling, virtual on/off fades, `gradient_roll_bass`, single-light Blender, `drawing.py`) that overlap with systems we already built.

This plan audits every real and potential collision, decides which system is authoritative in each domain, fixes active subtle bugs between overlapping features, and defines how to merge the best pieces of both sets cleanly.

---

## 2. Ownership & Decision Matrix

| # | Domain | Fork Feature (Ours) | Upstream Feature (Ported / 3.0) | Collision Level | Decision |
| --- | --- | --- | --- | --- | --- |
| **1** | **Kick / Beat Triggering & Bass Ranges** | Zero-delay IIR bandpass kick (`iir_kick.py`), `beat_min_freq`–`beat_max_freq`, `beat_threshold`, `beat_lockout_pct`, `active_bpm`, `volume_beat_now()` | `aubio.drums` (`kick_now`, `kick_filtered_now`, `snare_now`, `hat_now`), `tempo_range`, `tempo_method` (`beatnn`), `beat_oscillator_source` (`phase`), `beat_advance_ms`, `onset_low_latency` | **Medium** *(duplicate concepts; upstream settings orphaned from `/control` & `GenrePack`)* | **Merge best-of-both:** Keep our IIR `volume_beat_now()` as primary zero-delay kick engine; wire upstream `tempo_range`/`beatnn`/`beat_advance_ms` into `/control` + `GenrePack`, and expose `snare`/`hat` as secondary triggers |
| **2** | **Breakdown & Drop Detection** | `BreakdownGateMixin` (`breakdown_gate.py`): `bass_share`, `bass_punch`, `breakdown_glow`, `drop_now()`, sputter/spark inhibit, `/control` HUD + Auto-Break/Drop | `SongSection` (`aubio.sections`) in `audio.py` + `Drop Pulse` (`drop_pulse.py`) | **Low–Med** *(two independent definitions of breakdown/drop)* | **Keep Ours as system-wide authority.** Keep `SongSection` strictly lazy & scoped inside `Drop Pulse` (zero overhead unless active) |
| **3** | **Melbank Splits, `log_bass`, EQ & Normalization** | 4-band `max_frequencies` `(250, 1000, 3500, 15000)`, `log_bass` + `-32 dB` pre-emphasis, `band_power_mode`, 5-band FFT EQ (`eq.py`), **RMS Autogain** (with breakdown hold) | **PCEN** normalization (`melbank.py`), 3-band `max_frequencies` fixes (`#3408`, `#3492`) | **High** *(real bug: PCEN corrupts Breakdown Gate `bass_share` & double-compresses with Autogain!)* | **Keep Ours** for splits/EQ/`log_bass`/Booth Autogain; **fix Breakdown Gate under PCEN**; keep PCEN opt-in for `Room Mic` profile only with mutual Autogain guard |
| **4** | **WLED Wi-Fi Sleep & Health Monitoring** | WLED Firmware Flash editor (`tubes-virtuals.js`, `wled.py`): read/write `wifi.sleep`, `no-gc`, `maxbri`, `rgbwm`, `gamma`, `ABL`, bulk apply | Always-on 10 s `/json/info` polling (`#3747`) + lag/Wi-Fi-sleep warning (`#3751`) | **Medium** *(extra Wi-Fi chatter on 10 tubes during gigs)* | **Keep Ours; skip `#3747`/`#3751`.** If building Header Health Strip later, poll on-demand / paused in Live Mode and link warnings to our `WLED FW` drawer |
| **5** | **Virtual On/Off Fades & Transitions** | `LivePerformanceManager` (`ledfx/live/`), `Overlay` stack (`layers.py`), smooth selective release, blackout/dimmer/stutter holds | Automatic virtual on/off fade (`#3540`) | **Medium** *(could fight instant layout switches & live blackout/hits)* | **Keep Ours; skip `#3540`** (only ever port if opt-in & off by default) |
| **6** | **Gradient Speed / Bass Roll & Compositing** | Global Energy/Speed scaling (`energy_scaling.py`), `LivePerformanceManager` palette drift, tube-native effects | `gradient_roll_bass`, single-light `Blender` rewrite (`#3588`), `effect_builder` nodes, `drawing.py` renderer | **High** *(architectural divergence)* | **Keep Ours; skip upstream equivalents** (keep small-light gradient fix `80281d0e`, already ported) |

---

## 3. Detailed Collision Analysis & Merge Architecture

### Collision 1 — Kick / Beat Detection, Bass Ranges & Tempo Tracking

#### Current State
- **Ours (`ledfx/effects/audio_dsp/iir_kick.py`, `band_power.py`, `bpm_beat.py`):**
  - `beat_min_freq` / `beat_max_freq` (default `20–100 Hz`, draggable on the `/control` spectrum canvas) feed both a zero-window-delay 2nd-order Butterworth IIR bandpass cascade (`_iir_kick_hpf` + `_iir_kick_lpf`) and melbank slice confirmation.
  - `volume_beat_now()` combines zero-delay IIR kick hits + FFT fallback with BPM-coupled refractory lockout (`beat_lockout_pct`, `active_bpm`) and Breakdown Gate suppression/snap-reopen.
  - Consumed by **all** `tube_*` effects (`tube_beat_flash`, `tube_kick_strobe`, `tube_monolith_shadow`, `tube_interference`, `tube_break_relay`, etc.) and `overlays/layers.py`.
- **Upstream (ported in Waves 2–3 into `models.py` + `audio.py`):**
  - `tempo_range` (`auto` 120 / `slow` 90 / `house` 128 / `fast` 170 / `custom`), `tempo_bpm`, `tempo_method` (`default` | `beatnn`), `beat_oscillator_source` (`beats` | `phase`), `beat_advance_ms` (`0–200 ms`), `onset_low_latency` (`auto` | `on` | `off`).
  - `aubio.drums` (`kick_now`, `kick_filtered_now` with ~33 ms ML classifier delay, `snare_now`, `hat_now`) — consumed only by `real_strobe` and `drop_pulse`.

#### What Collides / What's Missing
1. **Orphaned backend settings:** None of `tempo_range`, `tempo_bpm`, `tempo_method`, `beat_oscillator_source`, `beat_advance_ms`, or `onset_low_latency` exist in `ledfx_control/audio-eq.js` or `config/genre_packs.json`. They sit at defaults unless edited in JSON or stock UI.
2. **Kick latency trade-off:** `kick_filtered_now()` adds ~33 ms delay (2 hops) for bassline rejection; our IIR kick + Groove Gate triggers 30–40 ms earlier with tunable Hz bounds. Replacing `volume_beat_now()` with `aubio.drums` would regress kick latency on live tubes.
3. **Tempo double/half-time:** Our `detected_bpm()` (`bpm_beat.py:102-105`) folds `>195` and `<62`, which already cooperates with `tempo_range="fast"` (170 BPM DnB) — wiring `tempo_range` to `GenrePack` fixes DnB half-time tracking immediately (upstream measured `0.70 → 0.856` F-measure).
4. **Unused snare/hi-hat detectors:** `snare_now()` and `hat_now()` are already lazy and zero-cost when unread, and give cleaner percussive hits than raw `high_mids`/`highs` band thresholds for secondary flash layers.

#### Target Merged Design
- **Primary Kick / Beat Engine (`volume_beat_now`):** Keep our IIR kick + `beat_min_freq`/`beat_max_freq` + `beat_threshold` + `beat_lockout_pct` + Breakdown Gate untouched as the authoritative zero-latency kick trigger.
- **BPM / Phase / Latency Compensation:** Expose upstream's `tempo_range`, `tempo_method` (`default` / `beatnn`), `beat_oscillator_source` (`beats` / `phase`), `beat_advance_ms`, and `onset_low_latency` in `/control` → **Audio & EQ** (compact "Tempo & Onset" row), and add optional `audio_tuning` keys (`tempo_range`, `onset_method`, `beat_min_freq`, `beat_max_freq`) to `GenrePack` (`dnb` → `tempo_range: "fast"`, `house`/`techno` → `tempo_range: "house"`).
- **Percussion Triggers (`aubio.drums`):** Keep `kick_filtered_now` / `snare` / `hi-hat` in `real_strobe`, and optionally add `snare` and `hi-hat` as trigger choices alongside `beat` / `bass` / `high_mids` / `highs` in `tube_beat_flash` (and `tube_base` helpers), keeping `volume_beat_now()` as the default `beat` trigger.

---

### Collision 2 — Breakdown & Drop Detection

#### Current State
- **Ours (`ledfx/effects/audio_dsp/breakdown_gate.py`):**
  - Tracks `_bass_share` (AGC-invariant low-end ratio), `_bass_punch` (IIR rhythmic modulation index distinguishing kicks from flat Reese/sub drones), `_energy_short` / `_energy_long`, `_energy_state` (`normal` / `breakdown` / `drop`), `_breakdown_hold` (freezes Autogain during breakdowns), `drop_now()` (bypasses 30 Hz WS throttle), and `gate_sputter_scale()` / `gate_spark_scale()`.
  - Drives `/control` Breakdown Gate HUD pill, `Auto-Breakdown` & `Auto-Drop` scene triggers (`ledfx/live/triggers.py`), and tube effect damping.
- **Upstream (`SongSection` in `ledfx/effects/audio.py` + `ledfx/effects/drop_pulse.py`):**
  - Uses `aubio.sections` to classify `SECTION_OTHER` / `SECTION_BUILDUP` / `SECTION_DROP` / `SECTION_BREAKDOWN` + `riser` (0..1).
  - Strictly lazy (`self._sections` is only allocated when `song_section()` is called by `Drop Pulse`).

#### What Collides
- Two separate vocabularies for "breakdown" and "drop". Having both drive global automation would create conflicting transitions (e.g., `SongSection` calling a breakdown while `BreakdownGateMixin` is still open).

#### Target Merged Design
- **Single System Authority:** `BreakdownGateMixin` remains the **only** source for `energy_state`, `drop_now`, `bass_gate_active`, Autogain hold, HUD badge, and `LivePerformanceManager` Auto-Break/Drop triggers.
- **Scope `SongSection` to `Drop Pulse`:** Leave `SongSection` lazy inside `audio.py` solely for `Drop Pulse` (zero CPU/memory cost when not selected). Do **not** wire `SongSection` into `LivePerformanceManager` unless field-tested against our Groove Gate on real DnB/techno sets first.
- *(Optional tidy-up)* Verify `audio.py:2411` (`self.bpm_beat_now()`) only runs when needed and doesn't interfere with `is_loud()` / resting beat behavior (already safe because `bpm_beat_now()` uses `is_loud()` and is `@cache`-d per frame).

---

### Collision 3 — Melbank Splits, `log_bass`, 5-Band EQ & Normalization *(Active Bug to Fix!)*

#### Current State
- **Ours (`ledfx/effects/melbank.py`, `audio_dsp/band_power.py`, `audio_dsp/eq.py`, `audio.py`):**
  - 4-band `max_frequencies = (250, 1000, 3500, 15000)` with `band_power_mode` (`mean`/`rms`/`punch`).
  - `log_bass` melbank curve paired with `matt_mel` `-32 dB` pre-emphasis shelf.
  - Zero-latency 5-band FFT EQ (`eq_low`..`eq_high`) applied directly to `_frequency_domain.norm`.
  - Pre-FFT **RMS Autogain** (`autogain`, `autogain_target`, `autogain_speed`) with `_breakdown_hold` so breakdowns never pump up background noise.
- **Upstream (`ledfx/effects/melbank.py`):**
  - Per-Channel Energy Normalization (`normalization="pcen"`, `pcen_time_constant=0.4`) computing `np.maximum(pcen_out, gain_path_out)` per frequency bin.
  - Upcoming 3.0 fixes `#3408` & `#3492` around 3-band `max_frequencies` rebuilds.

#### Real Collision / Bug Discovered in Code
1. **PCEN breaks `BreakdownGateMixin`:**
   - In `melbank.py:600-611`, when `normalization == "pcen"`, each bin in `filter_banks` gets `max(pcen_bin, gain_bin)`. PCEN normalizes every bin independently to its own recent level, lifting quiet bands during breakdowns.
   - In `breakdown_gate.py:30-98`, `_update_energy_envelope()` reads `mels[beat_mb_idx]` and `mels[-1]` assuming uniform `mel_gain` scaling (`bass = mel_mean * mel_gain`, `raw_share = b_mean / (b_mean + r_mean)`). Under PCEN:
     - `raw_share` flattens toward a constant ratio even when bass drops out, defeating the Breakdown Gate!
     - `bass = mel_mean * mel_gain` over-reports bass energy whenever PCEN's per-bin output exceeds `_gain_path_buffer`.
2. **Autogain + PCEN double-compression:**
   - Enabling both `audio.autogain = True` (broadband RMS AGC before FFT) and `melbanks.normalization = "pcen"` (per-bin AGC inside melbank) double-compresses dynamics and crushes drop punch.
3. **3-band vs. 4-band `max_frequencies` sync hazard:**
   - Upstream assumes 3 elements `(250, 1000, 15000)`; our fork defaults to 4 `(250, 1000, 3500, 15000)` and `band_power.py` supports both.

#### Target Merged Design
1. **Fix Breakdown Gate under PCEN (`melbank.py` + `breakdown_gate.py`):**
   - Store the un-PCEN gain-path output on each `Melbank` processor (`self.gain_only_bands`, already computed in `self._gain_path_buffer`!) — zero extra compute!
   - Have `BreakdownGateMixin._update_energy_envelope()` read `gain_only_bands` (when `normalization == "pcen"`) instead of the PCEN-blended `mels[...]` array. That way `bass_share`, `bass_ratio`, and `drop_now()` remain 100% accurate even if the user turns PCEN on!
2. **Unify Autogain vs. PCEN as Audio Source Profiles (connects to Roadmap item):**
   - **Booth / Line-In (default):** `autogain` available (with breakdown hold), `melbanks.normalization = "gain"`.
   - **Room Mic:** `melbanks.normalization = "pcen"`, `autogain = False` (auto-disables Autogain or shows a clear mutual-exclusion note in `/control` → **Audio & EQ** so both are never accidentally stacked).
3. **Preserve 4-Band + `log_bass` + 5-Band EQ permanently:**
   - Keep `min_length=3`, 4-band default `(250, 1000, 3500, 15000)`, `log_bass` pre-emphasis pairing, and 5-band EQ.
   - Align `audio-eq.js` initial `fft_size` default (`2048` → `4096`) to match `models.py`.

---

### Collision 4 — WLED Wi-Fi Sleep & Health Telemetry

#### Current State
- **Ours (`ledfx_control/tubes-virtuals.js`, `ledfx/devices/wled.py`):**
  - On-demand `Read WLED Info`, `Write to WLED`, `Reboot`, and bulk apply across all tubes for `wifi.sleep`, `no-gc`, `maxbri`, `rgbwm`, `gamma`, `ABL`, and `RT timeout`.
- **Upstream 3.0 (`#3747`, `#3751`):**
  - Background 10 s HTTP polling of every WLED's `/json/info` to detect Wi-Fi sleep and FPS lag.

#### Target Merged Design
- **Keep Ours, skip always-on 10 s polling (`#3747`/`#3751`).** Ten tubes polled every 10 s = 1 HTTP JSON transaction/second on the gig Wi-Fi AP for a setting we already disable in flash.
- **Best-of-both for future Header Health Strip (Roadmap):** Reuse our existing `WLED` info fetch on-demand (or on a slow 30 s cadence *only* when the Tubes tab is open and Live Mode is off) to display RSSI / live FPS / `Wi-Fi Sleep ON` warning badge with a 1-click button that opens that tube's `WLED FW` drawer.

---

### Collision 5 — Virtual On/Off Fades & Live Overlays

#### Current State
- **Ours:** `LivePerformanceManager` + `Overlay` stack (`ledfx/effects/overlays/layers.py`) owns live dimmer, blackout, strobe/hit holds, and smooth selective release fades.
- **Upstream 3.0 (`#3540`):** Automatic fade-in/out on every virtual active toggle.

#### Target Merged Design
- **Keep Ours, skip `#3540`.** Switching layouts (`LayoutManager`), snapping a blackout, or firing a strobe hit must stay deterministic and instantaneous; virtual-toggle auto-fading would introduce unwanted lag or interact unpredictably with layout swaps.

---

### Collision 6 — Gradient Bass Roll, Blender & Single-Thread Renderer

#### Current State
- **Ours:** Global Energy / Speed / Decay / Brightness scaling (`energy_scaling.py`), `LivePerformanceManager` palette drift, `Virtual.thread_function()` audio-hop phase-lock wakeup, and 17+ custom `tube_*` effects.
- **Upstream 3.0:** `gradient_roll_bass`, single-light `Blender` rewrite (`#3588`), `effect_builder` node recipes, and `drawing.py` single/dual-thread renderer.

#### Target Merged Design
- **Keep Ours; permanently skip** `gradient_roll_bass`, `Blender` rewrite, `effect_builder`, and `drawing.py`.
- Keep today's small-light gradient fix (`80281d0e`, `FEWEST_LEDS_FOR_SPEED = 50`) which cleanly benefits 9-ring / 36-px tubes without any conflict.

---

## 4. Phased Execution Plan

### Phase 1 — Fix Active PCEN × Breakdown Gate Bug & Guardrails *(Done)*
1. **`ledfx/effects/melbank.py`**: Expose `gain_only_bands` (copied/kept from `_gain_path_buffer` when PCEN is active, else pointing to `filter_banks`) on `Melbank`.
2. **`ledfx/effects/audio_dsp/breakdown_gate.py`**: Read `gain_only_bands` when available so `_bass_share`, `_bass_energy_raw`, and `_energy_state` stay accurate even when `normalization="pcen"`.
3. **`ledfx/configuration/models.py` / `ledfx_control/audio-eq.js`**:
   - Align `audio-eq.js` fallback `fft_size` default (`4096`).
   - Log a warning (and show a UI hint / toggle guard in `/control`) if both `autogain` and `normalization="pcen"` are enabled simultaneously.
4. **Tests**: Add unit tests in `tests/` verifying `BreakdownGateMixin` still detects breakdowns and drops cleanly under `normalization="pcen"`.

### Phase 2 — Surface & Wire Merged Upstream Audio Controls *(Medium effort, ~2–3 hrs)*
1. **`ledfx_control/audio-eq.js` + `ledfx-control.html`**:
   - Add a compact **"Tempo & Input Profile"** card in the **Audio & EQ** tab exposing:
     - **Input Profile** quick-toggle: `Booth / Line-In` (`gain` + optional `autogain`) vs. `Room Mic` (`pcen`, `autogain=false`).
     - **Tempo Range** (`Auto` / `Slow 90` / `House 128` / `Fast 170 (DnB)` / `Custom`), **Tempo Method** (`default` / `beatnn`), **Beat Advance** (`0–200 ms` latency compensation slider), **Oscillator Source** (`Beats` / `Phase`), and **Onset Low-Latency** (`Auto` / `On` / `Off`).
2. **`config/genre_packs.json` + `ledfx/live/`**:
   - Add optional `audio_tuning` block to `GenrePack` (`dnb` → `tempo_range: "fast"`, `house` → `tempo_range: "house"`, `techno` → `tempo_range: "house"`), applied non-destructively on pack switch (respecting manual lock if desired).
3. **Tests**: Verify `GenrePack` audio-tuning application + `/control` JS syntax and unit tests.

### Phase 3 — Optional Snare & Hi-Hat Drum Triggers on Tube Effects *(Done)*
1. **`ledfx/effects/tube_base.py` & `ledfx/effects/tube_beat_flash.py`**:
   - Keep `beat` wired to our zero-delay IIR `volume_beat_now()`.
   - Add `snare` (`data.snare_now()`) and `hi_hat` (`data.hat_now()`) as optional trigger choices for secondary flash/spark layers (`flash_2_trigger`, etc.) so `aubio.drums` complements rather than competes with our kick detector.
   - Respect our Breakdown Gate (`gate_flash_scale()`) on snare/hat triggers too.

### Phase 4 — Post-`v3.0.0` Final Selective Porting *(After upstream tags `v3.0.0` / `v3.0.1`)*
Once `LedFx/LedFx` `v3.0.0` settles (avoiding RC churn), selectively port ONLY the conflict-free safety & performance wins:
- **Port:**
  - `#3492` (rebuild melbanks when `max_frequencies` changes — preserve 4-band + `log_bass`!)
  - `#3566` (keep strip going when another virtual on it stops — preserve DMX zeroing & layout disable!)
  - `#3590` (show new effect when previous effect fails)
  - `#3629` (no black frame when switching effects)
  - `#3718` (keep drawing while live settings change clears gradient)
  - `#3717` (free memory of replaced effects & removed virtuals immediately)
  - `#3661` / `#3662` (prevent pixel buffer aliasing / half-rendered frames between shared-device virtuals)
  - `#3508` (crash/full-disk safe config write — adapt into `ConfigStore` atomic writer)
  - `#3776` (startup race fix)
  - `#3634`, `#3312`, `#3477` (settled `aubio`/`samplerate`/`audio-hotplug` & security dep bumps)
  - `#3635`–`#3646`, `#3716` (settled NumPy effect perf optimizations for blur/mirror/hue/classic effects)
- **Skip permanently:** `#3540` (auto fade on/off), `#3747`/`#3751` (10 s WLED HTTP polling), `#3588` (single-light Blender), `gradient_roll_bass`, `drawing.py`, Vite 3.0 UI, schema v5/v6 migrations, API v2 breaking renames.

---

## 5. Verification Checklist

- [x] `bash tools/check_fork.sh` passes (Python unit tests, ClassVar audit, AST `Any`/`G004` check, JS syntax & `node --test`).
- [x] Unit test: `BreakdownGateMixin` enters `breakdown` and triggers `drop_now()` identically under `normalization="gain"` and `normalization="pcen"`.
- [ ] Unit test: `GenrePack` switch updates `tempo_range` cleanly without dropping audio stream or resetting active BPM lock.
- [ ] Hardware check (live audio + WLED tubes): test `beat_advance_ms` (`20–40 ms`) and `tempo_range="fast"` on 174 BPM DnB and `tempo_range="house"` on 128–135 BPM House/Techno; verify zero kick latency regression on `tube_beat_flash`.
