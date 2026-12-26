# Plan A2 — Speed vs. Decay Semantics Audit & De-"Turbo" Standardization

> **Status:** Waves 1–3 implemented & verified (`tests/js/energy_scaling.test.mjs`, `tests/test_a2_waves_2_3.py`); optional Wave 4 ready for review
> **Scope:** Clear `speed` vs. `decay` vs. `gap` semantics contract, fixing inverted scaling & double-scaling bugs in `energy-scaling.js`, cleaning dead/misleading fields across 25 `tube_*.py` + 25 classic effects, fixing "too turbo" defaults/curves, and activating `GenrePack.effect_feel` — **without breaking any of the 205 saved scenes in `config/scenes.json`**.
> **Related docs:** [THOUGHTS.md](../THOUGHTS.md), [ROADMAP.md](../ROADMAP.md), [EFFECT_DESIGN.md](../EFFECT_DESIGN.md)

---

## 1. Executive Summary — Why Effects Feel "Too Turbo" & Inconsistent

Our codebase audit across `ledfx_control/energy-scaling.js`, `ledfx_control/scenes-virtuals.js`, `ledfx/effects/tube_*.py` (26 files), the top 25 classic effects, `config/scenes.json` (205 scenes), and `config/genre_packs.json` uncovered **six root causes** behind why effects feel frantic, unpredictable, or ignore Master Energy:

1. **Inverted-polarity decay scaling bugs (5 active classic effects scale BACKWARDS!)**
   - `buildDecayPatch()` in `ledfx_control/energy-scaling.js:104-113` applies `inv = true` to *every* decay key, assuming higher = longer tail.
   - On **`strobe`** (`strobe_decay`), **`real_strobe`** (`strobe_decay_rate`), **`power`** (`bass_decay_rate`, `sparks_decay_rate`), and **`scan_multi`** (`decay`), **higher = faster fade** — so pushing Master Energy toward Peak actually makes them **slower/muddier**, and pulling toward Chill makes them **snappier**!
   - Worse, `strobe.py` (`strobe_decay`, 1–10, higher = faster) and `tube_kick_strobe.py` (`strobe_decay`, 0.1–0.95, higher = longer) share the **exact same key name with opposite polarity**!
   - `SE_DEFAULT_HINTS` in `scenes-virtuals.js:2452` also shows `Snappy ↔ Long Tail` **backwards** on 8 classic effects (`strobe`, `real_strobe`, `power`, `scroll_plus`, `pitchSpectrum`, `digitalrain2d`, `equalizer2d`).
2. **Multiplicative double-scaling ("7.8× Peak blowup")**
   - `scaleFromBase()` scales up to `2.8×` at Peak. When two multiplied parameters are both scaled simultaneously, velocity explodes up to **`2.8² = 7.84×`**:
     - `tube_tiktok`: `speed` (Speed) × `idle_speed` (Speed)
     - `scan` & `scan_multi`: `speed` (Speed) × `multiplier` (Sens)
     - `plasmawled`: `speed` (Speed) × `speed_multiplication` (Sens)
     - `gradient`: `speed` (Speed) × `gradient_roll`
3. **Cross-contamination between Speed, Decay & Sensitivity**
   - `buildSpeedPatch()` scales **`cooldown_speed`** (`tube_amp_glow`) and **`release_speed`** (`tube_reese_swell`), which are **decays**, not movement speeds, while `buildDecayPatch()` ignores both.
   - `buildSpeedPatch()`'s empty-patch fallback (`L91-98`) mutates `strobe_decay`, `decay`, `strobe_decay_rate`, `kick_decay`, `snare_decay` when Speed is ON and Decay is OFF (and gets immediately overwritten when both are ON).
   - `buildSensPatch()` puts `high_sensitivity` in the **inverted** list (`L246`, for `rain.py`), scaling `tube_monolith_shadow.high_sensitivity` (higher = more sensitive) **backwards**!
4. **Overly hot `TubeEffectBase` defaults & audio-boost multipliers**
   - `TubeEffectBase.Config` gives `speed` a linear `0.05..10.0` range (default `1.5`), and effects multiply it by `2.2×–4.2×` audio boost (`tube_helix`, `tube_strobe_helix`, `tube_beat_pulse`, `tube_wave`, `tube_vortex`, `tube_lighthouse` hit **30–50 cycles/sec** at max, and **3–6 cycles/sec** at default `1.5`!).
   - Compare against saved scenes in `config/scenes.json`: median saved values are `0.24–0.55` (`tube_helix` `0.45`, `tube_wave` `0.24`, `tube_fluorescent.wave_speed` `0.5` vs default `1.6`, `lava_lamp` `0.35` vs default `7.0`, `rain` `0.164` vs default `1.0`). Almost all usable control is jammed into the bottom **5–15%** of the slider!
5. **5× decay timebase spread & per-hop audio decay**
   - Across `tube_*.py`, `decay ** (dt * K)` uses **6 different timebases**: `K = 12` (`tube_monolith_shadow` slices), `24` (8 effects), `28` (`tube_ring_beat`, `tube_solid_beat`), `30` (`tube_piston`, `tube_kick_strobe`, monolith sparks), `34` (`tube_tiktok`), `36` (`tube_kick_strobe` strobe), and `60` (`tube_interference`, `tube_base._flash`). The exact same `0.78` slider produces a `0.046 s` half-life on `tube_interference` vs. `0.232 s` on `tube_monolith_shadow`!
   - `TubeEffectBase.audio_data_updated()` (`tube_base.py:214-223`) applies `self._low * decay` once per audio hop (60 Hz) without `dt` scaling, and `tube_beat_pulse` ignores `decay` for its burst fade (`_burst_amp` hardcoded `2.6`).
6. **Dead sliders & 29 unscaled keys**
   - **Dead UI sliders**: `speed` is unused on `tube_piston`, `tube_ring_beat`, `tube_solid_beat`, `tube_split_vu` (all exposed in `EFFECT_FIELD_LAYOUTS`!) and hidden-yet-still-patched on `tube_kick_strobe` and `pixels`; `reactivity` is unused on `tube_ring_beat`, `tube_solid_beat`, `tube_gate`; `base_decay` has dead label entries in `tube_echo` & `tube_monolith_shadow`.
   - **Unscaled keys**: 12 speed/gap keys (`hum_speed`, `breathe_speed`, `ring_drift`, `twinkle_speed`, `min_gap`, `element_2_min_gap`, `flash_2_min_gap`, `ripple_min_gap`, `pulse_min_gap`, `min_kick_gap`, `min_snare_gap`, `hat_min_gap`, `kick_cooldown`, `min_speed`) and 17 decay keys (`element_2_decay`, `accent_decay`, `shimmer_decay`, `bloom_decay`, `pulse_decay`, `grain_decay`, `hat_decay`, `bass_decay`, `sparkle_decay`, `trail_decay`, `beat_decay`, `bass_strobe_decay_rate`, `decay_per_sec`, `fade_rate`, `impulse_decay`, `peak_decay`, `spin_decay`, plus `cooldown_speed`/`release_speed`/`sag_recovery`).

---

## 2. Canonical Semantics Contract (Going Forward)

Establish four unambiguous parameter roles across all effects, UI hints, and Master Energy scaling:

| Role | Meaning | Canonical Polarity | Master Energy Behavior (`Chill → Peak`) | UI Endpoint Hints |
| --- | --- | --- | --- | --- |
| **`speed`** *(motion)* | Spatial movement velocity, rotation rate, wave/drift frequency, or autonomous spawn cadence | **Direct**: higher = faster motion | Scales **up** with Energy `speed` curve (`inv = false`) | `Slow ↔ Fast` |
| **`decay`** *(persistence)* | Visual tail, afterglow, pulse/flash fade duration, or audio envelope release | **Persistence**: higher = longer tail (`0.1–0.98`, normalized around `K = 24` where feasible) | Scales **down** (snappier) as Energy `decay` rises (`inv = true` for persistence; `inv = false` for legacy decay-rate keys) | `Snappy ↔ Long Tail` *(or `Lingering ↔ Snappy` for legacy rate keys)* |
| **`gap`** *(cooldown)* | Minimum seconds between retriggered discrete hits (`*_min_gap`, `kick_cooldown`) | **Period (s)**: higher = longer lockout (fewer hits/sec) | Scales **down** (more frequent hits allowed) as Energy `speed` rises (`inv = true`), capped safely so hits don't merge into mush | `Rapid ↔ Sparse` *(in seconds)* |
| **`sens`** *(reactivity)* | Audio responsiveness, trigger threshold, or amplitude gain | Direct (`reactivity`, `sensitivity`) or Inverse (`threshold`, `rain.*_sensitivity`) — **declared explicitly per effect/key** | Scales **up** with Energy `sens` curve | `Subtle ↔ Reactive` |

### Hard Rules for New & Refactored Effects
1. **`speed` never controls fade-out time** — if an effect has no spatial motion (e.g. `tube_beat_flash`, `tube_piston`, `tube_ring_beat`, `tube_solid_beat`, `tube_split_vu`, `tube_break_relay`), it must **not** expose a fake `speed` slider.
2. **Never multiply two Energy-scaled parameters for the same physical motion** — if `speed` drives motion, secondary audio boost/idle ratio (`idle_speed`, `beat_speed_boost`, `multiplier`) must either not be co-scaled or be scaled with reduced authority.
3. **Every discrete flash/spark/pulse layer exposes `*_decay` (persistence) using `dt`-scaled exponential decay** (`val *= decay ** (dt * 24.0)`), never hardcoded frame-rate or audio-hop constants.
4. **Effect-specific naming collisions (`strobe_decay`, `high_sensitivity`, `decay`) are resolved via per-effect descriptor metadata**, not flat global key arrays.

---

## 3. Declarative Parameter Metadata Table (Replaces Inline Arrays in `energy-scaling.js`)

Replace the flat inline arrays in `ledfx_control/energy-scaling.js` with a structured, unit-testable `EFFECT_SCALING_RULES` registry (later reusable by backend Plan A3 too!):

```js
// Default key rules + per-effect overrides
const KEY_ROLE_DEFAULTS = {
  // Motion speed (direct)
  speed:            { role: 'speed', inv: false },
  wave_speed:       { role: 'speed', inv: false },
  element_2_speed:  { role: 'speed', inv: false },
  twist_speed:      { role: 'speed', inv: false },
  drift_speed:      { role: 'speed', inv: false },
  hum_speed:        { role: 'speed', inv: false },
  breathe_speed:    { role: 'speed', inv: false },
  ring_drift:       { role: 'speed', inv: false },
  twinkle_speed:    { role: 'speed', inv: false },
  flicker_rate:     { role: 'speed', inv: false, maxMult: 1.8 },
  sparkle_rate:     { role: 'speed', inv: false, maxMult: 2.0 },
  scroll_per_sec:   { role: 'speed', inv: false },
  add_speed:        { role: 'speed', inv: false },
  spawn_rate:       { role: 'speed', inv: false },
  modulation_speed: { role: 'speed', inv: false },

  // Period / cooldown gaps (inverse seconds: higher Energy -> shorter gap)
  step_period:       { role: 'gap', inv: true },
  scroll_time:       { role: 'gap', inv: true },
  pulse_period:      { role: 'gap', inv: true },
  min_beat_gap:      { role: 'gap', inv: true, minClamp: 0.06 },
  flash_2_min_gap:   { role: 'gap', inv: true, minClamp: 0.05 },
  min_gap:           { role: 'gap', inv: true, minClamp: 0.06 },
  element_2_min_gap: { role: 'gap', inv: true, minClamp: 0.08 },
  ripple_min_gap:    { role: 'gap', inv: true, minClamp: 0.12 },
  pulse_min_gap:     { role: 'gap', inv: true, minClamp: 0.10 },
  min_kick_gap:      { role: 'gap', inv: true, minClamp: 0.08 },
  min_snare_gap:     { role: 'gap', inv: true, minClamp: 0.08 },
  hat_min_gap:       { role: 'gap', inv: true, minClamp: 0.05 },
  kick_cooldown:     { role: 'gap', inv: true, minClamp: 0.08 },

  // Persistence decays (higher = longer tail -> inv: true so Peak = snappier)
  decay:          { role: 'decay', inv: true },
  base_decay:     { role: 'decay', inv: true },
  flash_2_decay:  { role: 'decay', inv: true },
  element_2_decay:{ role: 'decay', inv: true },
  accent_decay:   { role: 'decay', inv: true },
  shimmer_decay:  { role: 'decay', inv: true },
  bloom_decay:    { role: 'decay', inv: true },
  pulse_decay:    { role: 'decay', inv: true },
  grain_decay:    { role: 'decay', inv: true },
  shadow_decay:   { role: 'decay', inv: true },
  spark_decay:    { role: 'decay', inv: true },
  spark_2_decay:  { role: 'decay', inv: true },
  sparkle_decay:  { role: 'decay', inv: true },
  kick_decay:     { role: 'decay', inv: true },
  snare_decay:    { role: 'decay', inv: true },
  hat_decay:      { role: 'decay', inv: true },
  bass_decay:     { role: 'decay', inv: true },
  trail_decay:    { role: 'decay', inv: true },

  // Rate-based decays (higher = FASTER fade -> inv: false so Peak = snappier!)
  cooldown_speed:        { role: 'decay', inv: false },
  release_speed:         { role: 'decay', inv: false },
  sag_recovery:          { role: 'decay', inv: false },
  strobe_decay_rate:     { role: 'decay', inv: false },
  bass_strobe_decay_rate:{ role: 'decay', inv: false },
  bass_decay_rate:       { role: 'decay', inv: false },
  sparks_decay_rate:     { role: 'decay', inv: false },
  decay_per_sec:         { role: 'decay', inv: false },
  fade_rate:             { role: 'decay', inv: false },
  impulse_decay:         { role: 'decay', inv: false },
  peak_decay:            { role: 'decay', inv: false },
  spin_decay:            { role: 'decay', inv: false },
};

// Explicit per-effect overrides eliminating all collisions & double-scaling
const EFFECT_SCALING_OVERRIDES = {
  strobe:               { strobe_decay: { role: 'decay', inv: false }, beat_decay: { role: 'decay', inv: false } },
  tube_kick_strobe:     { speed: null, strobe_decay: { role: 'decay', inv: true } },
  scan_multi:           { decay: null, trail_decay: { role: 'decay', inv: true }, multiplier: { role: 'sens', inv: false, maxMult: 1.4 } },
  scan:                 { multiplier: { role: 'sens', inv: false, maxMult: 1.4 } },
  plasmawled:           { speed_multiplication: null },
  tube_tiktok:          { idle_speed: null }, // speed already multiplies idle_speed!
  tube_monolith_shadow: { high_sensitivity: { role: 'sens', inv: false }, bass_sensitivity: { role: 'sens', inv: false }, spark_2_sensitivity: { role: 'sens', inv: false } },
  tube_piston:          { speed: null, sparkle_sensitivity: { role: 'sens', inv: false } },
  tube_ring_beat:       { speed: null, reactivity: null },
  tube_solid_beat:      { speed: null, reactivity: null },
  tube_split_vu:        { speed: null },
  tube_gate:            { reactivity: null },
  pixels:               { speed: null },
  gradient:             { speed: { role: 'speed', inv: false, skipIfZero: ['gradient_roll'] } },
};
```

Key improvements from this single change:
- **Zero polarity bugs** across all 50 effects.
- **Zero hidden/dead key patching** (`speed: null` on static effects & `tube_kick_strobe`/`pixels`).
- **Zero `buildSpeedPatch` fallback stealing `decay` keys**.
- **Controlled `maxMult`** (`1.4–2.0×` on sensitive/multiplicative keys) immediately tames Peak "turbo" blowups without touching saved scenes.

---

## 4. Phased Implementation Plan (100% Scene-Safe)

### Wave 1 — Scaling Metadata, Polarity Fixes & UI Hint Corrections *(Low risk, zero scene migration)*
- **Files**: `ledfx_control/energy-scaling.js`, `ledfx_control/scenes-virtuals.js`, new `tests/js/energy_scaling.test.mjs` (`node --test`).
- Implement `KEY_ROLE_DEFAULTS` + `EFFECT_SCALING_OVERRIDES` in `energy-scaling.js`.
- Remove the `buildSpeedPatch()` decay-fallback `if` chain (`L91-98`).
- Route `gap` keys cleanly under Speed scaling (with `minClamp` guardrails so Peak never collapses `min_beat_gap` to 30 ms strobe mush).
- Fix inverted UI endpoint hints in `scenes-virtuals.js` (`resolveEffectSliderHints()`): consult per-effect polarity so `strobe.strobe_decay`, `strobe.beat_decay`, `real_strobe.*_decay_rate`, `power.*_decay_rate`, `scroll_plus.decay_per_sec`, `pitchSpectrum.fade_rate`, `digitalrain2d.impulse_decay`, `equalizer2d.*_decay` show **`Lingering ↔ Snappy`** instead of backwards `Snappy ↔ Long Tail`.
- Remove dead `base_decay` label entries in `EFFECT_FIELD_LAYOUTS.tube_echo` and `EFFECT_FIELD_LAYOUTS.tube_monolith_shadow`.

### Wave 2 — Dead Field Cleanup, `dt`-Scaled Base Envelopes & Hybrid Effect Fixes *(Medium risk)*
- **Dead inherited fields on `TubeEffectBase` subclasses**:
  - Add `HIDDEN_KEYS` (and exclude from `EFFECT_FIELD_LAYOUTS`) for unused `speed` on `tube_piston`, `tube_ring_beat`, `tube_solid_beat`, `tube_split_vu`, and unused `reactivity` on `tube_ring_beat`, `tube_solid_beat`, `tube_gate`. *(Keep the config field on `TubeEffectBase.Config` for backwards compatibility with any saved JSON, just hide it from Scene Designer and ignore it in `energy-scaling.js`.)*
- **Fix `TubeEffectBase.audio_data_updated()` hop-rate dependency (`ledfx/effects/tube_base.py:214-223`)**:
  - Replace per-hop `self._low * decay` with `dt`-scaled `self._low * (decay ** (dt * 60.0))` (using `time.monotonic()` delta between audio hops, clamped `dt <= 0.1s`). At nominal 60 Hz audio hops, `dt * 60.0 == 1.0` so visual behavior on current 60 Hz rigs is **unchanged**, while 1024/2048 FFT switches or jittery audio callbacks stay consistent!
- **Wire `tube_beat_pulse.py` burst decay to `decay`**:
  - Replace hardcoded `_burst_amp` decay (`2.6`) with `decay`-driven fade so the `Decay` slider visibly controls burst tail length (matching its label).
- **Decouple `tube_fluorescent.py` `element_2_speed` vs `element_2_decay`**:
  - In discrete hit mode, let `element_2_speed` govern travel speed/velocity and `element_2_decay` govern afterglow/fade curve cleanly instead of both altering hit duration ambiguously.
- **Check `rain.py` `dt`-scaling**:
  - Currently advances drops per `audio_data_updated()` hop; keep `speed` meaning identical at 60 Hz while scaling by actual `dt` so switching `1024 / 2048` FFT doesn't change rain drop speed by 2×.

### Wave 3 — Taming "Too Turbo" Ergonomics & Activating `GenrePack.effect_feel` *(Low–Medium risk, non-breaking)*
1. **Non-Linear (Quadratic/Curve) Speed Slider Mapping in Scene Designer (`scenes-virtuals.js`)**:
   - Instead of changing backend `min`/`max` ranges (which could clamp existing scenes), add an optional `curve: 'quad'` on wide-range speed sliders (`speed` with `max >= 4.0`, e.g. `0.05..10.0`, `lava_lamp` `0.1..15.0`, `tube_kick_strobe.drift_speed` `0..40`):
     - Slider `50%` maps to ~`2.5` (or `~1.5`) instead of `5.0`, giving the sweet-spot `0.1–2.0` zone **~60% of the slider's physical travel** while still allowing full range up to `max`!
2. **Sane Defaults for Newly Created Effects**:
   - Lower overly aggressive defaults on new effect instances (never touches existing saved scenes because saved scenes store explicit values):
     - `TubeEffectBase.Config.speed`: `1.5 → 0.8` (or override per-effect: `tube_helix` `0.55`, `tube_strobe_helix` `0.55`, `tube_wave` `0.35`, `tube_vortex` `0.55`, `tube_beat_pulse` `0.85`).
     - `tube_fluorescent`: `wave_speed: 1.6 → 0.7`, `flicker_rate: 18.0 → 9.0`, `element_2_speed: 2.0 → 1.0`, `min_gap: 0.09 → 0.22`.
     - `tube_reese_swell`: `twist_speed: 0.85 → 0.55`, `release_speed: 2.4 → 1.6`.
3. **Slightly Calmer Energy Speed Curve Ceiling**:
   - Audit `scaleFromBase()`'s upper multiplier (`2.8×` at `val=1.0`): for motion speeds (`role === 'speed'`), consider capping at `2.2×` (vs `2.8×`) or letting Genre Packs control it via `EnergyRange`, so `100% Peak` feels intense and urgent without turning 9-ring tubes into a solid blurred glow stick (see [EFFECT_DESIGN.md](../EFFECT_DESIGN.md)).
4. **Wire `GenrePack.effect_feel` (Phase 2 TODO item)**:
   - `GenrePack.effect_feel` is already persisted in `models.py` & `config/genre_packs.json` but unused at runtime.
   - Apply `pack.effect_feel[effectType]` as a **feel override layer** in `applyHypeBatch()` (and later backend `LivePerformanceManager` in Plan A3) for `tube_beat_flash` (`decay_curve`, `attack_hold`, `base_decay`, `base_pulse`, `min_beat_gap`) — e.g.:
     - `House`: softer `decay_curve: 0.9`, longer `base_decay: 0.84`, `min_beat_gap: 0.22`
     - `Techno`: steeper `decay_curve: 1.8`, crisp `attack_hold: 0.02`, `min_beat_gap: 0.14`
     - `DnB`: tight `decay_curve: 1.5`, fast `min_beat_gap: 0.08`
     - `Warehouse`: stark `decay_curve: 2.0`, deep `base_decay: 0.72`
5. **One-time Stale-Key Cleanup Audit on `config/scenes.json` (Dry-Run First)**:
   - Remove confirmed stale keys left from past renames: unused `speed` in 8 `tube_beat_flash` scenes, unused `decay` in 3 `tube_tide` scenes, and unused `strobe_decay_rate` in 3 `strobe` scenes.

### Wave 4 — Optional Unified Decay Timebase (`K = 24.0`) + Exact Scene Migrator *(Optional / Review First)*
- Currently `0.78` decay means a `0.046 s` half-life on `tube_interference` (`K=60`) vs. `0.232 s` on `tube_monolith_shadow` (`K=12`).
- If we standardize all tube effects on a single canonical decay base `K = 24.0` (half-life formula $t_{1/2} = \frac{\ln 2}{-24 \ln d}$, so `0.50 → 0.042 s`, `0.75 → 0.10 s`, `0.85 → 0.18 s`, `0.92 → 0.35 s`, `0.96 → 0.71 s`):
  - Provide a tiny Python helper `tube_base.decay_factor(decay: float, dt: float) -> float` (`return decay ** (dt * 24.0)`).
  - Run an **exact mathematical migration** on `config/scenes.json` for effects whose `K` changed:
    $$d_{\text{new}} = \operatorname{clamp}\!\left(d_{\text{old}}^{K_{\text{old}} / 24.0},\; d_{\min},\; d_{\max}\right)$$
  - Result: **zero visual change** to any existing saved scene, while every `Decay` slider across the entire tube library finally has the **same tactile feel**!

---

## 5. Verification Plan

1. **Pure-JS Unit Tests (`node --test`)**:
   - Test `buildSpeedPatch`, `buildDecayPatch`, `buildSensPatch` for every effect in `EFFECT_SCALING_OVERRIDES`:
     - Verify `strobe`, `real_strobe`, `power`, `scan_multi`, `tube_amp_glow`, `tube_reese_swell` all move **snappier at Peak** (`dec=1.0`) and **longer at Chill** (`dec=0.0`).
     - Verify `tube_kick_strobe.strobe_decay` vs `strobe.strobe_decay` move in opposite numeric directions (both becoming snappier at Peak!).
     - Verify `tube_monolith_shadow.high_sensitivity` increases at Peak while `rain.high_sensitivity` decreases (more sensitive) at Peak.
     - Verify `tube_tiktok`, `scan`, `scan_multi`, `plasmawled` do not exceed combined `2.8×` velocity multiplier.
     - Verify dead keys (`tube_piston.speed`, `tube_kick_strobe.speed`, `pixels.speed`) are never emitted in patches.
2. **Backend Python Tests**:
   - Test `TubeEffectBase.audio_data_updated()` decay invariance at 30 Hz, 60 Hz, and 120 Hz hop intervals.
   - If Wave 4 is approved, test `d_old ** (K_old * dt) == d_new ** (24.0 * dt)` across all migrated scenes in `config/scenes.json` (dry-run diff printed before write).
3. **Visual Sanity Check in `/control` (Optics Preview)**:
   - Sweep Master Energy `0% → 50% → 100%` on `tube_beat_flash`, `tube_monolith_shadow`, `tube_fluorescent`, `tube_helix`, `scan_multi`, `strobe`, `real_strobe`, `power`, `tube_reese_swell` and confirm every single one moves smoothly from calm/long-tail → tight/punchy without frantic strobing.

---

## 6. Open Decisions to Confirm Before Coding

1. **Wave 4 (Unified `K = 24.0` decay timebase + automatic `config/scenes.json` conversion)**: Do you want Wave 4 included, or start with Waves 1–3 first? *(Recommended: Ship Waves 1–3 first; add Wave 4 right after if you want every Decay slider to share identical half-lives.)*
2. **Non-linear speed sliders (`curve: 'quad'`) in Scene Designer**: Comfortable with quadratic mapping on wide `0.05..10.0` sliders (still showing raw value on hover and `0%–100%` visually), or prefer tightening the actual `max` bounds? *(Recommended: Quadratic UI curve — zero risk of clamping existing scenes.)*
3. **Peak speed multiplier cap (`2.8×` → `2.2×`)**: Want to lower the global `scaleFromBase()` speed ceiling to `2.2×` as well, or rely on Genre Pack `EnergyRange` curves + fixing the double-scaling bugs first? *(Recommended: Fix double-scaling first + cap `maxMult` on multiplicative/flicker keys, then evaluate on real music.)*
