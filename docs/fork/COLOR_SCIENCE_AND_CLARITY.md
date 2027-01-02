# Color Science, Hardware Calibration & Visual Clarity for 4×9 Milky RGBW Tubes

Deep-dive notes on why effects and palettes can look muddy or low-contrast on physical **4×9 frosted polycarbonate RGBW WLED tubes** (`wledbb00`–`wledbb09`) — especially in **rooms with ambient light** — and concrete hardware, color-science, and effect-design remedies.

Related docs: [EFFECT_DESIGN.md](EFFECT_DESIGN.md) · [Plan A1: RGBW & Output Gamma](../../plans/A1_rgbw_and_output_gamma.md) · [TUBE_SMOOTHNESS.md](TUBE_SMOOTHNESS.md)

---

## 1. Current Config Audit Snapshot

A baseline audit of the tracked rig configs highlighted three immediate root causes of washed-out / undefined visuals:

1. **Output calibration (Plan A1) is still at default bypass on all 10 tubes (`config/devices.json`):**
   - `output_gamma = 1.0`, `black_crush = 0.0`, `white_mode = "None"`, `temporal_dither = False`.
   - Every tube is receiving linear 3-byte RGB (`0x0B`), letting WLED's own auto-white logic run and sending linear brightness curves directly to LEDs.
2. **High resting backgrounds across scenes (`config/scenes.json`):**
   - **168 of 227** scene virtuals with a background/base level have `bg/base >= 0.25`.
   - Under linear LED output (`gamma = 1.0`), a `20–25%` background already looks **50–60% as bright** as a `100%` foreground hit, leaving almost no perceived contrast jump.
3. **Bright backgrounds paired with complementary foregrounds (`config/palettes.json`):**
   - **35 of 64** color palettes have a non-dark background (`relative luminance > 0.05`; 9 are `> 0.15`).
   - **22 palette-band pairs** place a complementary hue (`> 110°` hue separation) over a bright background (e.g., `DnB`/`BnD`: orange `#ff6600` BG + cyan `#00ffff`; `Fire & Ice II`: red `#ff001e` BG + blue `#0044ff`; `Gniesbert`: amber BG + purple).
   - Inside a white frosted diffuser, complementary hues optically average straight to **dirty white/grey** at every boundary ring.

---

## 2. Color Science: Ambient Light + Milky Plexi Optics

Running frosted polycarbonate tubes in a room with ambient light is optically very different from running them in a pitch-black club:

1. **Ambient light raises the physical "black floor" to light grey/white:**
   - When an LED is OFF (`0`), the milky tube reflects room light and reads as white/grey plastic rather than black.
   - A dim resting color (`base_brightness = 0.15–0.30` at `gamma = 1.0`) mixes optically with that white surface reflection, producing a **milky pastel wash** where foreground elements fail to pop.
2. **In ambient light, *chroma (color purity)* beats raw luminance:**
   - Against a white/grey diffuser, desaturated pastels and RGB-mixed whites disappear into the tube body.
   - Pure 1-channel or 2-channel saturated hues (deep `#ff0020`, `#0028ff`, `#00ff55`, `#ff5500`, `#c800ff`) cut through ambient room light dramatically better because their hue/chroma separates them from neutral white room reflections.
3. **WLED Auto-White (`white_mode = "None"`) desaturates colors:**
   - With 3-byte RGB DDP (`0x0B`), WLED's built-in auto-white calculation pulls energy into the `W` LED on imperfect/mixed RGB colors, washing out saturation inside the diffuser.
4. **Linear gamma crushes headroom:**
   - Human vision is roughly logarithmic. At `gamma = 1.0`, `20%` LED power is already ~50% perceived brightness. Applying `output_gamma = 2.2` maps `20%` down to `~3%` actual light output while keeping `100%` peaks at full punch — instantly restoring the perceived contrast you see on an sRGB laptop monitor.

---

## 3. Hardware Calibration Checklist (Try First — Already Built in Plan A1)

In `/control` → **Tubes → Physical Tubes**, use the **WLED FW** drawer on one tube first to verify `no-gc`, then apply across all tubes with **Bulk Calibration**:

| Setting | Starting Value | Purpose |
| --- | --- | --- |
| **WLED FW `no-gc`** | `ON` (disable WLED realtime gamma) | Avoids double-gamma crush and lets LedFx apply gamma + dithering in float64 before 8-bit quantization |
| **`Output Gamma`** | **`2.2`** (tune `2.0–2.4` for dark rooms, `1.8–2.1` for bright rooms) | Restores crisp perceptual separation between dim backgrounds and full-power hits |
| **`Black Crush`** | **`3%–5%`** (`0.03–0.05`) | Strips faint secondary RGB channel bleed (`R=255, G=8, B=5 → R=255, G=0, B=0`) and keeps dark gaps dead-off |
| **`Temporal Dither`** | **`ON`** | Eliminates `0, 1, 2` low-end stepping on smooth fades at `gamma >= 2.0` (strictly preserves true `0.0` black) |
| **`White Mode`** | Test **`Zero`** first, then **`Accurate`** | `Zero` forces `W = 0` for maximum neon saturation in ambient light; `Accurate` uses `W` *only* for true whites/strobes while keeping saturated hues 100% pure RGB |
| **`White Tint`** | Match SK6812 chip (`warm_3000k` / `neutral` / `cool_6000k`) | Keeps white strobes/blinders crisp neutral instead of amber |

---

## 4. Designing Simple, Clear, High-Pop Effects & Scenes

Because each tube is only **9 rings tall** and every bright LED scatters light **±1–2 rings** lengthwise and into adjacent faces:

1. **Minimum Element Size = 2–3 Rings (or Whole Tube / Whole Side):**
   - 1-ring sparkles or 4 simultaneous bands crammed into 9 rings diffuse into a flickering soup.
   - Big, unmistakable silhouettes — a 3-ring block, a half-tube split, a full-tube pulse, or a clean 1-side rim — stay sharp from across the room even in daylight.
2. **Carve a Dark Moat Around Foreground Elements ("Halo / BG Ducking"):**
   - Standard `overwrite` blending only replaces the exact pixels an element occupies. If ring `4` is bright cyan and rings `3` & `5` are lit orange BG, diffuser scatter still turns the edges muddy.
   - Dimming/carving the BG **1–2 rings around** (or across the whole tube during) a foreground hit creates a clean dark collar that makes elements **snap off the tube**.
3. **Rule of 2 Colors Per Tube (Max):**
   - Cleanest looks use **1 resting anchor + 1 hero accent** (or dark/off + 1 hero hue + white accent on snare/peak).
   - Put the 3rd/4th palette colors on **different tubes** (odd/even, inner/outer, left/right) or **different moments in time**, not on adjacent rings of the same tube.
4. **Deliberate Motion Beats "Turbo" Speed:**
   - High-speed continuous motion across 9 rings blurs into a uniform average glow due to persistence of vision.
   - Prefer steeper decay curves (`v ** 2.2`), slower travel, and **hold-then-snap** (beat-stepped tube/ring jumps) for a crisp, architectural lighting-rig feel.
5. **Ambient-Lit Room Techniques:**
   - **Binary Tube Switching / Sparsity:** 2 tubes ON at 100% pure saturated color while 4 tubes stay OFF reads dramatically cleaner in ambient light than 6 tubes all rippling between 25% and 70%.
   - **Inverted Contrast (Dark Carving):** Solid single-hue tubes with 2–3 ring dark slices or whole-tube kick dips (`tube_monolith_shadow` style) have zero inter-color washover and read clearly even in bright rooms.
   - **Monochromatic / Analogous High-Floor Palettes:** Whenever resting BG is intentionally bright (`>= 30%`), keep foregrounds within the same or neighbouring hue family (e.g., deep crimson → bright amber, deep indigo → electric cyan) so optical bleed reads as a rich gradient instead of grey mud.

---

## 5. Candidate Engine & UI Upgrades (Next Backlog)

- **Output Saturation / Purity Boost (`output_conditioning.py`):** Optional per-device chroma shaping that suppresses the weakest RGB channel (`min(R, G, B)`) on non-white pixels — eliminating diffuser pastel washout while letting true whites pass cleanly to the `W` LED.
- **1-Click `Club / Dark` vs. `Ambient / Bright Room` Calibration Presets:** Quick buttons in the Physical Tubes Bulk Calibration bar.
- **Palette Lab OKLCH Contrast & Diffuser-Mud Audit:** Show live `ΔL` (BG vs. band) and complementary-on-bright-BG mud warnings, plus a 1-click **"Fix for Tubes"** helper (deepens BG lightness to `L <= 18%` or shifts BG to a dark analogous anchor).
- **BG Ducking ("Dark Moat") in Core Tube Effects:** Add a `bg_duck` / moat control to `tube_beat_flash`, `tube_echo`, `tube_band_play`, and `tube_fluorescent`, and default `flash_blend_mode` to `overwrite` on clean presets.
- **High-Clarity Macro Effect (`tube_blocks` / `tube_relay`) + Curated Clean Scene Pack:** Sparse, bold whole-tube and 3-ring block choreography with 1–2 hues per tube and steep decay envelopes.
