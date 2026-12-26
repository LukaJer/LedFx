# BUGS.md

Open bugs and review findings. **Keep this file open-only** — delete fixed items when committing (`git log` is the history). Feature work lives in [ROADMAP.md](ROADMAP.md).

Severity: **H** = high (crash, race, data/state corruption, silent breakage), **M** = medium (real user-visible breakage), **L** = low (edge case / hardening / static checks).

## Open (Fork)

### High
- **Script/CSS `?v=` cache-busting tags not bumped after `9b1f2828` modified 10 JS files** — `ledfx-control.html:1495-1506` — Served loads via LedFx use `no-cache` middleware, but `file://` opens or proxies/CDNs can mix old and new JS (e.g. `energy-scaling.js` `sd95`, `hits.js` `sd100`, others `sd99`). Bump `?v=` on changed assets.

### Medium
- **`Virtual._update_oneshots()` swallows `TypeError` and double-advances oneshots** — `ledfx/virtuals.py:1153-1168` — `except TypeError: oneshot.update()` hides real `TypeError`s inside `update(dt, audio)` and invokes the oneshot a second time. Migrate all `Oneshot.update` signatures to `(dt, audio)` (or detect once via `inspect.signature`).
- **Unsynchronized `Virtual._oneshots` mutation vs. render thread** — `ledfx/virtuals.py:1153-1168,1448-1464` — `release_overlay()` replaces `self._oneshots = remaining` under `self.lock`, while `_update_oneshots()` iterates and `.remove()`s without taking the lock (risk of skipped/doubled overlay or `ValueError`). Snapshot under `self.lock` or mutate in place.
- **Missing `None` check after `_build_eq_curve()` rebuild in audio callback** — `ledfx/effects/audio.py:1791-1806` — `_build_eq_curve()` returns `None` when EQ is disabled or all bands are 0 dB; `norm *= eq_curve` raises `TypeError` in the PortAudio callback if config changes mid-rebuild. Guard with `if eq_curve is not None:`.
- **Single NaN melbank frame permanently poisons `freq_power_filter`** — `ledfx/effects/audio_dsp/band_power.py:262-283`, `ledfx/effects/math.py:173-199` — `ExpFilter.update()` has no NaN guard, so one NaN keeps `*_power(filtered=True)` stuck at `0.0` until audio restarts. Run `np.nan_to_num(self.freq_power_raw, copy=False)` before updating (or reset non-finite filter state).
- **`tube_tide` brightness clamp changed behavior** — `ledfx/effects/tube_tide.py:445-451` — Wave-2 fix (`74ab939e`) multiplies tide weight by `tide_bri` and clamps to `<= 1`, so brightness `< 1` blends the base color in instead of dimming the tide color, and values `> 1` are capped. Verify against `Field` bounds and existing scenes; restore old formula + final RGB clip if unintentional.
- **Master Energy slider fights server echo during drag** — `ledfx_control/hype-drop.js:310,1055-1070,1142-1148` — Every debounced PATCH response and WS `live_state_update` overwrites `hypeState.hype` and calls `syncHypeUI(true)`. Skip applying `hype`/`amb*` while dragging/focused (+ ~300 ms grace) or drop stale responses with a sequence counter.
- **Auto Break/Drop toggles flicker/revert during `PUT /live_settings` debounce** — `ledfx_control/hype-drop.js:1063-1064,1326-1344` — `applyServerLiveState()` unconditionally overwrites `autoBreak`/`autoDrop` during the 250 ms debounce window. Send via `patchLiveState()` or ignore those keys while `_liveSettingsPending` is non-empty.
- **Optimistic Break/Drop state is never rolled back on failed POST** — `ledfx_control/hype-drop.js:905-931` — `startBreak`/`startDrop` swallow errors with `.catch(()=>{})`, leaving flags/UI stuck active and blocking retries. Revert flags/classes and toast on failure.
- **Optimistic Blackout/Whiteout & deck Out-mode toggles never rolled back on failure** — `ledfx_control/audio-eq.js:1405-1440`, `ledfx_control/previews.js:164-176` — Failed `runLiveAction` leaves `blackoutOn`/`whiteoutOn`/`deckOutMode` flipped; `toggleDeckOutMode` also lacks a `catch` (unhandled rejection, no toast). Roll back or re-sync from `window.serverLiveState`.

### Low
- **`create_overlay()` boolean parsing and unclamped `z_order`** — `ledfx/effects/overlays/layers.py:404-465` — `bool(p.get("bpm_sync", False))` treats `"false"` as `True`, and `z_order` accepts any `int` (can outrank built-in blackout/dim layers). Use strict bool parsing and clamp `z_order` (e.g. `0..200`).
- **Swallowed exceptions in `LivePerformanceManager`** — `ledfx/live_state.py:170,196,306,508,796,846,856,1059` — Bare `except Exception: pass` blocks hide unsubscribe/cleanup errors; log at debug level with lazy `%s` formatting.
- **`_restart_tempo()` keeps stale BPM and biquad state after silence** — `ledfx/effects/audio.py:2455`, `ledfx/effects/audio_dsp/bpm_beat.py` — Replacing the aubio tempo tracker keeps `_stable_bpm`, `_bpm_history`, `_bpm_outlier_count`, and `_tempo_lpf` state into the next track. Reset them or document if intentional.
- **`detected_bpm()` mutates shared state without `_get_analysis_lock()`** — `ledfx/effects/audio_dsp/bpm_beat.py` — Called from both audio thread and WS/graph path; wrap mutations in `_get_analysis_lock()`.
- **`_SyntheticAudioData.beat_counter` is a method instead of an `int` attribute** — `ledfx/api/scene_preview.py:197` — `effects/bar.py:52` assigns `data.beat_counter`, storing a bound method in previews. Make it a `@property` or attribute.
- **`_rebuild_band_weights()` leaves `_band_weight_pack` stale when procs are empty** — `ledfx/effects/audio_dsp/band_power.py:117-178` — Protected by shape check in `freq_power`, but should reset `_band_weight_pack` alongside `_band_weights`.
- **`subscribe()` checks `len(callbacks) > 0` instead of `> self._subscriber_threshold`** — `ledfx/effects/audio.py:896,1384-1394` — Inconsistent with idle-stream logic in `update_config`/`_wants_stream` (`0995ea64`). Align after threshold initialization.
- **Class-wide `@lru_cache` on `_melbank_interp_linspaces` holds strong refs** — `ledfx/effects/audio_dsp/reactive.py` — Upstream pattern: holds up to 16 effect instances and `cache_clear()` affects all effects.
- **Swallowed errors on `sdRawBaseBtn` (`set_preview_raw_base`)** — `ledfx_control/scene-designer.js:739-743` — `.catch(()=>{})` gives no user feedback; toast on error.
- **Swallowed errors on `hold_start` / `hold_end` pads** — `ledfx_control/hits.js:420-425,560-600,765-795` — Failed `hold_end` can leave overlays stuck on tubes; retry once or toast.
- **`saveHypeState()` + `syncHypeUI(true)` run on every `live_state_update` WS broadcast** — `ledfx_control/hype-drop.js:1055-1062` — Causes unnecessary `localStorage` and DOM churn; diff against previous `serverLiveState` first.
- **`loadLiveState()` migration retries every load until `energyActive` is true** — `ledfx_control/hype-drop.js:1162-1200` — First PATCH also immediately applies stale `localStorage` Master Energy to all virtuals; confirm this one-time upgrade behavior is intended.

*(Remaining upstream-sync polish items are tracked in [docs/fork/UPSTREAM_SYNC.md](docs/fork/UPSTREAM_SYNC.md).)*

## Open (Upstream / Core Codebase)

Remaining open findings from the full-codebase review (`28ad9d51`, excluding items already fixed in `da1af616`):

### High
- **Unsynchronized `Virtual` fallback state** — `ledfx/virtuals.py:515-581,832-835` — `fallback_fire_set()` and `set_fallback()`/`fallback_clear()` run outside `self.lock`, racing with `set_effect(..., fallback=...)`.
- **WASAPI multi-channel loopback fed to 1-channel `Resampler`** — `ledfx/effects/audio.py:801-815,1030-1089` — Loopback leaves `channels=None` (multi-channel) and passes flattened samples to a 1-channel `Resampler`.
- **`PlaylistManager` unsynchronized across `await self._task`** — `ledfx/playlists.py:384-608,677-717` — Concurrent `start()`/`next()`/`prev()` calls can spawn multiple concurrent `_runner` tasks.
- **`LifxDevice` `activate()`/`deactivate()` async race & leaked connections** — `ledfx/devices/lifx.py:375-536,643-678` — `_create_animator()` / `_async_connect()` do not re-check `self._active` after `await`ing I/O.
- **`OpenRGB` leaks TCP connections on `deactivate()` and blocks event loop** — `ledfx/devices/openrgb.py:81-88,122-150` — `OpenRGBClient(...)` blocks the loop, `deactivate()` never closes `openrgb_device`, and `flush()` calls `activate()` synchronously on `AttributeError`.
- **`Nanoleaf` blocks event loop (some requests without timeouts) and activates on `config_updated()`** — `ledfx/devices/nanoleaf.py:75-80,116-147,203-293` — Synchronous `requests.*` and `socket.gethostbyname` run on the event loop; `write_tcp()` doesn't catch `requests.ConnectionError`/`RequestException`.
- **`TwinklySquares` `flush()`/`deactivate()` unlocked race & unhandled exceptions** — `ledfx/devices/twinkly_squares.py:40-68,120-125` — `deactivate()` sets `self.ctrl = None` unlocked and calls `set_mode("movie")` without `try/except`.
- **`MQTT_HASS` never disconnects & duplicates listeners on reconnect** — `ledfx/integrations/mqtt_hass.py:149-225,754-767` — Defines `on_disconnect()` instead of overriding `disconnect()`, never calls `loop_stop()`/`disconnect()`, and appends 6 listeners per reconnect.
- **`MQTT` never stores `self._client` and never disconnects** — `ledfx/integrations/mqtt.py:55,112-121` — Local `client = mqtt.Client()` leaks the paho thread on shutdown.
- **Blocking HTTP download in `NowPlayingService.set_artwork_url()`** — `ledfx/nowplaying/service.py:247,834-894` — Calls synchronous `safe_urlopen()` directly on the calling thread.
- **WinRT `SMTCNowPlayingProvider` callbacks can hit a closed loop** — `ledfx/nowplaying/providers/smtc.py:44-58,97-109` — `stop()` doesn't clear `self._loop`, causing `RuntimeError: Event loop is closed`.
- **`LogWebsocket.handle()` can hang on `await self._sender_task` & races across connections** — `ledfx/api/log.py:28,141-193` — Shared instance across requests; `finally:` awaits `_sender_task` without cancelling it.

### Medium
- **`assets.py` unlocked in-place `.asset_metadata_cache.json` writes & non-atomic Windows rename** — `ledfx/assets.py:119-135,396-401`.
- **`Scenes.create()` collides on generated IDs** — `ledfx/scenes.py:117` *(DummyEffect crash fixed)*.
- **`PlaylistManager._advance_index()` bugs on 1-item playlists, pause timing, and empty `_order` `ZeroDivisionError`** — `ledfx/playlists.py:291,691-717`.
- **`SilenceSceneController` retry loop, `_operation` clobber, and unlocked shared flags** — `ledfx/silence_scene.py:224-234,448-457,616-630`.
- **Missing `OUTPUT_KEYS` / `config_updated()` runtime handling** — `ledfx/devices/adalight.py:41-56`, `openrgb.py:63-65`, `zengge.py:31-43`.
- **Unclipped pixel integer wraparound / channel bleed** — `ledfx/devices/lifx.py:57-99`, `rpi_ws281x.py:129-140`.
- **`Govee.activate()` blocks event loop and `flush()` uses `udp_server` unlocked** — `ledfx/devices/govee.py:114-160`.
- **`SocketSingleton.__init__` mutates `ref_count` outside `_lock`** — `ledfx/devices/utils/socket_singleton.py:26-47`.
- **`Integration.deactivate()` doesn't await `disconnect()`; `MQTT` logs plaintext password; `MQTT`/`MQTT_HASS` miss `rc == 0` and payload guards; `QLC` leaks listeners & fails on `CLOSE` frames** — `ledfx/integrations/__init__.py:55-59`, `mqtt.py:58,64-88`, `mqtt_hass.py:153-500`, `qlc.py:75-85,344-368`.
- **`AlbumArtResolver._resolve` `finally` clobbers newer task; `MusicBrainzArtProvider` unbounded `resp.read()` & per-request `ClientSession`** — `ledfx/nowplaying/album_art/resolver.py:66-85,146-147`, `musicbrainz.py:567-612`.

### Low
- **`ConfigStore.save_now()` / `flush_sync()` increment `_seq` and call `serialise()` unlocked; `replace()` doesn't reset `unreadable`** — `ledfx/configuration/store.py:234-278,344-359`.
- **`SilenceSceneController` synchronous `fsync` on event loop** — `ledfx/silence_scene.py:555-586`.
- **`RPI_WS281X` lacks synchronization between `config_updated()` and `flush()`** — `ledfx/devices/rpi_ws281x.py:78-86`.
- **`MQTT` / `MQTT_HASS` call `username_pw_set("", "")` when `username` defaults to `""`** — `ledfx/integrations/mqtt.py:117-118`, `mqtt_hass.py:764-765`.
