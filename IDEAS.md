# LedFx DJ & Tube Rig — Feature, Effect & Scene Ideas

Ideas tailored to the current **10× WLED 36-segment RGBW tube rig** (`wledbb00`–`wledbb09`) across the `front`, `back`, `libelle`, and `single` layouts, paired with the live DJ Controller (`/control`).

---

## 1. New Tube-Native Effects (`4-side × 9-ring` & Multi-Tube)

- [ ] **`tube_chase` / `tube_relay` — Ping-Pong & Multi-Tube Chase** *(High impact · Medium effort)*
  - Passes an energy packet or glowing ring from tube to tube on each kick or onset (`L→R`, `R→L`, center-out, or non-repeating random), leaving a decaying afterglow trail on previous tubes across Front + Back.
- [ ] **`tube_meteor` — Comet / Meteor Shower** *(Medium-High impact · Low-Medium effort)*
  - Gravity-accelerated vertical streaks firing upward on bass hits or falling on hi-hat/mid onsets, with independent per-side phase so all 4 faces shimmer in 3D instead of looking flat.
- [ ] **`tube_scanner` — 360° Moving-Head Beam** *(High impact · Low-Medium effort)*
  - Treats the 4 sides around each tube as a rotating beam (1 primary face lit with soft spill onto adjacent sides) that speeds up with mid/high energy and snaps direction or flashes all 4 faces on kicks. Per-tube phase offsets let all 10 tubes sweep the room like synchronized moving heads.
- [ ] **`tube_band_stack` — 3-Band Frequency Totem** *(Medium-High impact · Low effort)*
  - Maps bottom 3 rings to sub/kick, middle 3 rings to mids/vocals, and top 3 rings to hi-hats/air using the EQ/spectrum zones—much more readable on 9 rings than a dense 1D spectrum.
- [ ] **`tube_riser` — Breakdown & Build-Up Riser** *(High impact · Medium effort)*
  - Smoothly fills tubes bottom-to-top while accelerating flicker/helix spin from sustained high-mid energy (snare rolls) or a manual Build trigger, exploding full-bright on the drop.
- [ ] **`tube_lava` — Seamless Cylindrical 3D Plasma** *(Medium impact · Medium effort)*
  - Wraps 3D simplex/periodic noise cleanly around the 4 tube sides (zero seam) for lush slow-house and deep ambient sets.
- [ ] **`tube_alt_pulse` — Call-and-Response Alternator** *(Medium impact · Low effort)*
  - Alternates opposite faces (sides `0+2` vs `1+3`) or even/odd tube groups on every beat/onset, with smooth crossfades for house or razor cuts for techno.
- [x] **`tube_tide` — Breathing Tide, Horizon Tilt & Slow Pendulum Hybrid** *(Implemented in `ledfx/effects/tube_tide.py`)*
  - Combines wide ring swells, tilting horizons, and a slow cross-tube pendulum with optional slow-attack ring, bar, or tube accent shimmer.
- [x] **`tube_echo` — Echo Ripples & Slow Filament Bloom Hybrid** *(Implemented in `ledfx/effects/tube_echo.py`)*
  - Pairs soft Gaussian traveling ring ripples and tube cascades with slow warm-up/cool-down filament bars, rings, or tubes.
- [x] **`tube_halo` — 3D Bar Halo & Aurora Curtain Hybrid** *(Implemented in `ledfx/effects/tube_halo.py`)*
  - Wraps a 4-side orbital light/shadow halo around each tube over vertical 9-ring aurora curtain depth and optional subtle shimmer.
- [ ] **`tube_ember_drift` — Slow Ember / Cloud Drift** *(Medium impact · Low effort · `ring`)*
  - Multi-harmonic low-frequency sine cloud drift across the 9 rings with faint high-frequency whole-ring shimmer and gentle bass floor lift.
- [ ] **`tube_prism_veil` — Split-Face Prism Veil** *(Medium impact · Low effort · `bar` + `ring`)*
  - Complementary warm/cool hues across opposing bar pairs (`0+2` vs `1+3`) with a slow vertical ring mist crossfade so tubes read two-toned from different room angles.
- [ ] **`tube_rain_mist` — Atmospheric Ring Drizzle** *(Low-Medium impact · Low effort · `ring`)*
  - Ultra-slow, low-density falling whole rings with soft 3-ring Gaussian tails and gentle attack/decay.
- [x] **`tube_fluorescent` — Faulty Industrial Ballast** *(Implemented in `ledfx/effects/tube_fluorescent.py`)*
  - Dim warehouse ballast hum with high-hat/snare ignition sputters, end-cap arcs, and sub-bass voltage brownout sag.
- [x] **`tube_monolith_shadow` — Negative-Space Industrial Monolith** *(Implemented in `ledfx/effects/tube_monolith_shadow.py`)*
  - Glowing monolith surface carved by dark bass shadow slices, center splits, or blackout dips, with high-frequency metallic sparks.
- [ ] **`tube_tape_dub` — BPM-Synced Tape Delay Decay** *(High impact · Low-Medium effort)*
  - Injects an onset pulse into tube `0` / side `0` that hops across tubes at a BPM-synced delay (`1/4`, dotted `1/8`, `1/2`), saturating warmer/darker and blurring wider on every bounce.
- [ ] **`tube_strobe_blackout` — Blackout-Carved Strobe Look (`warnblinker III` style)** *(High impact · Low–Medium effort)*
  - Plays an underlying effect punctuated by crisp rhythmic blackout cuts (similar to `warnblinker III`); also a strong candidate for a Transparent Overlay layer.
- [ ] **`tube_bass_cannon` — Bass Cannon** *(High impact · Low–Medium effort)*
  - Fires three rings from the tube sides that fly toward the middle on each beat.
- [ ] **`tube_sub_pressure` — Bunker Compression & Slow Sub Swell** *(Medium-High impact · Low effort)*
  - Ignores fast transients; holds a heavy, low-brightness smoldering floor (`10–25%`) that physically compresses inward/downward under `< 80 Hz` bass pressure and slowly decompresses back out, while `> 6 kHz` static adds faint metallic edge shimmer.
- [ ] **`tube_eclipse` — Rotating Shadow Pillar** *(High impact · Low–Medium effort · `4-side`)*
  - Uses all 4 sides of each tube: 1–2 sides hold a dim moody glow (cold concrete, sodium orange, or slate) while opposite sides stay pitch black; the lit face slowly revolves around the tube like a bunker beacon in fog, with sub-bass widening/tightening the arc and rare high-mid vertical rim flashes.
- [x] **`tube_interference` — Standing Waves / Detuned Drone** *(Implemented in `ledfx/effects/tube_interference.py`)*
  - Two slow, slightly detuned sine waves travel in opposite directions across the tubes, creating hypnotic moving dark nodes and glowing antinodes; low-mids/high-mids nudge the beat phase and highs inject faint static grain inside the dark nodes.
- [ ] **`tube_furnace` — Smoldering Grate + Rare Arc** *(Medium-High impact · Low–Medium effort)*
  - Tubes stay near-dark 90% of the time with slow-breathing deep crimson/amber embers concentrated at the bottom 2–3 rings, punctuated by rare asymmetric 1-side cold-white welding arcs on sharp percussive hits that fade into a dark-red afterimage.
- [ ] **`tube_bunker_scan` — Ultra-Slow Phosphor Sweep** *(Medium impact · Low effort)*
  - A single razor-thin horizontal ring or 1-side vertical blade crawls slowly across the entire rig in near-darkness with a long phosphor decay trail, subtly stuttering/twitching on kick hits.

---

## 2. New Scenes & Multi-Zone Choreography (`front` / `back` / `libelle`)

- [ ] **Front-to-Back Depth Wave** *(High impact · Low effort)*
  - Front pillars run tight bass-reactive ring/kick hits while Back pillars run a slower ambient rim or delayed echo, giving the room genuine front-to-back depth instead of every tube flashing identically. *(See `Deep House Duo` as a starting example.)*
- [x] **Minimal / Deep House Pack** *(Implemented in `config/config.json`)*
  - *Candle Shimmer* (`front`/`back`), *Sunset Horizon* (`front`/`back`), *Deep Pulse* (`front`/`back`), *Minimal Afterglow* (`front`/`back`), and *Deep House Duo* (`front-pillars` + `back-pillars`).
- [ ] **Peak-Time Techno Pack** *(High impact · Low effort)*
  - *Industrial White + Single Accent*: cold white / crisp red kick strobes separated by deep blackness (high contrast makes strobes pop far harder).
  - *Laser Cage*: razor-thin vertical face slicing—only sides `0+2` in cyan/white, flipping cleanly to `1+3` on snares.
- [ ] **Goa / Psytrance / Double Bass Pack** *(High impact · Low–Medium effort)*
  - Fast, tight 16th-note rolling bassline / double-bass-friendly effects and scenes designed to stay crisp and hypnotic at 138–150+ BPM without turning muddy or over-triggering.
- [ ] **Breakdown / Vocal Sanctuary Scene** *(Medium-High impact · Low effort)*
  - Ignores sub/kick completely and shimmers softly on mids/highs so vocal breakdowns feel intentionally atmospheric rather than dark or jittery.

---

## 3. DJ Controller (`/control`) Live Performance Features

- [x] **Momentary "Hold-to-FX" Performance Pads** *(Implemented in `ledfx_control/performance.js` & `previews.js`)*
  - **Hold Blackout (`Z`)**, **Hold Strobe (`X`)**, **Hold Blinder (`C`)**, and **BPM-Synced 4/8-Bar Build Up (`V`)** using non-destructive `Flash` oneshot overlays, plus per-layout `FX Settings` for Strobe (color/palette/rate/feel/brightness) and Palette Punch color.
- [ ] **Browser WebMIDI Support (`navigator.requestMIDIAccess()`)** *(High impact · Medium effort)*
  - Zero Python dependencies: connect a Launchpad Mini, Akai LPD8, MIDI Fighter, or controller pads/knobs to trigger scenes, Vibe Macros, Hold-to-Strobe, Blackout, Tap BPM, Master Brightness, Speed, Sensitivity, and Strobe Guard.
- [ ] **Ableton Link / MIDI Clock BPM Sync** *(Very high impact · Medium effort)*
  - Replaces noisy audio-only BPM estimation (`aubio.tempo`) with sample-accurate BPM + 4-beat phase from Rekordbox, Traktor, Serato, VirtualDJ, or Ableton Link (`aalink` / `carabiner`).
- [x] **Master Energy / "Hype" Macro Dial (`0%` Chill → `50%` Groove → `100%` Peak)** *(Implemented in `ledfx_control/hype-drop.js`)*
  - Top dial scaling Speed, Sensitivity, and Hit Intensity (`Chill` / `Groove` / `Peak` snaps, opt-in `Scale Bri` default OFF) with optional Scene Cycler tag filtering (`Filter Cycler`).
- [ ] **Cross-Deck Sync / Mirror / Offset Toggle** *(Medium impact · Low effort)*
  - Syncs `front` and `back` decks to the same scene/palette with one click, or offsets `back` (half-speed, inverted palette, or 180° phase shift).
- [x] **Scene Energy Tags & Filters (`chill` / `groove` / `peak` / `strobe`)** *(Implemented via `scene_tags`, Scene Designer quick tags, and Scene Cycler tag filter)*
  - Tag scenes by energy/intensity to filter the Scene Picker and restrict Scene Cycler pools during specific parts of a set.
- [ ] **BPM Phase Nudge (`-` / `+` / `Re-Sync`)** *(High impact · Low effort)*
  - Small pitch-bend style nudge buttons next to BPM so when a tapped BPM is right (e.g. `128.0`) but drifts slightly off the kick, one tap snaps the beat clock back in phase without re-tapping.
- [ ] **Beat-Quantized Scene / Drop Switching** *(High impact · Low-Medium effort)*
  - Optional toggle to fire queued scenes or Drops on the next downbeat / bar boundary (using the active BPM clock) instead of mid-beat.
- [ ] **Scene Designer "Hold to Compare" (A/B) & Undo** *(Medium impact · Low-Medium effort)*
  - Hold a button in Scene Designer to temporarily preview the saved version vs. your current draft, plus a 1-step Undo for effect tweaks.

---

## 4. High-Leverage Engine & System Upgrades

- [ ] **Native RGBW White-Channel Extraction** *(Very high impact · Medium effort · also in `TODO.md`)*
  - Route desaturated highlights and white strobes directly to the hardware `W` LED channel on `wledbb00`–`wledbb09` instead of mixing `R+G+B`—cleaner whites/pastels, punchier strobes, and lower LED heat/power draw.
- [x] **Envelope-Driven Drop & Breakdown Detector** *(Implemented in `ledfx/effects/audio.py`, `events.py`, `melbank.py`, `tube_base.py` & `hype-drop.js`)*
  - Compares short-term (~1s) vs long-term (~12s) bass energy in `AudioAnalysisSource`: freezes AGC via `_breakdown_hold` and damps tube flashes during breakdowns; fires drop accents, optional `Drop Flash`, and `Cue on Drop` scene switches on drops.
- [ ] **"Next Scene on Drop / Next Beat" Cueing** *(Medium-High impact · Medium effort — `Cue on Drop` implemented; Next-Beat cueing still open)*
  - Let DJs cue the next scene so it activates cleanly on the next strong kick/downbeat instead of mid-bar.
- [ ] **Live Hardware Health Strip** *(Medium impact · Low-Medium effort)*
  - Compact header indicator for `wledbb00`–`wledbb09` showing online status / dropped frames / Wi-Fi RSSI so a weak signal or low battery stands out immediately before a blackout.

---

## Break Hit Button (Buildup / Breakdown Strip-Back) *(Implemented)*

*(Implemented in `hype-drop.js` & Live Settings — Break strip-back, per-layout Break/Drop/Hit scenes, Auto Breakdown/Drop triggers, and the automatic Breakdown Gate.)*
