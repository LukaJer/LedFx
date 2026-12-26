# Audio Startup (`waiting for audio…`) Findings

Investigation into why `/control` frequently shows **`waiting for audio…`** (and a flat header spectrum) after LedFx starts.

## Root Cause

LedFx initializes and runs the audio capture pipeline **lazily**, tied only to active audio-reactive effects rather than WebSocket spectrum subscribers:

1. **No audio instance at boot**: `LedFxCore.__init__` sets `self.audio = None` (`ledfx/core.py`). `AudioAnalysisSource` is only instantiated when an `AudioReactiveEffect.activate()` runs (`ledfx/effects/audio.py`).
2. **Non-audio effects active on boot**: If active virtuals at startup are running non-audio-reactive effects (e.g., `fade`, `gradient`, `tube_twinkle`), have `effect: None`, or belong to paused/disabled layouts, `ledfx.audio` remains `None` after boot.
3. **WebSocket `graph_update` subscription does not wake audio**: When `/control` connects and sends `{type: "subscribe_event", event_type: "graph_update"}` (`ledfx_control/performance.js`), `subscribe_event_handler` (`ledfx/api/websocket.py`) only registers a listener on `self._ledfx.events` — it never creates or activates `self._ledfx.audio`.
4. **5-second auto-deactivation**: Even after audio has been started by an audio-reactive scene, switching all active virtuals to non-audio effects (or pausing them) drops `len(self._callbacks) <= self._subscriber_threshold` in `AudioInputSource.unsubscribe()` (`ledfx/effects/audio.py`), which shuts down the audio stream 5 seconds later — freezing the spectrum, VU meter, BPM, and Breakdown Gate again.

## Secondary Factor (Linux ALSA Contention)

- `config/config.json` currently points at a raw ALSA hardware device (`ALSA: HDA Intel PCH: CX8200 Analog (hw:1,0)`).
- On Linux systems running PipeWire or PulseAudio, opening `hw:1,0` directly can fail with device-busy errors if the sound server holds the device exclusively.
- Selecting the `pipewire`, `pulse`, or `default` input device avoids hardware lock contention.

## Recommended Fix

In `ledfx/api/websocket.py` (`subscribe_event_handler`), when `event_type == Event.GRAPH_UPDATE`:
- Lazily initialize `self._ledfx.audio = AudioAnalysisSource(self._ledfx, self._ledfx.config.audio)` if `self._ledfx.audio is None`.
- Register a lightweight no-op keep-alive callback via `self._ledfx.audio.subscribe(keepalive_cb)`.
- Wrap the returned event disposer so `self._ledfx.audio.unsubscribe(keepalive_cb)` runs automatically when the client unsubscribes or disconnects.

This starts audio immediately when `/control` opens, keeps the spectrum/VU/BPM/Breakdown Gate live across non-audio scenes, and still lets `AudioInputSource` auto-deactivate 5 seconds after `/control` closes and no audio-reactive effects are running.
