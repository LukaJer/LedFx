# Tube Effect Design & Real-World Visuals

Notes and design principles addressing why effects often look crisper and richer in the `/control` UI preview than on the physical **4×9 frosted polycarbonate RGBW WLED tubes** (`wledbb00`–`wledbb09`), plus how to balance high-contrast visuals with practical ambient room lighting. See also [COLOR_SCIENCE_AND_CLARITY.md](COLOR_SCIENCE_AND_CLARITY.md) for ambient-light optics, Plan A1 calibration starting values, and the config/palette contrast audit.

---

## 1. Why the UI Preview Lies Compared to Reality

1. **Zero optical bleed in the UI vs. heavy diffuser scatter in reality**
   - `ledfx_control/previews.js` draws each segment as a sharp, isolated rectangle with dark borders on `#0c0d14`.
   - On a real frosted tube, a `255` LED scatters light **±1–2 rings lengthwise** and wraps around into **adjacent sides** of the 4-sided core. Any dim cell (`0–40`) sitting next to a bright cell gets optically washed out.
2. **sRGB monitor perception vs. linear LED perception**
   - Laptop screens apply sRGB gamma (~2.2), so `25%` brightness looks dark and moody on screen.
   - Human brightness perception is logarithmic. Unless strong gamma correction is active on the realtime LED output, an LED at `25%` already looks **~55–60% as bright** as `100%`. "Dim background + bright foreground" looks high-contrast on screen, but nearly flat in a dark room.
3. **Color desaturation & additive white-out**
   - Inside a white diffuser in a dark room, any secondary RGB channel above ~20% pulls a color toward pastel/white.
   - Placing complementary colors in neighbouring rings (e.g. bright red next to cyan) or stacking effects additively (`a + b`) mixes into muddy pink, grey, or clipped white.
4. **Flat 4-column grid vs. a 3D cylinder**
   - The UI unrolls all 4 sides side-by-side like a miniature 4×9 screen.
   - In the room, viewers only see 1–2 faces directly while the adjacent faces bleed light around the cylinder edge.

---

## 2. Core Principles for Diffused 4×9 Tubes

1. **Negative space creates punch ("Black is a color")**
   - For high-energy / club / peak looks, keep **60–80% of a tube dark** so bright elements have **at least 2 dark buffer rings** between them.
   - On a 9-ring tube, **1–2 active elements per tube** is usually the visual ceiling before diffuser scatter blurs everything into a uniform glow stick.
2. **Put complexity *between* tubes instead of *inside* one tube**
   - Air between tubes has zero washover. Instead of cramming 4 frequency bands into 9 rings of every tube, move detail into **inter-tube choreography**: chases, alternating odd/even tubes, call-and-response, Front vs. Back depth, or firing only 2–4 tubes per hit while the rest hold dark/low.
3. **One hue per tube (or dark buffers between hues)**
   - Put color contrast **across tubes**, **Front vs. Back**, or **beat-to-beat** rather than placing contrasting hues in adjacent rings of the same tube.
   - Deep, pure hues survive diffuser scatter far better than mid-brightness pastels.
4. **Duck / overwrite instead of additive blending**
   - When a wave, flash, or spark hits, **duck the background behind it** (`bg * (1 - alpha) + fg`) instead of adding RGB on top. Additive blending is the main driver of blown-out white cores and lost saturation.
5. **Use the 4 sides for 3D direction, not 2D pixel art**
   - Side effects read cleanest when **1 face is lit** (rotating beacon / eclipse / directional rim) or **opposite pairs (`0+2` vs `1+3`)** alternate, rather than 4 different colors on 4 faces at once.
6. **Steeper decay envelopes**
   - Linear decays linger too long in the muddy `20–50%` brightness zone. Exponential/curved decays (`v ** 2`) drop through midtones quickly and restore contrast cleanly.

---

## 3. Keeping Ambient Room Brightness Without Muddy Washover

Pure dark/high-contrast club looks aren't always practical — in many setups (warm-ups, house parties, living spaces, venues without separate room wash), the tubes also need to provide **general ambient light** so the room isn't pitch black.

How to keep comfortable room brightness *and* crisp, intentional visuals:

1. **Separate ambient light and motion spatially (Role Split)**
   - Let **one group of fixtures carry steady ambient fill** (e.g. `back` tubes, alternating tubes, or DMX wash PARs) while the **accent group** (`front` tubes) runs crisp, dark-backed motion and hits — or flip the roles for depth.
2. **Invert contrast: Bright single-hue body + dark carving (`tube_monolith_shadow` style)**
   - A solid, bright single-hue tube gives generous room illumination with **zero inter-color washover** (every LED shares the same hue).
   - Express beats by **carving dark gaps** (2–3 rings wide) or dipping whole tubes on kicks (`100% → 25%` or `0%`). Dark slices read super clearly even in a well-lit room.
3. **Stick to monochromatic or analogous palettes when base brightness is high**
   - If the ambient floor is `40–70%`, avoid complementary foreground/background pairs (e.g. orange on blue → grey/white mud in the diffuser).
   - Use **monochromatic intensity contrast** or **neighbouring hues** (deep crimson → bright amber, deep indigo → electric cyan, warm amber → gold) so diffuser bleed reads as a smooth, lush gradient.
4. **Use macro whole-tube motion over bright floors**
   - Against a bright ambient floor, tiny 1-ring sparks or dense bands get swallowed. Express music with **slow whole-tube swells, synchronized ducking/pumping, gentle color-temperature drifts, or cross-tube waves** instead.
5. **Tie ambient floor to Master Energy & Set Phase**
   - Use **higher ambient fill** at Chill / Groove (`Chill Lift`, warm-up scenes like `tube_tide`, `tube_twinkle`, `tube_halo`, `tube_monolith_shadow`) and progressively deepen negative space at Peak (`Peak Darken`, sparse punches, dark-backed strobes).

---

## 4. Candidate Engine, Hardware & UI Improvements

### High-Impact Tools to Build
- **"Tube Optics" preview toggle in `/control` (`ledfx_control/previews.js`)**
  - Add a `Grid | Optics` toggle alongside `Sim | Real` on the live tube preview:
    - Simulates **longitudinal diffuser bleed** (ring blur) + **4-side wrap bleed**.
    - Simulates **LED perceptual brightness** (inverse gamma) so a `25%` background looks realistically bright/washed-out on screen.
  - Makes designing and auditing scenes on a laptop without physical tubes far more accurate.
- **Verify WLED realtime gamma + optional LedFx output contrast/gamma curve**
  - Check on `wledbb00`–`wledbb09` whether WLED's **Gamma Correction** is applied to **realtime DDP** input (not just local WLED effects) — see also [TUBE_SMOOTHNESS.md](TUBE_SMOOTHNESS.md).
  - Consider a tunable LedFx-side **output contrast/gamma curve + low-end black-crush floor** (e.g. `< 3% → 0`) so dim backgrounds stay truly dark and colors stay saturated across all effects.
- **Native RGBW white-channel extraction** *(also tracked in `TODO.md` / `IDEAS.md`)*
  - Route intentional whites/pastels and ambient warm fills to the dedicated `W` LED channel while keeping saturated colors pure RGB.
- **Background ducking & Tube Sparsity controls**
  - Standardize alpha-ducking (`overwrite` / `carve`) instead of additive stacking when flashes, sparks, or foreground layers fire.
  - Explore an optional **Tube Sparsity / Active Tube Mask** so multi-tube effects can easily leave a subset of tubes dark or holding steady ambient fill while accents hop across the rig.

### Effect Audit Starting Point
- **Highest risk of diffuser wash**: Dense multi-band effects squeezed onto 9 rings (`scan_multi` with 4 active bands, high-base `tube_beat_flash`, multi-strand `tube_vortex`/`tube_helix` with bright bases, dense 1D effects like `wavelength`/`energy`/`power` mapped to 9 rings).
- **Naturally diffuser-friendly**: Negative-space & macro effects (`tube_monolith_shadow`, sparse `tube_beat_pulse`, `tube_fluorescent`, single-hue `tube_tide`, `tube_twinkle`, plus planned macro effects in [IDEAS.md](IDEAS.md) like `tube_chase`/`tube_relay`, `tube_eclipse`, `tube_bunker_scan`, `tube_furnace`).
