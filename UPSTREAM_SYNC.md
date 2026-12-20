# Upstream Sync Notes (`LedFx/LedFx`)

Relevant upstream commits on `LedFx/LedFx` (`main`) since our last synced upstream commit **`717e8916`** (`chore(deps): update dependency setuptools to v84.1.0 [security] (#2122)`, **2026-11-14**), reviewed up to **`43d05f76`** (**2026-12-20**, 132 commits total).

> **Strategy:** A full merge would be very conflict-heavy because upstream did a sweeping manager/device/audio refactor (`DeviceContext`, `VirtualManager`/`DeviceManager`/`SceneManager`, device output supervisor lifecycle, schema v5). Selectively **cherry-pick or port** individual fixes instead.

## Priority & Suggested Order

| Priority | Theme | Effort | Conflict Risk | Why First |
| --- | --- | --- | --- | --- |
| **P1 — Live Safety & Reliability** | `d03fd9e8`, `d0dea154` (+ `0706a410`), `249a39f7`, `81eba760`, `50892825`, `1b19961a`, `7a471936`, `e2469656`, `de294812` | Low (~30–60 min) | Low | Prevents live audio/WS drops, spots dead WLED tubes, caps flash pileups |
| **P1 — Melbank & Latency Quick Fixes** | `7928d4a8`, `a4a2a48a`, `7131b9e6`, `fd83ebd0`, `539c415a` (+ `f38e7e08`), `ac984d75` | Low–Med (~45–90 min) | Medium | Fixes low-end melbank & live setting updates, upgrades `aubio-ledfx` to `0.6.0` |
| **P2 — Tempo / Onset Upgrades** | `a6b854f0` (`7724cb21` is docs-only), `c1be351c`, `e5eb2e5d`, `e6a946f2` | Medium (~1–2 hrs) | Medium | Adds `tempo_range` prior, `beat_oscillator_source`, `superflux`, and optional PCEN |
| **P2 — Shutdown & Event Bus** | `af3b5744`, `1426841c`, `8d416747`, `5f08a623`, `8b09ba12`, `8e808b2c`, `82a4d4f3`, `6e4952e1`, `d13612c6` | Medium (~1–2 hrs) | Med–High | Cleaner shutdown/blacking & event isolation; check overlap with our existing gating & DMX |
| **P3 — Nice to Have / Hygiene** | Delete-ref cleanup (`#2317`–`#2320`), unique names (`#2311`–`#2313`), gap segments (`#2332`), API/deps (`#2340`, `#2169`, `#2113`, `#2136`, `#2139`, `#2267`) | Med–High (~2–4 hrs) | High | Best deferred until after `audio.py` / `performance.js` refactors |

### Future Opportunities (How Upstream Unlocks Our TODOs)
- **Genre / Vibe Pack auto-tuning (`a6b854f0` + `539c415a` + `c1be351c`):** Tie `tempo_range` (`DnB` → `fast` 170 BPM, `House`/`Techno` → `house` 128 BPM or `custom` BPM) and `onset_method` (`hfc`, `complex`, `superflux`, `mkl`) directly into `GenrePack` so switching packs in **Live Settings** tunes both beat tracking and onset feel live.
- **Revisit custom BPM tracker TODO (`a6b854f0` + `539c415a`):** Upstream reports DnB tracking jumped from `0.70` → `0.856` F-measure (13/14 tracks right) using `aubio-ledfx`'s new `tempo.set_prior()` + fast response default. Test that on real sets before building a custom autocorrelation tracker from scratch.
- **Phase-locked beat visuals (`a6b854f0` `beat_oscillator_source=phase`):** Latency-compensated `tempo.get_phase()` / `get_pulse()` can drive smoother continuous beat pulses (`tube_beat_pulse`, `tube_beat_flash` base layer) and tighten our BPM Lockout / expected-beat window.
- **Cleaner break-to-drop recovery (`50892825`):** Resetting the beat tracker after silence pairs directly with our Breakdown Gate and `Auto Breakdown / Auto Drop` detector.
- **Live tube health monitoring (`d0dea154`):** Showing a device offline immediately when its receiver disappears can feed status dots/badges in the **Tubes** tab and main header.
- **Room mic / varying volume resilience (`e6a946f2`):** Optional PCEN melbank normalization pairs well with our `Room Mic` vs. `Booth / Line-In` input profile TODO.
- **No-more-overwrite safety (`#2311`–`#2313`, `#2317`–`#2320`):** Good reference design if we want dangling-ref cleanup and duplicate-name guards in our split `ConfigStore` (`scenes.json`, `palettes.json`, `layouts.json`, `virtuals.json`).

---

## 1. High Value — Audio, Beat Detection & Melbank

### DnB / Beat Tracking & Tempo Range
- [ ] **`P2`** `a6b854f0` (2026-12-17) — `feat(audio): tempo range hint and beat phase from aubio (#2193)` — adds live `tempo_range` (`auto` 120 / `slow` 90 / `house` 128 / `fast` 170 DnB / `custom` `tempo_bpm`) and `beat_oscillator_source` (`beats` | `phase`) using `aubio-ledfx` `set_prior()` / `get_phase()` / `get_pulse()`.
- [ ] **`P2`** `7724cb21` (2026-12-18) — `fix(audio): tell drum and bass users when to pick the fast tempo range (#2235)` — **docs/help-text only** paired with `a6b854f0` (no behavior change; documents `0.70` → `0.856` DnB F-measure improvement with `fast`).
- [ ] **`P1`** `50892825` (2026-12-18) — `fix(audio): start the beat tracker afresh when sound returns after silence (#2229)` — cleaner recovery after quiet intros/breakdowns.

### Lower Latency & Better Onset Detection
- [ ] `f38e7e08` (2026-12-18) — `fix(deps): bump aubio-ledfx to 0.5.1 (#2218)`
- [ ] `539c415a` (2026-12-19) — `build(deps): require aubio-ledfx 0.6.0 (#2279)`
- [ ] `ac984d75` (2026-12-19) — `fix(audio): use aubio's low-latency onset picker for hfc by default (#2280)`
- [ ] `c1be351c` (2026-12-17) — `feat(audio): offer the superflux onset method and a low-latency picker toggle (#2180)`
- [ ] `e5eb2e5d` (2026-12-17) — `fix(audio): faster onsets, retired weak pitch methods, and accurate melbank labels (#2167)`

### Melbank & Live Audio Stability Fixes
- [ ] `7928d4a8` (2026-12-20) — `fix(audio): let the lows through for melbank types other than matt_mel (#2326)` — check against `log_bass` / custom sub-bass handling in `ledfx/effects/melbank.py`.
- [ ] `a4a2a48a` (2026-12-20) — `fix(melbank): apply changed settings between two audio blocks (#2334)`
- [ ] `7131b9e6` (2026-12-20) — `fix(melbank): follow min_volume changes without a restart (#2310)`
- [ ] `fd83ebd0` (2026-12-17) — `fix(audio): keep melbank coefficients finite when a band is empty (#2179)`
- [ ] `d03fd9e8` (2026-12-20) — `fix(audio): keep the stream going when one effect fails (#2330)` — important live-show safety net.
- [ ] `249a39f7` (2026-12-20) — `fix(audio): keep delayed audio when the driver reuses its buffer (#2325)`
- [ ] `81eba760` (2026-12-20) — `fix(audio): warn when the input loses audio (#2327)`
- [ ] `8d416747` (2026-12-18) — `fix: let LedFx exit promptly after an audio effect ran (#2238)`
- [ ] `5f08a623` (2026-12-16) — `fix(audio): start without local audio input when PortAudio cannot (#2147)`

### Optional Normalization
- [ ] `e6a946f2` (2026-12-17) — `feat(audio): optional PCEN melbank normalisation (#2178)`

---

## 2. High Value — Live Performance, Tubes & Devices

### Shutdown / Offline Device Behavior
- [ ] `0706a410` (2026-12-17) — `build(deps): require ledfx-senders 0.5.1 (#2161)`
- [ ] `d0dea154` (2026-12-20) — `feat(devices): ledfx-senders 0.6.1, and show a device offline when its receiver is gone (#2316)` — helps spot dropped WLED tubes immediately.
- [ ] `af3b5744` (2026-12-17) — `fix(devices): send black when the last active virtual stops (#2171)`
- [ ] `1426841c` (2026-12-17) — `fix: turn LEDs off on shutdown and stop cleanly on SIGTERM (#2165)`
- [ ] `de294812` (2026-12-17) — `fix(wled): validate the sync mode without assert (#2128)`
- [ ] `d13612c6` (2026-12-18) — `fix(devices): device I/O and ownership fixes that need no supervisor (#2219)`

### WebSocket, Previews & Event Loop
- [ ] `1b19961a` (2026-12-20) — `fix(websocket): let the web UI reconnect after a restart (#2338)`
- [ ] `8b09ba12` (2026-12-16) — `feat(preview): sample visualisation previews on one loop-side tick (#2104)`
- [ ] `8e808b2c` (2026-12-16) — `perf(events): skip graph and diagnostic payloads nobody subscribed to (#2103)` — compare with our existing gating in `Melbanks.send_melbank_event()` and `Virtual._fire_update_event()`.
- [ ] `82a4d4f3` (2026-12-16) — `fix(events): revoke queued listener callbacks and isolate listener failures (#2102)`
- [ ] `7a471936` (2026-12-18) — `fix(virtuals): cap a virtual's running flashes at 64 (#2264)`
- [ ] `6e4952e1` (2026-12-18) — `fix: MQTT client stop, websocket locks, executor shutdown, image loading off the render thread (#2224)`
- [ ] `e2469656` (2026-12-20) — `fix(config): back up an unchanged config.json once (#2344)`

---

## 3. Moderate / Nice to Have

### Data Integrity (Deletes & Unique Names)
- [ ] `7115afd1` (2026-12-20) — `feat(virtuals): a deleted virtual leaves no reference behind (#2320)`
- [ ] `7c09d1a9` (2026-12-20) — `feat(scenes): a deleted scene leaves no reference behind (#2319)`
- [ ] `b6ab91a6` (2026-12-20) — `feat(config): a deleted playlist or preset leaves no reference behind (#2318)`
- [ ] `690964a7` (2026-12-20) — `feat(config): references name live items when the API writes them (#2317)`
- [ ] `04a789bb` (2026-12-20) — `feat(virtuals): unique virtual and device names (#2311)`
- [ ] `31832aa0` (2026-12-20) — `feat(scenes): unique scene and playlist names (#2312)`
- [ ] `9fb50b44` (2026-12-20) — `feat(presets): unique preset names; a save never overwrites another (#2313)`

### Virtuals & API
- [ ] `c3c858ef` (2026-12-20) — `feat(virtuals): a "gap" segment needs no device, and gaps have a limit (#2332)`
- [ ] `38dc7749` (2026-12-20) — `fix(api): answer GET /api/config and /api/schema with the keys asked for (#2340)`
- [ ] `72c8655d` (2026-12-17) — `fix(virtuals): undo transitions a failed PATCH shared to others (#2169)`

### Security & Dependency Bumps
- [ ] `d1bcecf1` (2026-12-16) — `chore(deps): update dependency pillow to v13 [security] (#2113)`
- [ ] `ea4026b3` (2026-12-16) — `chore(deps): update dependency tornado to v6.6.1 [security] (#2136)`
- [ ] `c4baefec` (2026-12-16) — `chore(deps): update dependency filelock to v4.3.0 [security] (#2139)`
- [ ] `80a3ee9b` (2026-12-18) — `chore(deps): replace netifaces2 with psutil.net_if_addrs (#2267)`

---

## 4. Skip / Be Cautious About

- **Heavy architectural refactors** (`#2204`–`#2233`, `#2292`–`#2304`): `DeviceContext`, `VirtualManager`/`DeviceManager`/`SceneManager` renames, device output supervisor lifecycle, removing `Virtual.update_config`, schema v5 (`#2293`). High conflict risk with custom `audio.py`, `virtuals.py`, `dmx_usb.py`, and `ledfx-control.html`.
- **Unrelated to this rig**: QLC+ (`#2331`, `#2342`), MQTT/Home Assistant (`#2109`, `#2164`, `#2306`, `#2341`), Sendspin (`#2254`), Nanoleaf (`#2163`), LIFX (`#2154`), upstream frontend bundling (`#2299`, `#2300`, `#2324`), CI/Docker updates.
- **Breaking API change**: `45a77af2` (`fix(api)!: find a scene only by its id as given (#2329)`) — verify `/control` scene IDs before ever porting.
