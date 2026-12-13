# Unified Slider Readouts Plan

Clean, human-friendly slider readouts and drag steps across `/control` (especially **Scene Designer** and **EQ & Spectrum**), eliminating raw unformatted floats like `0.6773` and opaque arbitrary ranges (e.g. `Ballast Hum Depth: 0.12` out of `0.4`).

> **Core principle:** Underlying LedFx effect/audio configs keep their exact real numeric values — only the UI display formatting and slider drag step are normalized.

---

## 1. Display & Step Classification Rules

Every numeric slider is classified in this priority order:

### A. Integers / Counts
- **Matches:** Schema `type === 'integer'` (e.g. `flash_count`, `wave_count`, `beat_skip`, `element_size`, `tube_count`, `pixels`, etc.).
- **Display:** Plain integer (`0`, `1`, `2`, `4`).
- **Step:** `1`.

### B. Physical Units
- **Matches:** Known unit keys or schema descriptions with physical units:
  - **Seconds (`s`):** `min_beat_gap`, `attack_hold`, `delay`, `duration`, `fade_time`, `hold_time`, `beat_gate_delay`, etc.
    - Display: `0.2s` / `1.5s` (1 decimal for span ≥ 1s; 2 decimals only if span < 0.5s, trimming trailing zeros like `0.15s` / `0.2s`).
    - Step: `0.05` (if span ≤ 1s) or `0.1` / `0.5` (larger spans).
  - **Frequency (`Hz`), Decibels (`dB`), Degrees (`°`), BPM:** Keep existing unit formatting (`250 Hz`, `+3 dB`, `0°`, `128 BPM`).

### C. Multipliers
- **Matches:** Keys containing `multiplier`, `gain`, or explicit `x`-scale ratios (`input_gain`, `speed_multiplier`, `frequency_range` if ratio, etc.).
- **Display:** Clean `1.2x` (1 decimal, e.g. `1.0x`, `2.5x`).
- **Step:** `0.05` or `0.1` depending on span.

### D. Abstract / Dimensionless Floats (Default)
- **Matches:** All remaining float sliders (`speed`, `decay`, `sensitivity`, `brightness`, `glow`, `hum_depth`, `intensity`, `blur`, `spread`, `opacity`, `threshold`, etc.).
- **Unsigned ranges (`min >= 0`):**
  - Mapped linearly from `[min, max]` → **`0%–100%`** integer readout (`Math.round(((val - min) / (max - min)) * 100) + '%'`).
  - Drag step: exact `1%` of span (`(max - min) / 100`, or UI slider runs `0..100` step `1` and converts back to `min + (pct / 100) * (max - min)`).
- **Signed ranges (`min < 0 < max`, e.g. `gradient_roll`, bidirectional speed):**
  - Mapped to **`-100%..+100%`** so **`0%`** is always dead-center / stopped.
  - Drag step: `1%` (or `2%`).
- **Raw value tooltip:** Hovering the readout `<span>` shows `title="Raw: 0.12 (0–0.4)"` for optional debugging.

### E. Low / High Endpoint Hints (Direction Labels)
- **Problem:** Even with `0%–100%`, some effect parameters aren't obvious in direction (e.g. what does high vs. low `Dying Ballast`, `Decay`, `Beat Skip`, `Tube Spread`, or `Attack Hold` actually do?).
- **Solution:** Add optional subtle left/right endpoint labels beneath sliders via `EFFECT_FIELD_LAYOUTS` (e.g. `hints: ['Steady', 'Heavy Flicker']` or `hints: ['Snappy', 'Long Tail']`) plus sensible generic defaults for common keys (`decay`: `Snappy` / `Long`, `speed`: `Slow` / `Fast`, `sensitivity`: `Calm` / `Reactive`, `blur`: `Sharp` / `Soft`).
- Rendered as tiny muted micro-labels aligned to the left & right edges of the slider track (`9px`–`10px`, low contrast so cards stay clean and uncluttered), with full explanation still in the hover tooltip.

---

## 2. Target Areas in `/control`

1. **Scene Designer (`ledfx_control/scenes-virtuals.js`)**
   - Add shared helper `formatEffectSliderValue(key, def, rawVal)` + `getEffectSliderStep(key, def)`.
   - Use it both when rendering `buildEffectFieldHtml()` (`data-se-val`) and on live `input` events so dragged values never display `0.30000000000000004` or `0.6773`.
   - Store `min`/`max` + mode (`pct`, `signed-pct`, `unit-s`, `mult`, `int`) cleanly via `data-*` attributes or lookup helper.
2. **EQ & Spectrum (`ledfx_control/audio-eq.js`, `ledfx-control.html`)**
   - Convert dimensionless `0–1` decimal readouts to `%`:
     - `Gate TRH` (`0.35` → `35%`, also update spectrum/hint strings)
     - `Beat Thresh` (`0.50` → `50%`)
     - `Min Volume` (`0.20` → `20%`)
     - `Autogain Target` (`0.50` → `50%`) & `Autogain Speed` (`0.50` → `50%`)
     - `Pitch Tolerance` (`0.80` → `80%`) & `Peak Isolation` (`0.40` → `40%`)
   - Keep `Input Gain` (`1.0x`), `Gate Delay` (`5.0s`), `Gate Level` (`%`), `BPM Lockout` (`%`), `5-Band EQ` (`dB`), and crossovers (`Hz`).
3. **Master Energy & Performance (`ledfx_control/performance.js`)**
   - Keep patched float values cleanly rounded (e.g. `toFixed(3)` instead of `toFixed(4)`) so `config.json` stays tidy without losing precision on narrow ranges like `0..0.4`.

---

## 3. Implementation Status & Verification
- [x] Implemented `getEffectSliderMeta()`, `rawToSeSliderVal()`, `seSliderValToRaw()`, `formatEffectSliderValue()`, `resolveEffectSliderHints()`, and `updateSeFieldSliderValue()` in `ledfx_control/scenes-virtuals.js`.
- [x] Added low/high endpoint hints to every Scene Designer slider (helpful directional hints + playful labels for obvious controls like Brightness & Count) and all 4 Palette Lab sliders (`Hue Shift`, `Saturation`, `Brightness`, `Gradient Roll`).
- [x] Aligned EQ & Spectrum dimensionless `0–1` readouts (`Gate TRH`, `Beat Thresh`, `Min Vol`, `AGC Target/Speed`, `Pitch Tol`, `Peak Isol`) to `%` in `ledfx_control/audio-eq.js` and `ledfx-control.html`.
- [x] Tightened Master Energy / performance float patching to `toFixed(3)` and synced live palette patches to Scene Designer range sliders in `ledfx_control/performance.js`.
