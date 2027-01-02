# BUGS.md

Open bugs and review findings. **Keep this file open-only** — delete fixed items when committing (`git log` is the history). Feature work lives in [ROADMAP.md](ROADMAP.md).

Severity: **H** = high (crash, race, data/state corruption, silent breakage), **M** = medium (real user-visible breakage), **L** = low (edge case / hardening / static checks).

## Open (Fork)

Remaining upstream-sync polish items are tracked in [docs/fork/UPSTREAM_SYNC.md](docs/fork/UPSTREAM_SYNC.md).

### Deferred — DMX
- **DMX device type mismatch (`"dmx"` vs `"dmx_usb"`) breaks DMX isolation** — `ledfx/roles.py:194-203`, `ledfx_control/core.js:1150-1154` — `_device_is_dmx` / `_deviceIsDmx` check `type == "dmx"` while USB-DMX fixtures register as `"dmx_usb"`, so DMX layouts/virtuals without `"dmx"` in ID/name/`scene_tag` can leak into tube role resolution and Whole-Rig setups.
- **`DmxUniverseManager.stop()` does not zero/flush blackout frame on shutdown** — `ledfx/dmx_universe.py:102-107` — `stop()` immediately sets `_stop_event` and closes serial without calling `blackout()` or sending a final zeroed frame, leaving smoke/strobe/fixtures stuck ON on exit.
- **Multi-zone DMX fixtures only zero zone 1 on `deactivate()`** — `ledfx/devices/dmx_usb.py:71-83` — Calls `zero_range(start_address, len(channels))` instead of `len(channels) * pixel_count`, leaving zones `2..N` stuck.
- **DMX Push-mode nudge & swap bugs** — `ledfx_control/dmx.js:865-936`, `ledfx/api/dmx.py:287-291` — Push-right saves fixtures in ascending order so the second fixture's `zero_range()` wipes the first fixture's new channels; Push-left pulls non-colliding downstream devices and collapses gaps; Swap can push multi-channel fixtures past channel 512.
- **Editing a `color` DMX fixture to non-color leaves an orphaned `dmx_usb` device** — `ledfx/api/dmx.py:293-325` — Linked `dmx_usb` device is kept active and continues overwriting channels.
- **DMX spotlight preview hijacks empty tube layouts and stays `idle` in `Real` mode** — `ledfx_control/previews.js:1281-1305,1469-1491`, `ledfx_control/performance.js:394-401` — Empty/short tube layouts (`totalPx <= 32`) trigger DMX spotlight preview, while real DMX layouts subscribe to tube devices in `Real` mode instead of DMX virtuals.
- **`PUT /api/dmx` returns stale `connected`/`error` status, `open_dmx` lacks `serial.flush()`, and DMX tab polls offline** — `ledfx/api/dmx.py:183-191`, `ledfx/dmx_universe.py:78-94,163-168`, `ledfx_control/dmx.js:1423-1431`.
- **Hot-reloading/importing `dmx.json` doesn't sync linked `dmx_usb` devices or zero removed fixtures** — `ledfx/api/config.py:345-347,454-482`.

### Low
- **Pyrefly stale upstream baseline suppressions** — `tools/pyrefly_check.py --error-stale-baseline` — 115 unused upstream suppressions in `pyrefly_errors.json` (plus pre-existing fork typing errors in older modules outside Wave 2).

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
