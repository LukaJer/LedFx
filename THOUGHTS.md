# THOUGHTS.md

Open design questions, brainstorming notes, and rough explorations so [TODO.md](TODO.md) stays focused on actionable tasks.

## Controls & UX
- **Future of Speed & Sensitivity sliders**: Now that Master Energy + Genre/Vibe Packs scale speed, sensitivity, decay, and element counts dynamically, what role should the manual Speed and Sensitivity sliders play? (e.g., trim offsets around the Energy curve, per-deck overrides, or simplified/hidden in Live Mode).
- **Slider readouts & step sizes**: Should sliders round to integers / 1 decimal based on range, enforce minimum step sizes, or display user-friendly scaled percentages instead of raw floats like `0.6773`?

## Palettes & Color
- **Palette Tones / Variations without duplicating palettes**: For some scenes, a particular brightness layout / color combination looks best (e.g. Monolith + Mania palettes). How should we offer quick tonal or role-mapping variations on top of an existing palette without creating extra duplicate palettes?

## Effects & Visual Feel
- **Many effects still feel too "turbo"**: Even with lower speeds, several effects feel overly frantic or jittery on live tracks. Open question: should we retune per-effect defaults/ranges, add a global damping/smoothing layer, or introduce an automatic energy/BPM-aware speed ceiling?

## Long-Term Vision
- **True Live Mode**: Very few predefined elements — MIDI-board oriented (e.g. APC40), build-your-own-effect live by layering base, motion, beat accents, and overlays in real time.
