# Plan A6 — Music-Aware Audio Features & Per-Scene Color Behavior

**Status:** Draft / Brainstorm  
**Scope:** `ledfx/effects/audio_dsp/`, `ledfx/configuration/models.py`, `ledfx/live_state.py`, `ledfx/palettes_engine.py`, `ledfx_control/scene-designer.js`, `ledfx_control/audio-eq.js`, `ledfx-control.html`  
**Depends on:** Plan A3 (non-destructive `LivePerformanceManager` + `apply_hue_shift_to_config()`, already implemented)

---

## 1. Motivation

### Why raw pitch tracking isn't enough on club mixes
Monophonic pitch detectors (`aubio.pitch` / YIN / FComb, already present in `ledfx/effects/audio.py`) assume a single isolated note. On full-mix electronic music (House, Techno, DnB, Psytrance), kick + sub-bass + chords + hi-hats + reverb overlap constantly, causing octave jumps and twitchy color output.

### What *is* musical and reliable
Instead of guessing exact MIDI notes, combining three lightweight spectral signals—reusing our existing FFT/melbank at virtually zero extra CPU—gives a genuinely music-aware sound-to-light response:
1. **Melodic Centroid (`250 Hz – 6 kHz`, log-Hz weighted)** vs. a slow rolling track baseline → tracks filter sweeps, vocal entrances, and bright synth leads without reacting to kick/sub or getting stuck on dark vs. bright tracks.
2. **Tonality / Prominence (`0.0 – 1.0`, from Spectral Flatness / Peakiness)** → distinguishes tonal foreground elements (vocals, leads, acid lines, chords) from broadband noise (hi-hat wash, white-noise risers). Weighting centroid movement by tonality prevents hi-hats and noise risers from hijacking hue.
3. **Percussive Drum Transients (`aubio.drums` — `kick`, `snare`, `hat` + flux)** → already partially wired in `ledfx/effects/audio.py` (`drums()`), ready to expose as crisp effect triggers in Phase 2.

### Why per-scene opt-in beats a purely global switch
Not every scene wants shifting colors: ambient looks (`Xmas I–V`), stark industrial scenes (`Monolith`), and strict 2-color hits/strobes look worse if their hues drift, while expressive/melodic scenes (`Halo`, `Tide`, `Interference`, `Cosmic Eye`, breakdowns) benefit strongly. Making **Color Behavior** a per-scene setting (with a global live mute/override in **Live Settings**) also works naturally across multi-layout rigs (e.g., Tubes tracking melody while DMX Rig stays locked).

---

## 2. Phase 1 — DSP + Per-Scene Color Behavior + Audio/Energy Hue Shift

### 2.1 DSP Module (`ledfx/effects/audio_dsp/melodic.py`)
Computed per audio hop over the existing FFT/melbank bins in **250 Hz – 6 kHz**:
- **`melodic_centroid()` (`0.0 – 1.0`)**: Log-frequency-weighted center of mass of the melodic band.
- **`melodic_centroid_delta()` (`-1.0 … +1.0`)**: Offset from a slow ~10–15 s EMA track baseline so dark and bright tracks both center around `0`.
- **`tonality()` (`0.0 – 1.0`)**: `1 - spectral_flatness` (geometric mean / arithmetic mean) or peak-to-median prominence over the melodic bins.
- **`noisiness()` (`0.0 – 1.0`)**: `high_centroid × (1 - tonality)` — cleanly identifies hi-hat washes and white-noise build risers without polluting melodic hue.
- **Asymmetric musical smoothing**: ~200–300 ms attack (responsive to vocals/leads), ~1.5–3 s gentle decay back toward `0°` when tonality drops, plus a small deadzone to prevent jitter.

### 2.2 EQ & Spectrum Live Meter (`ledfx_control/audio-eq.js`, `ledfx-control.html`)
- Expose `melodic_centroid`, `melodic_baseline`, and `tonality` in the throttled `GRAPH_UPDATE` payload.
- Render a compact live diagnostic bar in **EQ & Spectrum** showing:
  - **Melodic Centroid** dot vs. rolling baseline tick
  - **Tonality** meter (`Tonal ↔ Noisy`)

### 2.3 Per-Scene Color Behavior Model (`ledfx/configuration/models.py`, `config/scenes.json`)
Optional metadata on `Scene` (all fields default to backwards-compatible behavior):
- **`palette_mode`**:
  - `"inherit"` *(default)* — obeys the layout/global `Keep Palette` toggle.
  - `"own"` ("Use Scene Colors") — loads the scene's saved colors even when `Keep Palette` is ON (manual palette clicks afterward still override live).
- **`bg_mode`**:
  - `"inherit"` *(default)* — obeys global `Apply BG`.
  - `"ignore_bg"` ("Lock Scene BG") — active palette recolors foreground/accents while preserving the scene's saved `bg` / `base_color`.
- **`preferred_palettes`** *(optional, TBD)*: list of palette names to highlight/pin when the scene is active.
- **`audio_hue`**:
  - `mode`: `"off"` *(default)* | `"melodic"` | `"energy"` | `"both"`
  - `range_deg`: `0 – 60` (default `25°`)
  - `target`: `"melodic_bands"` *(Mid/High shift; BG + Bass anchored)* | `"non_bg"` *(Protect BG)* | `"all"`
  - Directionality: **Melodic** is bipolar (`-range ↔ +range` around track baseline); **Energy** is unidirectional (`0° → +range`, Chill stays faithful to palette, Peak/Drop pushes warmer/edgier).

### 2.4 Backend Runtime Integration (`ledfx/live_state.py`, `ledfx/palettes_engine.py`)
- Extend `apply_hue_shift_to_config()` in `ledfx/palettes_engine.py` with `target` / `protect_bg` filtering (building directly on its existing `palette_slots` lock awareness).
- In `LivePerformanceManager`:
  - Respect scene `palette_mode` and `bg_mode` in `activate_scene_atomic()` and `compose_effect_config()`.
  - Drive per-zone audio hue offset in the existing background tick at **~10–15 Hz**, calling `apply_runtime_effect_config()` only when the rounded offset changes by `≥ 1–2°` and only for zones whose active scene enables `audio_hue`.
  - Add a global **Audio Hue** master enable / mute toggle in `LiveSettingsConfig` (**Live Settings**) so the DJ can kill audio hue across all scenes in one click mid-gig.

### 2.5 Scene Designer UI (`ledfx_control/scene-designer.js`)
- Add a compact **"Color Behavior"** section in Scene Designer alongside tags/notes:
  - `Palette on Load` (`Follow Live` | `Use Scene Colors`)
  - `Scene BG` (`Follow Live` | `Lock Scene BG`)
  - `Audio Hue` (`Off` | `Melodic` | `Energy` | `Both`), `Range (±deg)`, and `Target` (`Melodic Bands` | `Non-BG` | `All`)

---

## 3. Phase 2 — Effect-Level Prominent-Element Triggers (Follow-Up)

Once Phase 1 is validated on real tracks:
1. **Expose `Snare`, `Hi-Hat`, and `Tonal` triggers** in `TubeEffectBase.eval_tube_trigger()` (using `aubio.drums` already wired in `ledfx/effects/audio.py` + `tonality()`).
2. **Optional Centroid Height Mapping** on sparkle/flash tube effects: map `melodic_centroid` vertically across the 9 tube rings (low riff → bottom rings, soaring vocal/lead → upper rings), gated by `tonality`.
3. **Noisy Riser Shimmer**: optionally route `noisiness` (`high centroid × low tonality`) to top-tube tension/shimmer before drops.

---

## 4. Open Design Decisions (Confirm Before Coding)

1. **Preferred palettes per scene:** Keep `preferred_palettes` on `Scene`, or omit it since Genre/Vibe Pack Mood Palettes already cover most of this?
2. **Shift target UI:** Expose the 3-way selector (`Melodic Bands` | `Non-BG` | `All`) in Scene Designer, or start with one smart default (`Non-BG` or `Melodic Bands`)?
3. **Snare / Hi-Hat triggers:** Keep strictly in Phase 2, or bundle `Snare` / `Hi-Hat` into Phase 1 alongside the DSP work?
