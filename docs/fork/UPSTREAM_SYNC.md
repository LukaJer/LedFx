# Upstream Sync Notes (`LedFx/LedFx`)

Relevant upstream commits on `LedFx/LedFx` (`main`) since our last synced upstream commit **`717e8916`** (`chore(deps): update dependency setuptools to v84.1.0 [security] (#2122)`, **2026-11-14**), reviewed up to **`34192f0f`** (**2026-12-29**, **1,159 commits** total: 850 through Dec 25 + 309 Dec 25–29 `v3.0.0rc1` / `3.1.0-dev0` stabilization commits).

> **Feature Collision & Merge Plan:** See [`plans/UPSTREAM_feature_reconciliation.md`](../../plans/UPSTREAM_feature_reconciliation.md) for the full domain-by-domain reconciliation matrix. Phases 1–3 (PCEN × Breakdown Gate fix + Autogain guardrail, `/control` Tempo & Input Profile card + `GenrePack.audio_tuning`, and lazy `snare`/`hi_hat` tube triggers) are complete; Phase 4 awaits upstream `v3.0.0` / `v3.0.1`.
>
> **3.0 RC Policy (2026-12-29):** Hold off on the bulk of Dec 25–29 `v3.0.0rc1` commits until `v3.0.0` / `v3.0.1` is tagged (high RC churn). Five isolated, zero-risk fixes from Dec 26–28 were already cherry-ported in commit `5db3e1f0`: `15a0ab6b` (`#3594` Linux/macOS priority), `089a1519` (`#3442` `DropPulse.USES_MELBANK_RANGE`), `80281d0e` (`#3383` small-light gradient speed), `22f2ccdd` (`#3478` silence hit/drum suppression), and `28c42e79` (`#3745` beat oscillators rest in silence).
>
> **Strategy:** A full merge would be extremely conflict-heavy because upstream did sweeping refactors (`DeviceContext`, `*Manager` renames, `audio_service.py`, `output_supervisor.py`, single-thread `drawing.py` render loop, schema v5/v6, breaking effect/API v2 renames). Selectively **cherry-pick or manually port** individual fixes instead.
>
> **Audit note:** Only **9 of 92** listed commits apply cleanly as patches (`[clean apply]` below). The rest require manual porting, and several late-Dec P1/P2 commits depend on skipped upstream modules (`drawing.py`, `output_supervisor.py`, `audio_service.py`) and must be **redesigned** for our fork's architecture.

## Priority & Suggested Order

| Priority | Theme | Effort | Conflict Risk | Why First |
| --- | --- | --- | --- | --- |
| **P1a — Low-Risk Live Safety & Smoothness** | `992102c6` (GC pauses), `303e1df0` (lock contention), `d03fd9e8` (effect error isolation), `249a39f7` `[clean]`, `81eba760`, `50892825`, `1b19961a` `[clean]`, `de294812` `[clean]`, `acd12370`, `7a471936`, `e2469656`, `86232821`, `82a4d4f3` | Low–Med (~1–1.5 hrs) | Low | High-impact gig fixes with minimal fork overlap: eliminates GC stutters, isolates effect crashes, protects WLED HTTP & WS reconnects |
| **P1b — Melbank, Highs & Onset Quick Fixes** | `92f336bd` (13 kHz `sinc_medium` + `samplerate-ledfx 0.5.1`), `7928d4a8` (keep `log_bass`!), `59f30e4a`, `6616af71`, `fd83ebd0`, `7131b9e6`, `2aa7b1eb`, `539c415a` (`aubio-ledfx 0.6.0`), `c1be351c` → `ac984d75` (low-latency `hfc` onset) | Med (~1.5–2 hrs) | Medium | Fixes 11–13 kHz roll-off, melbank NaN/Inf & live updates, upgrades `aubio-ledfx 0.6.0` + low-latency onset picker (`ac984d75` requires `c1be351c` first) |
| **P1c — Heavy Arch Ports (Redesign Required)** | `d0dea154` (`ledfx-senders 0.6.1` + dead-receiver detection; `7e5bdb75` is `output_supervisor`-only), `b1cd6568` + `e6475a22` + `9a6d4829` + `a76a5d72` + `99ea5764` + `61cf0cfe` (PipeWire/replug/stall — `audio_service.py` doesn't exist here), `c3702efb` + `3418b4b9` (hung light — `drawing.py` doesn't exist here) | High (~3–6 hrs) | **High** | Valuable live safety nets, but upstream's implementations depend on skipped modules (`output_supervisor.py`, `audio_service.py`, `drawing.py`) and must be adapted to our fork's architecture |
| **P2 — Tempo, Beat Prediction & Onsets** | `113f23bb` (`beat_advance_ms`), `a6b854f0` (`tempo_range` + `beat_oscillator_source`, `7724cb21` docs), `3bbb9d99` (`beatnn`), `e5eb2e5d`, `e6a946f2` + `06c03f19` (PCEN) | Med (~1.5–2.5 hrs) | Medium | Unlocks early beat advance (latency compensation), DnB `fast` prior, `beatnn` tracker, and optional PCEN (note: `PERMITTED_KEYS` lives in `ledfx/api/utils.py` here, not `permitted_keys.py`) |
| **P2 — Effects, Previews & Shutdown** | `302a3791` (`#2668` prereq!) → `be1cd57f` (FPS-independent strip effects), `3d71028d` (`real_strobe` triggers, skip schema v6 migration), `554a0dd4` (no stale strobe after pause), `8b09ba12` (prereq) → `2adde129` (binary WS previews), `af3b5744`, `1426841c`, `9226c7f7`, `735125a0`, `82f1d7bc`, `8d416747`, `5f08a623` | Med–High (~2–3 hrs) | Med–High | Smoother 45 FPS classic effects, faster `/control` previews, instant offline boot/shutdown, and cleaner blacking on stop |
| **P3 — Nice to Have / Hygiene** | `733cc043` (Drop Pulse effect), `1c9b5a72` (lazy audio analysis — must keep `/control` HUD demand!), `4ffb5c9b` / `6c215c35` (offline reason/timestamp), `25608b58` / `717a46ae` / `d5c2a3b6` (WLED discovery), `d80c2f89` / `ea3bcd55` / `932781bb` (resilient config), delete-ref cleanup (`#2317`–`#2320`), unique names (`#2311`–`#2313`), gap segments (`#2332`), security deps (`d1bcecf1`, `ea4026b3`, `c4baefec` `[clean]`, `80a3ee9b`) | Med–High (~2–4 hrs) | High | Defer until after `audio.py` / `performance.js` refactors |

### Critical Fork-Preservation Warnings
- **`log_bass` pre-emphasis (`7928d4a8`):** Our `ledfx/effects/audio.py` pairs `log_bass` with `matt_mel` (`-32 dB` high-pass). Porting `7928d4a8` verbatim drops `log_bass` into the generic `-9 dB` shelf — keep `log_bass` explicitly handled.
- **No schema v5/v6 migrations (`3d71028d`):** Our fork uses split domain files (`scenes.json`, `virtuals.json`, `dmx.json`, etc.) and hasn't adopted upstream schema v5. Port only `aubio.drums` + `real_strobe.py` without upstream's `schema_version` bump.
- **DMX zeroing, layouts & `auto_reconnect_devices` (`af3b5744`, `1426841c`, `d0dea154`):** Preserve our `dmx_universe` zeroing on deactivation/shutdown, disabled-layout virtual handling, and `auto_reconnect_devices` toggle in `NativePacketDevice` and `WLED`.
- **Sim View oneshots & `drop_now` (`8b09ba12`, `8e808b2c`):** Preserve our `_oneshots` overlay in `Virtual._fire_update_event()` and `drop_now` throttle bypass in `Melbanks.send_melbank_event()`.
- **Controller HUD audio demand (`1c9b5a72`):** Our `/control` spectrum, Breakdown Gate pill, BPM estimator, and Auto-Breakdown/Drop need audio even with no audio effect active — ensure `GRAPH_UPDATE` / controller listeners count as demand.
- **Split config backups (`e2469656`):** Port only the byte-identical dedupe check into our custom `backup_config_file()` in `ledfx/configuration/store.py` (keep `source_filename` and `backups/safety_*`).
- **Custom `rain.py` speed slider (`be1cd57f`):** Preserve our interpolated `speed` slider (`0.05–2.0`) when adding `still_there(0.9)` pulse decay.

### Future Opportunities (How Upstream Unlocks Our TODOs)
- **Latency-cancelling beats (`113f23bb` `beat_advance_ms`):** Directly tackles our *beat prediction / latency compensation* TODO — lets beat visuals fire slightly early to cancel Wi-Fi/WLED/audio pipeline delay.
- **Genre / Vibe Pack auto-tuning (`a6b854f0` + `3bbb9d99` + `539c415a` + `c1be351c`):** Tie `tempo_range` (`DnB` → `fast` 170 BPM, `House`/`Techno` → `house` 128 BPM or `custom`), `tempo_method` (`beatnn` vs default), and `onset_method` (`hfc`, `complex`, `superflux`, `mkl`) directly into `GenrePack` so switching packs in **Live Settings** tunes beat tracking & onset feel live.
- **Revisit custom BPM tracker TODO (`a6b854f0` + `3bbb9d99` + `539c415a`):** Upstream reports DnB tracking jumped from `0.70` → `0.856` F-measure (13/14 tracks right) with `tempo.set_prior()`, plus `beatnn` neural beat tracking is now available. Test both on real sets before building a custom autocorrelation tracker.
- **Phase-locked beat visuals (`a6b854f0` `beat_oscillator_source=phase`):** Latency-compensated `tempo.get_phase()` / `get_pulse()` can drive smoother continuous beat pulses (`tube_beat_pulse`, `tube_beat_flash` base layer) and tighten our BPM Lockout window.
- **Tube smoothness & zero micro-stutters (`992102c6` + `303e1df0` + `302a3791` + `be1cd57f`):** Directly complements `TUBE_SMOOTHNESS.md` — stopping Python GC pauses during live rendering, moving output filters out of the effect lock, and making classic strip effects FPS-independent at 45 FPS.
- **Bulletproof gig audio (`b1cd6568` + `e6475a22` + `a76a5d72` + `99ea5764`):** Auto-recovers from PipeWire restarts, USB audio interface replugs, late plug-in after boot, and silent stream stalls (requires porting out of upstream's `audio_service.py` into our `audio.py`).
- **Faster `/control` previews (`8b09ba12` + `2adde129`):** Opt-in binary WebSocket frames for `visualisation_update` cut JSON parse overhead on mobile/desktop live previews. (For gzipped `/control` assets, add compression directly in `http_manager.py` — `188007c1` is Vite-only.)
- **Live tube health monitoring (`d0dea154` + `4ffb5c9b`):** Offline detection + reason/since-when can feed status badges in the **Tubes** tab and main header.
- **Room mic / varying volume resilience (`e6a946f2` + `06c03f19`):** Optional PCEN melbank normalization (with the loud-band & volume-beat fix) pairs with our `Room Mic` vs. `Booth / Line-In` input profile TODO.
- **`real_strobe` upgrade (`3d71028d`) & `Drop Pulse` (`733cc043`):** `3d71028d` directly covers part of our *More options for `real_strobe`* TODO, and `Drop Pulse` is worth checking for song-section / build-up ideas.

---

## 1. High Value — Audio, Beat Detection & Melbank

### Beat Prediction, DnB Tempo & Neural Beat Tracking
- [x] **`P2`** `113f23bb` (2026-12-21) — `feat(audio): add beat_advance_ms to show beats early, off by default (#2263)` — latency-compensating early beat trigger. *(Note: add permitted key in `ledfx/api/utils.py`, not `permitted_keys.py`.)*
- [x] **`P2`** `a6b854f0` (2026-12-18) — `feat(audio): tempo range hint and beat phase from aubio (#2193)` — live `tempo_range` (`auto`/`slow`/`house`/`fast`/`custom`) and `beat_oscillator_source` (`beats` | `phase`).
- [x] **`P2`** `7724cb21` (2026-12-18) — `fix(audio): tell drum and bass users when to pick the fast tempo range (#2235)` — **docs/help-text only** paired with `a6b854f0` (`0.70` → `0.856` DnB F-measure).
- [x] **`P2`** `3bbb9d99` (2026-12-21) — `feat(audio): offer the tempo method in the settings, with beatnn where aubio has it (#2407)` — adds selectable tempo method incl. `beatnn`. *(Note: add permitted key in `ledfx/api/utils.py`.)*
- [x] **`P1a`** `50892825` (2026-12-18) — `fix(audio): start the beat tracker afresh when sound returns after silence (#2229)` — cleaner recovery after quiet intros/breakdowns.

### Lower Latency & Better Onset Detection
- [x] **`P1b`** `f38e7e08` (2026-12-18) — `fix(deps): bump aubio-ledfx to 0.5.1 (#2218)` *(superseded by `539c415a` — locked `aubio-ledfx 1.0.0`)*.
- [x] **`P1b`** `539c415a` (2026-12-19) — `build(deps): require aubio-ledfx 0.6.0 (#2279)`
- [x] **`P1b`** `c1be351c` (2026-12-18) — `feat(audio): offer the superflux onset method and a low-latency picker toggle (#2180)` — **prerequisite for `ac984d75`** (introduces `onset_low_latency`).
- [x] **`P1b`** `ac984d75` (2026-12-19) — `fix(audio): use aubio's low-latency onset picker for hfc by default (#2280)` — **requires `c1be351c` first**.
- [x] **`P2`** `e5eb2e5d` (2026-12-18) — `fix(audio): faster onsets, retired weak pitch methods, and accurate melbank labels (#2167)`

### Audio Stream Recovery, Hotplug & Stability
- [x] **`P1a`** `d03fd9e8` (2026-12-20) — `fix(audio): keep the stream going when one effect fails (#2330)` — live-show safety net.
- [x] **`P1a`** `249a39f7` (2026-12-20) — `fix(audio): keep delayed audio when the driver reuses its buffer (#2325)` — **`[clean apply]`**.
- [x] **`P1a`** `81eba760` (2026-12-20) — `fix(audio): warn when the input loses audio (#2327)`
- [x] **`P1c`** `b1cd6568` (2026-12-23) — `fix(audio): open the input again when its stream stalls or ends (#3066)` — **heavy port** *(adapted into `ledfx/stall_watch.py`, `ledfx/pipewire_route.py`, `ledfx/effects/audio.py`)*.
- [x] **`P1c`** `e6475a22` (2026-12-22) — `fix(audio): hear again after PipeWire restarts, and keep memory in check (#2653)` — **heavy port** *(adapted into `ledfx/pipewire_watch.py`, `ledfx/core.py`, `ledfx/effects/audio.py`)*.
- [x] **`P1c`** `9a6d4829` (2026-12-22) — `fix(audio): reopen the right input after PortAudio restarts (#2620)` — **heavy port** *(adapted into `ledfx/audio_inputs.py`, `ledfx/effects/audio.py`)*.
- [x] **`P1c`** `a76a5d72` (2026-12-22) — `feat(audio): find the chosen input by an id that survives a replug (#2482)` — **heavy port** *(adapted into `ledfx/audio_inputs.py`, `ledfx/configuration/models.py`, `ledfx/effects/audio.py`)*.
- [x] **`P1c`** `99ea5764` (2026-12-22) — `fix(audio): open an input that comes after LedFx started (#2703)`
- [x] **`P1c`** `61cf0cfe` (2026-12-23) — `fix(deps): update dependency audio-hotplug to >=0.2.1 (#2899)`
- [ ] **`P2`** `aeda7f0d` (2026-12-21) — `fix(audio): keep the loop free while the stream or the device list changes (#2464)` — **heavy port** *(depends on skipped `audio_service.py`, `loop_thread.py`, `settings.py`)*.
- [ ] **`P2`** `789fc539` (2026-12-21) — `fix(audio): stream changes take turns without waiting for a close (#2360)` — **heavy port** *(depends on skipped `audio_service.py`)*.
- [x] **`P2`** `8d416747` (2026-12-18) — `fix: let LedFx exit promptly after an audio effect ran (#2238)`
- [x] **`P2`** `5f08a623` (2026-12-16) — `fix(audio): start without local audio input when PortAudio cannot (#2147)`
- [x] **`P3`** `1c9b5a72` (2026-12-20) — `perf(audio): compute audio analysis only when something reads it (#2127)` — *(ported `Demand` + lazy `pitch()` + 1-in-4 unread melbank decay; `volume_beat_now()`, `freq_power()`, and `GRAPH_UPDATE` keep `/control` HUD melbanks live)*.

### Melbank & Normalization Fixes
- [x] **`P1b`** `92f336bd` (2026-12-23) — `fix(audio): hear the highs up to 13 kHz (#2891)` — switches resampler `sinc_fastest` → `sinc_medium` (requires `samplerate-ledfx 0.5.1`). **Helps** our 15 kHz high band (fixes `-12 dB` roll-off at 13 kHz) and lowers resampler CPU.
- [x] **`P1b`** `7928d4a8` (2026-12-20) — `fix(audio): let the lows through for melbank types other than matt_mel (#2326)` — **caution:** preserve our custom `log_bass` pairing with `matt_mel` in `ledfx/effects/audio.py`!
- [x] **`P1b`** `59f30e4a` (2026-12-21) — `fix(audio): read the top band for a range above it, not the whole melbank (#2496)` — fixes `_melbank_min_idx` fallback `0` bug in our `audio.py`.
- [x] **`P1b`** `6616af71` (2026-12-21) — `fix(melbank): keep the bands finite at the highest peak isolation (#2445)`
- [x] **`P1b`** `7131b9e6` (2026-12-20) — `fix(melbank): follow min_volume changes without a restart (#2310)`
- [x] **`P1b`** `fd83ebd0` (2026-12-17) — `fix(audio): keep melbank coefficients finite when a band is empty (#2179)`
- [x] **`P1b`** `2aa7b1eb` (2026-12-22) — `fix(audio): keep the beat when "Silence up to" changes (#2867)`
- [x] **`P1c`** `a4a2a48a` (2026-12-20) — `fix(melbank): apply changed settings between two audio blocks (#2334)` — *(adapted directly into `ledfx/effects/audio.py` and `ledfx/api/config.py`)*.
- [x] **`P1c`** `48505379` (2026-12-21) — `fix(audio): report no volume when nothing is heard (#2481)` — *(adapted directly into `ledfx/effects/audio.py` and `ledfx/silence_scene.py`)*.
- [x] **`P2`** `e6a946f2` (2026-12-18) — `feat(audio): optional PCEN melbank normalisation (#2178)`
- [x] **`P2`** `06c03f19` (2026-12-21) — `fix(melbank): keep loud bands' height and the volume beat under pcen normalisation (#2253)`

---

## 2. High Value — Smoothness, Live Performance, Tubes & Devices

### Frame Smoothness, Effects & Flashes
- [x] **`P1a`** `992102c6` (2026-12-22) — `perf(core): keep garbage collections from stopping the lights (#2518)` — eliminates Python GC micro-stutters on tubes + caches v1 `/api/schema`.
- [x] **`P1a`** `303e1df0` (2026-12-21) — `perf(effects): apply the output filters outside the effect's lock (#2355)` — lowers render lock contention.
- [x] **`P1a`** `7a471936` (2026-12-19) — `fix(virtuals): cap a virtual's running flashes at 64 (#2264)`
- [x] **`P2`** `302a3791` (2026-12-22) — `fix(effects): no catching up after a pause, and gradients that roll as fast at any frame rate (#2668)` — **required prerequisite for `be1cd57f`** (introduces `self.still_there()`).
- [x] **`P2`** `be1cd57f` (2026-12-22) — `fix(effects): Fire, Water, Strobe and other strip effects look the same at any frame rate (#2669)` — **requires `302a3791` first**; preserve our custom `speed` slider in `ledfx/effects/rain.py`.
- [x] **`P2`** `3d71028d` (2026-12-21) — `feat(effects): choose what fires each Real Strobe strobe (#2255)` — **caution:** port `aubio.drums` + `real_strobe.py` only; **skip** upstream's schema v6 migration (`migrations/real_strobe.py`).
- [x] **`P2`** `554a0dd4` (2026-12-22) — `fix(effects): don't strobe through the hits of a pause (#2821)`
- [x] **`P2`** `ce0a8b95` (2026-12-23) — `fix(effects): don't flash for a hit from before a pause (#2957)` — *(mostly skipped `effect_builder/`; only port the `virtuals.py` / `blender.py` idea)*.
- [x] **`P2`** `7fed4bf2` (2026-12-22) — `fix(effects): Random Flash flashes as often on a busy machine (#2751)` — **`[clean apply]`**.
- [x] **`P2`** `ed7182c0` (2026-12-23) — `fix(effects): Random Flash flashes on a light with few LEDs (#3018)` — **`[clean apply]`**.
- [x] **`P3`** `733cc043` (2026-12-22) — `feat(effects): Drop Pulse, an effect that follows song sections and builds up with Energy's level bars (#2358)`

### Hung-Device Protection, WLED & Shutdown Behavior
- [x] **`P1a`** `de294812` (2026-12-17) — `fix(wled): validate the sync mode without assert (#2128)` — **`[clean apply]`**.
- [x] **`P1a`** `acd12370` (2026-12-21) — `fix(wled): limit how long and how large a WLED's answer can be (#2416)`
- [ ] **`P1a`** `0706a410` (2026-12-17) — `build(deps): require ledfx-senders 0.5.1 (#2161)` — **`[clean apply]`** *(superseded by `d0dea154` if jumping straight to `0.6.1`)*.
- [ ] **`P1c`** `d0dea154` (2026-12-20) — `feat(devices): ledfx-senders 0.6.1, and show a device offline when its receiver is gone (#2316)` — **heavy port** *(coupled to skipped `DeviceContext`/`output_supervisor`; adapt to our `NativePacketDevice`/`DDP`/`UDP`/`WLED` and preserve `auto_reconnect_devices`)*.
- [ ] **`P1c`** `7e5bdb75` (2026-12-22) — `fix(devices): keep an offline device offline until it answers again (#2583)` — **redesign** *(upstream commit edits only skipped `output_supervisor.py`; apply the same idea to our `WLED`/`NativePacketDevice` reconnect path if needed)*.
- [ ] **`P1c`** `c3702efb` (2026-12-23) & `b563f914` (2026-12-23) — `fix(core): a new effect for a light that hangs no longer stops the API (#3095)` & `#3101` — **redesign** *(depends on skipped `drawing.py` single-thread renderer)*.
- [ ] **`P1c`** `3418b4b9` (2026-12-22) — `fix(core): stop, restart and pause while a light's frame hangs (#2727)` — **redesign** *(depends on skipped `drawing.py` single-thread renderer)*.
- [x] **`P2`** `af3b5744` (2026-12-18) — `fix(devices): send black when the last active virtual stops (#2171)` — *(preserve DMX universe zeroing & layout-disable deactivation)*.
- [x] **`P2`** `1426841c` (2026-12-18) — `fix: turn LEDs off on shutdown and stop cleanly on SIGTERM (#2165)` — *(preserve DMX universe zeroing & shutdown order)*.
- [x] **`P2`** `9226c7f7` (2026-12-22) — `fix(core): light the lights without waiting for the update check (#2852)` — faster startup.
- [x] **`P2`** `735125a0` (2026-12-22) — `fix(core): exit without waiting for a silent DNS server (#2838)` — clean shutdown on offline gig networks *(ported `ledfx/name_lookup.py` `LedFxLoop`/`look_up_blocking`/`lookups_given_up`, `check_for_updates.py` 3 s timeout, and `security_utils.py`)*.
- [ ] **`P2`** `d13612c6` (2026-12-18) — `fix(devices): device I/O and ownership fixes that need no supervisor (#2219)`
- [ ] **`P3`** `4ffb5c9b` (2026-12-21) & `6c215c35` (2026-12-22) — keep why a device is offline, and since when (`#2457`, `#2564`) *(depends on skipped `output_supervisor.py` / `session_watch.py`)*.
- [ ] **`P3`** `25608b58` (2026-12-21) / `717a46ae` (2026-12-22) / `d5c2a3b6` (2026-12-22) — WLED discovery & address fallback fixes (`#2485`, `#2623`, `#2609`).

### WebSocket, Previews & Event Loop
- [x] **`P1a`** `1b19961a` (2026-12-21) — `fix(websocket): let the web UI reconnect after a restart (#2338)` — **`[clean apply]`**.
- [x] **`P1a`** `e2469656` (2026-12-20) — `fix(config): back up an unchanged config.json once (#2344)` — *(port only the byte-comparison dedupe into our custom `backup_config_file()` in `store.py`)*.
- [x] **`P1a`** `82a4d4f3` (2026-12-16) — `fix(events): revoke queued listener callbacks and isolate listener failures (#2102)`
- [x] **`P2`** `8b09ba12` (2026-12-16) — `feat(preview): sample visualisation previews on one loop-side tick (#2104)` — *(preserved `_oneshots` Sim View overlay in `Virtual._fire_update_event()`)*.
- [x] **`P2`** `2adde129` (2026-12-21) — `feat(websocket): opt-in binary frames for visualisation_update (#2130)` — *(opt-in binary WS frames for `visualisation_update`)*.
- [x] **`P2`** `82f1d7bc` (2026-12-21) — `fix(api): keep websocket clients from holding up a stop (#2350)`
- [x] **`P2`** `8e808b2c` (2026-12-16) — `perf(events): skip graph and diagnostic payloads nobody subscribed to (#2103)` — compare with our existing `has_listeners()` gating in `Melbanks.send_melbank_event()` (keep our 30 Hz throttle + `drop_now` bypass).
- [ ] **`P2`** `6e4952e1` (2026-12-19) — `fix: MQTT client stop, websocket locks, executor shutdown, image loading off the render thread (#2224)`

---

## 3. Moderate / Nice to Have

### Resilient Config & Data Integrity (Deletes & Unique Names)
- [x] **`P1a`** `86232821` (2026-12-21) — `fix(scenes): one gone effect type no longer hides every scene (#2397)`
- [x] **`P3`** `d80c2f89` (2026-12-21) — `fix(config): start with melbank settings that LedFx can't use, and refuse them (#2414)`
- [x] **`P3`** `ea3bcd55` (2026-12-21) — `fix(config): drop only the malformed segments of a virtual (#2438)`
- [x] **`P3`** `932781bb` (2026-12-21) — `fix(virtuals): keep segments whose device is missing (#2398)`
- [ ] **`P3`** `7115afd1` (2026-12-20), `24c5fc2e` (2026-12-23) & `74de5fc1` (2026-12-24) — `feat(virtuals): a deleted virtual leaves no reference behind (#2320)` & silence-scene automated delete (`#3105`, `#3157`) *(must also clean/respect our `layout_profiles`, `live_settings`, `dmx.json`)*
- [ ] **`P3`** `7c09d1a9` (2026-12-20) — `feat(scenes): a deleted scene leaves no reference behind (#2319)` *(must also clean `live_settings` Break/Drop/Hit scene mappings)*
- [ ] **`P3`** `b6ab91a6` (2026-12-20) — `feat(config): a deleted playlist or preset leaves no reference behind (#2318)`
- [ ] **`P3`** `690964a7` (2026-12-20) — `feat(config): references name live items when the API writes them (#2317)`
- [ ] **`P3`** `04a789bb` (2026-12-20) — `feat(virtuals): unique virtual and device names (#2311)`
- [ ] **`P3`** `31832aa0` (2026-12-20) — `feat(scenes): unique scene and playlist names (#2312)`
- [ ] **`P3`** `9fb50b44` (2026-12-20) — `feat(presets): unique preset names; a save never overwrites another (#2313)`

### Virtuals & API
- [x] **`P3`** `c3c858ef` (2026-12-20) — `feat(virtuals): a "gap" segment needs no device, and gaps have a limit (#2332)`
- [x] **`P3`** `673c9541` (2026-12-23) — `fix(virtuals): a light without an effect takes a new grouping (#3001)` *(already handled in our `Virtual.replace_config()`)*
- [x] **`P3`** `38dc7749` (2026-12-20) — `fix(api): answer GET /api/config and /api/schema with the keys asked for (#2340)`
- [x] **`P3`** `72c8655d` (2026-12-18) — `fix(virtuals): undo transitions a failed PATCH shared to others (#2169)`

### Security, Platform & Dependency Bumps
- [x] **`P3`** `d1bcecf1` (2026-12-16) — `chore(deps): update dependency pillow to v13 [security] (#2113)` — **`[clean apply]`** *(locked `pillow 13.0.0`)*.
- [x] **`P3`** `ea4026b3` (2026-12-16) — `chore(deps): update dependency tornado to v6.6.1 [security] (#2136)` — **`[clean apply]`** *(locked `tornado 6.6.2`)*.
- [x] **`P3`** `c4baefec` (2026-12-16) — `chore(deps): update dependency filelock to v4.3.0 [security] (#2139)` — **`[clean apply]`** *(locked `filelock 4.4.1`)*.
- [x] **`P3`** `80a3ee9b` (2026-12-19) — `chore(deps): replace netifaces2 with psutil.net_if_addrs (#2267)`
- [x] **`P3`** `1051731f` (2026-12-24) — `fix(launchpad): no lines from ALSA in the log without a MIDI system (#3155)` — skips ALSA sequencer probe when `/dev/snd/seq` is unavailable and logs once.
- [x] **`P3`** `fa100ec8` (2026-12-23) — `fix(deps): update dependency pyfastnoiselite-ledfx to >=0.0.10 (#2900)` *(locked `0.0.10`)*
- [x] **`P3`** `ed262d63` (2026-12-24) & `57aa413b` (2026-12-24) — security bumps *(locked `filelock 4.5.0`, `soupsieve 4.1.4`, `starlette 1.10.0`; newer `urllib3 2.8.1`/`starlette 1.11.2` will age in after 14-day `exclude-newer` cooldown)*
- [ ] **`P3`** `0213ebcd` (2026-12-24) — `feat(audio): hear what a Mac plays, without a virtual driver (#3117)` — macOS-only native loopback capture (defer until testing on macOS rig).

---

## 4. Skip / Not Applicable As-Is

- **Non-applicable / no-op commits previously considered**:
  - `188007c1` (`perf(ui): the page's script and styles come compressed (#3089)`) — Vite-only (`ui/vite.config.ts`); makes zero changes to `ledfx/http_manager.py`. Add gzip directly in `http_manager.py` if desired for `/control`.
  - `825ca9f2` (`fix(flashes): a flash that is let go fades from where it is (#3053)`) — targets upstream's new v2 `PATCH /flashes/{flash_id}` API and explicitly leaves v1 flashes unchanged. Our `/control` Hits use v1 `/api/virtuals_tools`; only borrow the `oneshot.py` fade-from-current-level idea if we add live hold/release to v1 or migrate Hits to v2.
  - `90f83991` (`fix(audio): notice audio devices plugged in on macOS (#2888)`) — macOS-only; skip unless targeting macOS rigs.
  - `de71aa3a` (`feat(effects): Dancing colours (#3135)`) — recipe inside skipped `ledfx/effect_builder/`.
  - `d5cecb2b` (`fix(https): go on over http when the certificate can't be used (#3129)`) — tied to upstream's new `ledfx/https.py` (not present in our fork).
- **Heavy architectural refactors**:
  - Manager / `DeviceContext` / `output_supervisor` / `audio_service` / schema v5 (`#2204`–`#2233`, `#2292`–`#2304`, `#2373`, `#2453`, `#2499`).
  - Single-thread virtual renderer: `18add881` (`feat(virtuals): draw every light and time-based effect on one thread (#2617)`) — major conflict with our `Virtual.thread_function()` audio-hop phase-lock wakeup.
- **Breaking renames (DO NOT blindly port)**:
  - `e9986151` (`feat!: call the effect types multi_bar, pitch_spectrum and single_color (#2792)`) — breaks existing saved scenes.
  - `27f04ef9` (`feat(api-v2)!: name every path by what it lists or changes (#3067)`) & `32f63534` (`a venue is called a pad set`).
  - `45a77af2` (`fix(api)!: find a scene only by its id as given (#2329)`) — verify `/control` scene IDs before ever porting.
- **Upstream features that duplicate or diverge from our fork**:
  - Upstream Venues / Pad Sets / Live Page (`#1838`, `#2493`, `#3054`, `#3098`) — we already have `/control` + Layouts + Hold-to-FX Pads.
  - Node-based Built Effects (`#2611`–`#2613`, `#2630`, `#2705`, `#2826`–`#2827`, `#3004`, `#3100`) — huge surface area, separate workflow.
  - Sound for WLED / WLED-native effects (`#3016`, `#3063`, `#3072`, `#3085`) — only relevant if you ever want WLED to run its own effects instead of DDP streaming from LedFx.
  - SoundSwitch / Art-Net DMX *input* (`#1839`, `#1840`, `#2585`) — DMX input, unrelated to our USB DMX output rig.
- **Unrelated hardware/integrations**: QLC+, MQTT/Home Assistant, Sendspin, Snapcast, Nanoleaf, LIFX, Twinkly, Hue, Launchpad, OpenRGB, RPi SPI, i18n/translations, upstream frontend bundling, CI/Docker updates.
