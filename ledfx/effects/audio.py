import asyncio
import contextlib
import logging
import math
import queue
import threading
import time
import timeit
from collections import deque
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from functools import cache, cached_property, lru_cache
from typing import Any, ClassVar, Protocol, cast

import aubio
import numpy as np
import samplerate
from numpy.typing import NDArray

_sounddevice_error: Exception | None = None
try:
    import sounddevice as sd
except Exception as err:  # noqa: BLE001
    # sounddevice starts PortAudio when it is imported. Without a PortAudio
    # library, or with one that cannot start (Ubuntu 26.04's fails when no
    # PulseAudio server is running), LedFx runs without local audio input
    # rather than not at all; _load_sounddevice() tries again later.
    sd = None
    _sounddevice_error = err

import ledfx.api.websocket
from ledfx.api.websocket import WEB_AUDIO_CLIENTS, WebAudioStream
from ledfx.audio_inputs import (
    SENDSPIN,
    WEB_AUDIO,
    AudioInput,
    find_again,
    find_input,
    find_same_card,
    find_very_same,
    list_inputs,
    split_name,
)
from ledfx.configuration.fields import (
    RUNTIME_CONTEXT,
    EnumSource,
    register_enum_source,
)
from ledfx.configuration.models import AudioConfig, MelbanksConfig, replace_model
from ledfx.effects import Effect
from ledfx.effects.demand import Demand
from ledfx.effects.math import ExpFilter
from ledfx.effects.melbank import FFT_SIZE, MIC_RATE, Melbanks
from ledfx.events import AudioDeviceChangeEvent, AudioSourceErrorEvent, Event
from ledfx.pipewire_route import is_stalled_when_quiet
from ledfx.sendspin import SENDSPIN_AVAILABLE
from ledfx.sendspin.config import is_always_on as is_sendspin_always_on
from ledfx.stall_watch import SeenInput, StallWatch

# Non-PortAudio host APIs managed by LedFx itself (not watched by StallWatch).
_OWN_HOST_APIS = frozenset({WEB_AUDIO, SENDSPIN})

# Sendspin server configurations discovered or configured
SENDSPIN_SERVERS = {}

# Lost input audio is warned about at most once in this time.
OVERFLOW_WARNING_SECONDS = 60.0

# Seconds of silence (volume at or below min_volume) after which the beat
# tracker starts afresh with the next sound.
TEMPO_RESTART_SILENCE_S = 1.0

# How long the audio stream stays open after its last subscriber leaves, so
# changing an audio effect does not close and reopen the device.
STREAM_IDLE_SECONDS = 5.0

# After this long without a block, the last volume says nothing about now: a web
# audio client can stay connected and send nothing.
VOLUME_VALID_SECONDS = 1.0

_LOGGER = logging.getLogger(__name__)

if _sounddevice_error is not None:
    _LOGGER.warning(
        "Local audio input is unavailable: PortAudio did not start (%s). "
        "Web audio and Sendspin sources still work.",
        _sounddevice_error,
    )


def _load_sounddevice():
    """
    Return the sounddevice module, importing it again if PortAudio failed to
    start before (a sound server may have come up since). None while it still
    cannot start.
    """
    global sd
    if sd is None:
        try:
            import sounddevice
        except Exception as err:  # noqa: BLE001
            _LOGGER.warning("Local audio input is still unavailable: %s", err)
            return None
        sd = sounddevice
        _LOGGER.info("PortAudio started: local audio input is available")
    return sd


def _call_on_loop(
    loop: asyncio.AbstractEventLoop | None, callback: Callable[[], None]
) -> None:
    """Run ``callback`` on ``loop`` (now if already on it, else thread-safely)."""
    if loop is None or loop.is_closed():
        return
    try:
        running = asyncio.get_running_loop()
    except RuntimeError:
        running = None
    if running is loop:
        callback()
    else:
        try:
            loop.call_soon_threadsafe(callback)
        except RuntimeError:
            pass

def _close_stream(stream: object, *, stop: bool = True) -> None:
    """Stop (unless PipeWire is away) and close an audio stream."""
    if stop:
        stop_fn = getattr(stream, "stop", None)
        if callable(stop_fn):
            stop_fn()
    close_fn = getattr(stream, "close", None)
    if callable(close_fn):
        close_fn()


# The shelf's corners in pre_emphasis_filter.
SHELF_ZERO_HZ = 700
SHELF_POLE_HZ = 2000


def pre_emphasis_filter(coeffs_type: str) -> aubio.digital_filter:
    """The filter ahead of the melbanks, which keeps bass, the loudest part of
    most music, from hiding the higher bands.

    matt_mel, scott_mel, and log_bass also scale each band by its width, so
    their narrow low bands read highest and need a stronger cut than the other
    types' do.
    """
    emphasis = aubio.digital_filter(3)
    if coeffs_type in ("matt_mel", "scott_mel", "log_bass"):
        # First-order high-pass: -3 dB at 1972 Hz, 6 dB less per octave below.
        emphasis.set_biquad(0.8268, -1.6536, 0.8268, -1.6536, 0.6536)
    else:
        # First-order shelf: -9 dB in the bass, rising to 0 dB at the top.
        zero = math.exp(-2 * math.pi * SHELF_ZERO_HZ / MIC_RATE)
        pole = math.exp(-2 * math.pi * SHELF_POLE_HZ / MIC_RATE)
        gain = (1 + pole) / (1 + zero)
        emphasis.set_biquad(gain, -gain * zero, 0.0, -pole, 0.0)
    return emphasis

_LOG_EQ_BAND_FREQS = np.log10(
    np.array([60.0, 250.0, 1000.0, 4000.0, 12000.0], dtype=np.float64)
)


def _build_eq_curve(config: AudioConfig) -> NDArray[np.float32] | None:
    """Precompute a zero-latency FFT magnitude gain curve for the 5-band EQ."""
    if not config.eq_enabled:
        return None
    band_dbs = np.array(
        [
            config.eq_low,
            config.eq_low_mid,
            config.eq_mid,
            config.eq_high_mid,
            config.eq_high,
        ],
        dtype=np.float64,
    )
    if not np.any(band_dbs):
        return None
    freqs = np.fft.rfftfreq(config.fft_size, 1.0 / MIC_RATE)
    log_freqs = np.log10(np.maximum(freqs, 20.0))
    db_curve = np.interp(log_freqs, _LOG_EQ_BAND_FREQS, band_dbs)
    return np.power(10.0, db_curve / 20.0).astype(np.float32)


MIN_MIDI = 21
MAX_MIDI = 108


class InputOverflows:
    """Counts the times the input lost audio because LedFx read it too late.

    count_one runs on the audio thread, so it only counts, and now and then
    hands the count to the loop, which writes the warning.
    """

    def __init__(self, loop: asyncio.AbstractEventLoop | None) -> None:
        self._loop = loop
        self._not_warned_about = 0
        self._next_warning_at = time.monotonic()

    def count_one(self) -> None:
        self._not_warned_about += 1
        now = time.monotonic()
        if now < self._next_warning_at:
            return
        if self._loop is not None and not self._loop.is_closed():
            with contextlib.suppress(RuntimeError):
                self._loop.call_soon_threadsafe(self._warn, self._not_warned_about)
        self._not_warned_about = 0
        self._next_warning_at = now + OVERFLOW_WARNING_SECONDS

    @staticmethod
    def _warn(count: int) -> None:
        _LOGGER.warning(
            "LedFx read the audio input too late and lost audio %s time(s), so "
            "it can miss beats and onsets. The computer may be too busy.",
            count,
        )


class AudioInputSource:
    _audio_stream_active = False
    _audio = None
    _stream = None
    _callbacks: ClassVar[list[Callable[[], None]]] = []
    _audioWindowSize = 4
    _processed_audio_sample = None
    # Volume is 0 (silence) to 1. A start of -90 (dB, from before it was
    # scaled) kept the first frame's filtered volume below min_volume.
    _volume = 0.0
    _volume_filter = ExpFilter(0.0, alpha_decay=0.99, alpha_rise=0.99)
    _autogain_env = 0.1
    _breakdown_hold = False
    _subscriber_threshold = 0
    _last_active = None
    _PIPELINE_KEYS: ClassVar[tuple[str, ...]] = ("delay_ms", "sample_rate", "fft_size")
    # Track device by name, not index (indices can change)
    _last_device_name = None
    _device_list_cache = None  # Cache for device list
    _class_lock = threading.Lock()  # Class-level lock for shared state
    _activating = False  # Re-entry guard for activate()
    _volume_measured_at: float | None = None
    _blocks_done: int = 0
    _in_callback: bool = False
    _may_pause: bool = False
    _choices: int = 0
    _portaudio_stream: object | None = None
    _stall_watch: StallWatch | None = None
    # Set when a stream starts; the analysis runs without one when it is None.
    pre_emphasis: aubio.digital_filter | None

    @staticmethod
    def refresh_device_list(stop_stream: bool = True):
        """
        Force sounddevice/PortAudio to rescan audio devices.
        This is necessary because PortAudio caches the device list at initialization.

        If an audio stream is active, it will be gracefully stopped before refreshing.

        Serialized with activate() via _activating guard to prevent
        sd._terminate()/_initialize() from running concurrently with
        open_audio_stream().

        Returns:
            bool: True if an audio stream was active before refresh (and should be reactivated),
                  False otherwise
        """
        # Wait for any in-progress activation to complete before touching
        # PortAudio.  Setting _activating = True also blocks concurrent
        # activate() calls while the refresh is running.
        deadline = time.monotonic() + 10
        while True:
            with AudioInputSource._class_lock:
                if not AudioInputSource._activating:
                    AudioInputSource._activating = True
                    break
            if time.monotonic() > deadline:
                _LOGGER.warning(
                    "Timed out waiting for activation to complete before device list refresh"
                )
                return False
            time.sleep(0.05)

        try:
            # Check if there's an active stream that needs to be stopped
            # Use class lock to safely cache and clear the stream reference
            stream_to_close = None
            with AudioInputSource._class_lock:
                was_active = AudioInputSource._audio_stream_active

                if was_active:
                    _LOGGER.info("Stopping audio stream before device list refresh...")
                    # Cache and clear inside lock (atomic operation)
                    stream_to_close = AudioInputSource._stream
                    AudioInputSource._stream = None
                    AudioInputSource._audio_stream_active = False

            # Close outside lock to avoid deadlock with audio callbacks
            if stream_to_close:
                try:
                    _close_stream(stream_to_close, stop=stop_stream)
                except Exception as e:  # noqa: BLE001
                    _LOGGER.warning("Error closing stream during refresh: %s", e)

            try:
                if sd is None:
                    # Importing sounddevice starts PortAudio, if it can start now
                    _load_sounddevice()
                else:
                    # Force PortAudio to rescan devices by terminating and reinitializing
                    sd._terminate()
                    sd._initialize()
                # Clear the device list cache
                AudioInputSource._device_list_cache = None
                _LOGGER.info("Audio device list refreshed")
            except Exception as e:  # noqa: BLE001
                _LOGGER.warning("Failed to refresh audio device list: %s", e)

            return was_active
        finally:
            with AudioInputSource._class_lock:
                AudioInputSource._activating = False

    def _persist_config(self):
        """
        Sync audio config to central config and persist to disk.
        No-op when _ledfx is not available (e.g. in tests).
        Returns True on success, False on failure or unavailable.
        """
        if not (hasattr(self, "_ledfx") and self._ledfx):
            return False
        try:
            self._ledfx.config.audio = self._config
            self._ledfx.config_store.request_save()
            return True
        except Exception as e:  # noqa: BLE001
            _LOGGER.warning("Failed to persist audio config: %s", e)
            return False

    def _set_config(self, **changes):
        """Swap in a re-validated copy of the (frozen) config with changes.

        Replacing the whole model keeps related fields (device index and name)
        consistent for readers on other threads. No runtime context: these
        values come from the device list itself, so the device hook is skipped.
        """
        self._config = replace_model(self._config, **changes)

    def _update_device_config(self, device_idx):
        """
        Update the runtime-resolved device index without changing preference.

        Args:
            device_idx: The device index to set, or None to clear
        """
        self._set_config(audio_device=device_idx)
        self._persist_config()

    def _persist_active_device_config(self):
        """Persist the active index, upgrading name-less legacy configs once."""
        with AudioInputSource._class_lock:
            current_name = AudioInputSource._last_device_name
            current_idx = AudioInputSource._last_active

        if not current_name or current_idx is None:
            return

        changes: dict[str, object] = {"audio_device": current_idx}
        if not self._config.audio_device_name:
            changes["audio_device_name"] = current_name
            changes["audio_device_id"] = self.input_id(current_idx)
        elif (
            self._config.audio_device_name == current_name
            and not self._config.audio_device_id
        ):
            changes["audio_device_id"] = self.input_id(current_idx)

        if any(getattr(self._config, key) != value for key, value in changes.items()):
            self._set_config(**changes)
            if self._persist_config():
                _LOGGER.info(
                    "Persisted active audio index %s (device '%s')",
                    current_idx,
                    current_name,
                )

    def _pipewire_is_away(self) -> bool:
        fn = getattr(self._ledfx, "pipewire_is_away", None)
        return bool(fn()) if callable(fn) else False

    def _wants_stream(self) -> bool:
        """Whether any effect/listener or Sendspin always-on wants audio."""
        with self.lock:
            has_subscribers = len(self._callbacks) > self._subscriber_threshold
        return has_subscribers or self._should_always_keep_active()

    def handle_device_list_change(self):
        """
        Handle audio device list changes with automatic stream recovery.

        This method encapsulates the full lifecycle:
        1. Stop active stream and refresh device list
        2. Find previously active device by stable id / name (indices may have shifted)
        3. Update config with new device index (and id if an ALSA card's ordinal shifted)
        4. Reactivate stream when it was active or something is listening
        """
        chosen_before = self._find_chosen(self._config.audio_device_name)
        # Stop any active stream and refresh the device list.
        # Skip stream.stop() if PipeWire is away so PortAudio cannot hang.
        was_active = self.refresh_device_list(
            stop_stream=not self._pipewire_is_away()
        )
        self._portaudio_stream = None
        self._volume_measured_at = None

        # The preferred name wins over the last active name, which may belong
        # to a temporary fallback used while that preference was unavailable.
        with AudioInputSource._class_lock:
            last_device_name = AudioInputSource._last_device_name
            last_device_idx = AudioInputSource._last_active
        preferred_name = self._config.audio_device_name or last_device_name

        if not preferred_name:
            # No device was chosen or opened before (e.g., LedFx booted while
            # PipeWire was down or with no audio device attached). Reset any
            # stale index and open the default device if something is listening.
            self._update_device_config(None)
            if was_active or self._wants_stream():
                try:
                    _LOGGER.info(
                        "Opening default audio stream after device list refresh"
                    )
                    self.activate()
                except Exception as e:  # noqa: BLE001
                    _LOGGER.error(
                        "Failed to open audio stream after device change: %s", e
                    )
            return

        _LOGGER.info(
            "Attempting to recover audio device '%s' (was at index %s)",
            preferred_name,
            last_device_idx,
        )
        found_input: AudioInput | None = None
        if chosen_before is not None:
            found_input = find_same_card(self.inputs(), chosen_before)
        if found_input is None:
            found_input = self._find_chosen(preferred_name)
        found_idx = -1 if found_input is None else found_input.index

        if found_idx == -1:
            # For Sendspin virtual devices, never silently switch to a real
            # audio device — they may simply be temporarily unreachable rather
            # than permanently removed.  Notify the frontend instead.
            if preferred_name.startswith("SENDSPIN:"):
                _LOGGER.warning(
                    "Sendspin audio device '%s' not found after device list "
                    "change. Not falling back to default audio device.",
                    preferred_name,
                )

                self._ledfx.events.fire_event(
                    AudioSourceErrorEvent(
                        error_type="sendspin_device_not_found",
                        message=(
                            f"Sendspin audio source "
                            f"'{preferred_name[len('SENDSPIN:') :].strip()}' "
                            "is no longer available. Check your Sendspin server "
                            "or select a different audio source."
                        ),
                        device_name=preferred_name,
                    )
                )
                return

            _LOGGER.warning(
                "Previously active device '%s' no longer available after device list change. "
                "Will use default device.",
                preferred_name,
            )
            # Use default device logic (prefers loopback of default output, then default input)
            fallback_idx = AudioInputSource.default_device_index()
            if fallback_idx is not None:
                _LOGGER.info("Using fallback device at index %s", fallback_idx)
                self._update_device_config(fallback_idx)
            else:
                # Keep the preferred name even when no device is currently usable.
                _LOGGER.warning("No fallback device available")
                self._update_device_config(None)
        else:
            current_config_idx = self._config.audio_device
            if found_idx != current_config_idx:
                _LOGGER.info(
                    "Device list changed: '%s' moved from index %s to %s",
                    preferred_name,
                    current_config_idx,
                    found_idx,
                )
            else:
                _LOGGER.info(
                    "Device list changed: '%s' still at index %s",
                    preferred_name,
                    found_idx,
                )

            changes: dict[str, object] = {"audio_device": found_idx}
            if (
                found_input is not None
                and self._config.audio_device_name
                and self._config.audio_device_id != found_input.id
            ):
                changes["audio_device_id"] = found_input.id
            self._set_config(**changes)
            self._persist_config()

        # Refresh closes an active stream; also open if a subscriber arrived
        # while no device was available (e.g., late plug-in after boot).
        if was_active or self._wants_stream():
            try:
                _LOGGER.info("Reactivating audio stream after device list refresh")
                self.activate()
            except Exception as e:  # noqa: BLE001
                _LOGGER.error(
                    "Failed to reactivate audio stream after device change: %s", e
                )

    @staticmethod
    def device_index_validator(val):
        """
        Validates device index in case the saved setting is no longer valid.
        Accepts None (schema default) and resolves to the default device.
        """
        valid = AudioInputSource.valid_device_indexes()
        _LOGGER.debug(
            "device_index_validator: val=%s valid_indexes=%s",
            val,
            valid,
        )
        if val is not None and val in valid:
            _LOGGER.debug("device_index_validator: accepted %s as-is", val)
            return val
        else:
            default = AudioInputSource.default_device_index()
            _LOGGER.warning(
                "device_index_validator: val=%s not in valid indexes — "
                "falling back to default %s",
                val,
                default,
            )
            return default

    @staticmethod
    def valid_device_indexes():
        """
        A list of integers corresponding to valid input devices
        """
        return tuple(AudioInputSource.input_devices().keys())

    @staticmethod
    def audio_input_device_exists():
        """
        Returns True if there are valid input devices
        """
        return len(AudioInputSource.valid_device_indexes()) > 0

    @staticmethod
    def default_device_index():
        """
        Finds the WASAPI loopback device index of the default output device if it exists
        If it does not exist, return the default input device index
        Returns:
            integer: the sounddevice device index to use for audio input
        """
        if sd is None:
            # No PortAudio: no loopback or system default to prefer, so the
            # first valid (web audio or Sendspin) device below is the default
            device_list = AudioInputSource.query_devices()
            default_output_device_idx = default_input_device_idx = -1
        else:
            device_list = sd.query_devices()
            default_output_device_idx = sd.default.device["output"]
            default_input_device_idx = sd.default.device["input"]
        if len(device_list) == 0 or default_output_device_idx == -1:
            _LOGGER.warning("No audio output devices found.")
        else:
            default_output_device_name = device_list[default_output_device_idx]["name"]

            # We need to run over the device list looking for the target devices name
            _LOGGER.debug(
                "Looking for audio loopback device for default output device at index %s: %s",
                default_output_device_idx,
                default_output_device_name,
            )
            for device_index, device in enumerate(device_list):
                # sometimes the audio device name string is truncated, so we need to match what we have and Loopback but otherwise be sloppy
                if (
                    default_output_device_name in device["name"]
                    and "[Loopback]" in device["name"]
                ):
                    # Return the loopback device index
                    _LOGGER.debug(
                        "Found audio loopback device for default output device at index %s: %s",
                        device_index,
                        device["name"],
                    )
                    return device_index

        # The default input device index is not always valid (i.e no default input devices)
        valid_device_indexes = AudioInputSource.valid_device_indexes()
        if len(valid_device_indexes) == 0:
            _LOGGER.warning(
                "No valid audio input devices found. Unable to use audio reactive effects."
            )
            return None
        else:
            if default_input_device_idx in valid_device_indexes:
                _LOGGER.debug(
                    "No audio loopback device found for default output device. Using default input device at index %s: %s",
                    default_input_device_idx,
                    device_list[default_input_device_idx]["name"],
                )
                return default_input_device_idx
            else:
                # Return the first valid input device index if we can't find a valid default input device
                if len(valid_device_indexes) > 0:
                    first_valid_idx = next(iter(valid_device_indexes))
                    _LOGGER.debug(
                        "No valid default audio input device found. Using first valid input device at index %s: %s",
                        first_valid_idx,
                        device_list[first_valid_idx]["name"],
                    )
                    return first_valid_idx

    @staticmethod
    def query_hostapis():
        # sounddevice is untyped: keep its results as loosely typed as before
        # pyrefly: ignore[explicit-any]
        portaudio_apis: Any = sd.query_hostapis() if sd is not None else ()
        apis = portaudio_apis + ({"name": "WEB AUDIO"},)
        if SENDSPIN_AVAILABLE:
            apis = apis + ({"name": "SENDSPIN"},)
        return apis

    @staticmethod
    def query_devices():
        hostapis = AudioInputSource.query_hostapis()
        web_audio_idx = next(
            i for i, h in enumerate(hostapis) if h["name"] == "WEB AUDIO"
        )
        # sounddevice is untyped: keep its results as loosely typed as before
        # pyrefly: ignore[explicit-any]
        portaudio_devices: Any = sd.query_devices() if sd is not None else ()
        devices = portaudio_devices + tuple(
            {
                "hostapi": web_audio_idx,
                "name": f"{client}",
                "max_input_channels": 1,
                "client": client,
            }
            for client in WEB_AUDIO_CLIENTS
        )
        if SENDSPIN_AVAILABLE:
            sendspin_idx = next(
                i for i, h in enumerate(hostapis) if h["name"] == "SENDSPIN"
            )
            sendspin_devices = tuple(
                {
                    "hostapi": sendspin_idx,
                    "name": name,
                    "max_input_channels": 1,
                    "sendspin_config": config,
                }
                for name, config in SENDSPIN_SERVERS.items()
            )
            devices = devices + sendspin_devices
        return devices

    @staticmethod
    def input_devices():
        hostapis = AudioInputSource.query_hostapis()
        devices = AudioInputSource.query_devices()
        return {
            idx: f"{hostapis[device['hostapi']]['name']}: {device['name']}"
            for idx, device in enumerate(devices)
            if (
                device["max_input_channels"] > 0
                and "asio" not in device["name"].lower()
            )
        }

    @staticmethod
    def get_index_name(index):
        devices = AudioInputSource.input_devices()
        return devices.get(index, "")

    @staticmethod
    def inputs() -> tuple[AudioInput, ...]:
        """All currently listed audio inputs with stable ids."""
        return list_inputs(AudioInputSource.input_devices())

    @staticmethod
    def input_id(index: int | None) -> str | None:
        """Stable id of the input currently at ``index``, or None."""
        if index is None:
            return None
        for audio_input in AudioInputSource.inputs():
            if audio_input.index == index:
                return audio_input.id
        return None

    @staticmethod
    def find_stored_input(
        full_name: str, id: str | None, index: int | None
    ) -> AudioInput | None:
        """The input stored with this name, id and index, if it is there
        (find_input), or else one whose name contains the stored one: a host
        API can cut names short."""
        if not full_name:
            return None
        inputs = AudioInputSource.inputs()
        found = find_input(inputs, full_name, id, index)
        if found is not None:
            return found
        partial_index = AudioInputSource.get_device_index_by_name(full_name)
        for audio_input in inputs:
            if audio_input.index == partial_index:
                return audio_input
        return None

    def _find_chosen(self, full_name: str) -> AudioInput | None:
        """The input with this name, if it is there now. The stored id tells
        inputs with the same name apart."""
        return self.find_stored_input(
            full_name, self._config.audio_device_id, self._config.audio_device
        )

    def _index_of_chosen(self, full_name: str) -> int:
        """The index the input with this name has now, or -1."""
        found = self._find_chosen(full_name)
        return -1 if found is None else found.index

    def __init__(self, ledfx, config):
        self._ledfx = ledfx
        self.lock = threading.Lock()
        self._audio_hop_cond = threading.Condition()
        self._audio_hop_seq = 0
        # When the last block was measured (time.monotonic).
        self._volume_measured_at: float | None = None
        # We must not inherit legacy _callbacks from prior instances
        self._callbacks = []
        self._input_overflows = InputOverflows(getattr(ledfx, "loop", None))
        # The callbacks that failed on the last block.
        self._failing_callbacks: set[Callable[[], None]] = set()
        self._eq_curve: NDArray[np.float32] | None = None
        self._autogain_env = 0.1
        self._auto_scale = 1.0
        self._breakdown_hold: bool = False
        # The stream's deferred stop, armed on the loop when its last subscriber
        # leaves (_arm_idle_stop). Replaces threading.Timer so exit is prompt.
        self._idle_stop: asyncio.TimerHandle | None = None
        self._idle_gen: int = 0
        # Stall-watch state for PortAudio streams (see ledfx/stall_watch.py).
        self._blocks_done: int = 0
        self._in_callback: bool = False
        self._may_pause: bool = False
        self._choices: int = 0
        self._portaudio_stream: object | None = None
        loop = getattr(ledfx, "loop", None)
        self._stall_watch: StallWatch | None = (
            StallWatch(loop, self._see_input, self._reopen_after_a_stall)
            if loop is not None
            else None
        )
        self.update_config(config)
        self._ledfx.events.add_listener(self._on_shutdown, Event.LEDFX_SHUTDOWN)

    def _resolve_device_from_name(self):
        """
        Resolve the audio device by stable id and name from config.
        Called at startup/config-update to handle index drift across restarts.

        Resolution order:
        1. No name stored (legacy config) — use index as-is
        2. The stored input (find_stored_input) — update the index if it moved
        3. Not found — fall through to existing index/default logic
        """
        saved_name = self._config.audio_device_name
        saved_idx = self._config.audio_device

        if not saved_name:
            # No name stored (legacy config or first run) — use index as-is
            return

        found_idx = self._index_of_chosen(saved_name)
        if found_idx != -1 and not self._config.audio_device_id:
            # A config from before stable ids. Backfill it on next change.
            self._set_config(audio_device_id=self.input_id(found_idx))

        if found_idx == saved_idx:
            _LOGGER.debug(
                "Audio device '%s' confirmed at index %s",
                saved_name,
                saved_idx,
            )
            return

        if found_idx != -1:
            _LOGGER.info(
                "Audio device '%s' moved from index %s to %s (enumeration changed)",
                saved_name,
                saved_idx,
                found_idx,
            )
            self._set_config(audio_device=found_idx)
            # Persist the corrected index
            self._persist_config()
            return

        # Device not found by name at all. Keep the preference and use a
        # temporary runtime index until it becomes available again.
        # For Sendspin virtual devices: do NOT fall back to a real audio device.
        # Silently switching to a microphone/loopback when the user intended
        # Sendspin is confusing and hard to diagnose.  Report the error and
        # leave the config unchanged so the user can fix it.
        if saved_name.startswith("SENDSPIN:"):
            _LOGGER.warning(
                "Sendspin audio device '%s' not found in current device list "
                "(server may be removed or SENDSPIN_SERVERS not yet loaded). "
                "Not falling back to default audio device.",
                saved_name,
            )

            self._ledfx.events.fire_event(
                AudioSourceErrorEvent(
                    error_type="sendspin_device_not_found",
                    message=(
                        f"Sendspin audio source '{saved_name[len('SENDSPIN:') :].strip()}' "
                        "not found. Check your Sendspin server configuration or "
                        "select a different audio source."
                    ),
                    device_name=saved_name,
                )
            )
            return

        # Do not discard the preferred name or persist the fallback as identity.
        default_idx = self.default_device_index()
        _LOGGER.warning(
            "Saved audio device '%s' not found in current device list. "
            "Using temporary default device (index %s).",
            saved_name,
            default_idx,
        )
        self._set_config(audio_device=default_idx)
        self._persist_config()

    def update_config(self, config):
        """Deactivate the audio, update the config, then reactivate"""
        explicit_index_change = (
            hasattr(self, "_config")
            and "audio_device" in config
            and "audio_device_name" not in config
            and config["audio_device"] != self._config.audio_device
        )
        # Merge the incoming (possibly partial) update over the existing config
        # before validation. Without this, a partial update such as
        # {"delay_ms": N} re-validates a bare dict and the schema injects
        # defaults for every absent key (audio_device -> the default device,
        # audio_device_name -> ""), silently resetting the active device. The
        # name-based restore below cannot recover it because the name has
        # already been cleared.
        if hasattr(self, "_config"):
            config = {**self._config.model_dump(), **config}
            if explicit_index_change:
                config["audio_device_name"] = self.input_devices().get(
                    config["audio_device"], ""
                )
                config["audio_device_id"] = self.input_id(
                    config["audio_device"]
                )
        new_config = AudioConfig.model_validate(config, context=RUNTIME_CONTEXT)

        device_changing = False
        pipeline_changing = False
        # work out if it is new. during first start, there will be no self._config
        if hasattr(self, "_config"):
            old_config = self._config
            # Pipeline-affecting keys require rebuilding internal audio objects even when the audio stream should stay active.
            pipeline_changing = any(
                getattr(old_config, k) != getattr(new_config, k)
                for k in self._PIPELINE_KEYS
            )

            if (
                old_config.audio_device != new_config.audio_device
                or old_config.audio_device_name != new_config.audio_device_name
                or old_config.audio_device_id != new_config.audio_device_id
            ):
                device_changing = True
                self._choices += 1
        else:
            old_config = None

        was_active = AudioInputSource._audio_stream_active
        if was_active and (device_changing or pipeline_changing):
            self.deactivate()

        try:
            self._config = new_config
            if (
                old_config is not None
                and not getattr(old_config, "autogain", False)
                and getattr(new_config, "autogain", False)
            ):
                self._autogain_env = 0.1
                self._auto_scale = 1.0
                self._breakdown_hold = False
            self._eq_curve = _build_eq_curve(self._config)
            if pipeline_changing:
                self._on_pipeline_config_updated(old_config)
            # Resolve device by name if available (handles index drift across restarts)
            self._resolve_device_from_name()

            # cache up last active and lets see if it changes
            # Read _last_active with class lock protection
            with AudioInputSource._class_lock:
                last_active = AudioInputSource._last_active

            # Activate outside the lock to avoid deadlock
            if (
                len(self._callbacks) > self._subscriber_threshold
                or self._should_always_keep_active()
            ) and not AudioInputSource._audio_stream_active:
                self.activate()
        except Exception:
            if old_config is not None:
                self._config = old_config
                self._eq_curve = _build_eq_curve(old_config)
                if pipeline_changing:
                    self._on_pipeline_config_updated(new_config)
                if was_active and not AudioInputSource._audio_stream_active:
                    try:
                        self.activate()
                    except Exception:
                        _LOGGER.exception(
                            "Failed to reactivate audio stream during config rollback"
                        )
            raise

        # Check if device changed and fire event if needed
        with AudioInputSource._class_lock:
            if last_active != AudioInputSource._last_active:
                self._ledfx.events.fire_event(
                    AudioDeviceChangeEvent(
                        self.get_index_name(self._config.audio_device)
                    )
                )

        # Shared, not copied: AudioConfig is frozen.
        self._ledfx.config.audio = self._config

    def _on_pipeline_config_updated(
        self, old_config: AudioConfig | None
    ) -> None:
        """Hook invoked after pipeline-affecting config changes, before reactivation."""

    def activate(
        self, *, only_chosen: bool = False, list_again: bool = False
    ):
        # Re-entry guard - must be atomic with _class_lock so concurrent
        # callers cannot both pass the check before either sets the flag.
        with AudioInputSource._class_lock:
            if AudioInputSource._activating:
                _LOGGER.warning("activate() re-entry blocked")
                return
            AudioInputSource._activating = True
        try:
            self._activate_inner(
                only_chosen=only_chosen, list_again=list_again
            )
        finally:
            with AudioInputSource._class_lock:
                AudioInputSource._activating = False

    def _activate_inner(
        self, *, only_chosen: bool = False, list_again: bool = False
    ):

        portaudio_was_down = self._audio is None
        if self._audio is None:
            # None while PortAudio cannot start: only web audio and Sendspin
            # devices are listed then, so no PortAudio stream is opened.
            self._audio = _load_sounddevice()
        elif list_again and sd is not None:
            try:
                sd._terminate()
                sd._initialize()
            except Exception as err:  # noqa: BLE001
                _LOGGER.warning("PortAudio reinit failed: %s", err)
        # PortAudio's devices are listed first, so if it has just started,
        # every saved index may now point at a different device.
        portaudio_started = portaudio_was_down and self._audio is not None

        # Enumerate all of the input devices and find the one matching the
        # configured host api and device name
        input_devices = self.query_devices()

        hostapis = self.query_hostapis()
        valid_device_indexes = self.valid_device_indexes()
        if not valid_device_indexes:
            # There are no valid audio input devices, so we can't activate the audio source.
            # We should never get here, as we check for devices on start-up.
            # This likely just captures if a device is removed after start-up.
            _LOGGER.warning(
                "Audio input device not found. Unable to activate audio source. Deactivating."
            )
            self.deactivate()
            return
        _LOGGER.debug("********************************************")
        _LOGGER.debug("Valid audio input devices:")
        for index in valid_device_indexes:
            hostapi_name = hostapis[input_devices[index]["hostapi"]]["name"]
            device_name = input_devices[index]["name"]
            input_channels = input_devices[index]["max_input_channels"]
            _LOGGER.debug(
                "  [%s] %s: %s (channels: %s)",
                index,
                hostapi_name,
                device_name,
                input_channels,
            )
        _LOGGER.debug("********************************************")
        device_idx = self._config.audio_device
        _LOGGER.info(
            "_activate_inner: configured audio_device=%s "
            "audio_device_name=%r valid_indexes=%s",
            device_idx,
            self._config.audio_device_name,
            valid_device_indexes,
        )

        configured_name = self._config.audio_device_name
        if configured_name.startswith("SENDSPIN:"):
            sendspin_idx = self._index_of_chosen(configured_name)
            device_idx = sendspin_idx if sendspin_idx != -1 else None
        elif configured_name and (
            portaudio_started
            or list_again
            or only_chosen
            or configured_name.startswith("WEB AUDIO:")
        ):
            # Web audio devices follow PortAudio's in the list, and any saved
            # index moves when PortAudio starts/restarts: go by stable id/name.
            named_idx = self._index_of_chosen(configured_name)
            if named_idx != -1:
                device_idx = named_idx
            elif only_chosen:
                device_idx = None

        if device_idx not in valid_device_indexes:
            if only_chosen:
                self.deactivate()
                return
            # For Sendspin virtual devices, never fall back to a real audio
            # device — notify the frontend so the user can take action.
            if configured_name.startswith("SENDSPIN:"):
                _LOGGER.warning(
                    "Sendspin audio device '%s' (index %s) is not available. "
                    "Not falling back to default audio device.",
                    configured_name,
                    device_idx,
                )

                self._ledfx.events.fire_event(
                    AudioSourceErrorEvent(
                        error_type="sendspin_device_unavailable",
                        message=(
                            f"Sendspin audio source '{configured_name[len('SENDSPIN:') :].strip()}' "
                            "is not available. Check your Sendspin server configuration "
                            "or select a different audio source."
                        ),
                        device_name=configured_name,
                    )
                )
                return

            # Configured device is invalid — resolve the default now
            default_device = self.default_device_index()
            if device_idx is not None and device_idx > max(valid_device_indexes):
                _LOGGER.warning(
                    "Audio device index %s out of range (max valid: %s). "
                    "Falling back to default device index %s",
                    device_idx,
                    max(valid_device_indexes),
                    default_device,
                )
            else:
                # Get device name safely (input_devices is a tuple, not dict)
                try:
                    device_name = input_devices[device_idx].get(
                        "name", f"index {device_idx}"
                    )
                except (IndexError, KeyError, TypeError):
                    device_name = f"index {device_idx}"
                _LOGGER.warning(
                    "Audio device [%s] '%s' not in valid devices. "
                    "Falling back to default device index %s",
                    device_idx,
                    device_name,
                    default_device,
                )
            device_idx = default_device

        chosen_input: AudioInput | None = None
        for candidate in self.inputs():
            if candidate.index == device_idx:
                chosen_input = candidate
                break

        self.pre_emphasis = pre_emphasis_filter(
            self._ledfx.config.melbanks.coeffs_type
        )

        freq_domain_length = (self._config.fft_size // 2) + 1

        self._raw_audio_sample = np.zeros(
            MIC_RATE // self._config.sample_rate,
            dtype=np.float32,
        )

        # Setup the phase vocoder to perform a windowed FFT
        self._phase_vocoder = aubio.pvoc(
            self._config.fft_size,
            MIC_RATE // self._config.sample_rate,
        )
        self._frequency_domain_null = aubio.cvec(self._config.fft_size)
        self._frequency_domain = self._frequency_domain_null
        self._frequency_domain_x = np.linspace(
            0,
            MIC_RATE,
            freq_domain_length,
        )

        samples_to_delay = int(0.001 * self._config.delay_ms * self._config.sample_rate)
        if samples_to_delay:
            self.delay_queue = queue.Queue(maxsize=samples_to_delay)
        else:
            self.delay_queue = None

        def update_device_tracking(device_idx):
            """
            Update class-level tracking of active device index and name.
            Thread-safe with class lock protection.
            """
            with AudioInputSource._class_lock:
                AudioInputSource._last_active = device_idx
                device_name = input_devices[device_idx].get("name", None)
                AudioInputSource._last_device_name = (
                    f"{hostapis[input_devices[device_idx]['hostapi']]['name']}: {device_name}"
                    if device_name
                    else None
                )

        def open_audio_stream(device_idx):
            """
            Opens an audio stream for the specified input device.
            """
            device = input_devices[device_idx]
            hostapi_name = hostapis[device["hostapi"]]["name"]
            device_name = device.get("name", "")
            is_loopback = (
                hostapi_name == "Windows WASAPI" and "Loopback" in device_name
            )
            channels = None
            if is_loopback:
                _LOGGER.info(
                    "Loopback device detected: %s with %s channels",
                    device_name,
                    device["max_input_channels"],
                )
            else:
                # if are not a windows loopback device, we will downmix to mono
                # issue seen with poor audio behaviour on Mac and Linux
                # this is similar to the long standing prior implementation
                channels = 1

            is_portaudio = False
            if hostapi_name == "WEB AUDIO":
                ledfx.api.websocket.ACTIVE_AUDIO_STREAM = AudioInputSource._stream = (
                    WebAudioStream(device["client"], self._audio_sample_callback)
                )
            elif SENDSPIN_AVAILABLE and hostapi_name == "SENDSPIN":
                from ledfx.sendspin.stream import SendspinAudioStream

                _LOGGER.debug(
                    "Opening SendspinAudioStream for '%s'",
                    device_name,
                )
                AudioInputSource._stream = SendspinAudioStream(
                    device["sendspin_config"],
                    self._audio_sample_callback,
                    instance_id=self._ledfx.config.instance_id,
                    ledfx=self._ledfx,
                )
            else:
                is_portaudio = True
                AudioInputSource._stream = self._audio.InputStream(
                    samplerate=int(device["default_samplerate"]),
                    device=device_idx,
                    callback=self._audio_sample_callback,
                    dtype=np.float32,
                    latency="low",
                    blocksize=int(
                        device["default_samplerate"] / self._config.sample_rate
                    ),
                    # only pass channels if we set it to something other than None
                    **({"channels": channels} if channels is not None else {}),
                )

            try:
                # Flat to 13 kHz. sinc_fastest falls off from 11 kHz, which costs
                # the high melbank's top band more than half its level. sinc_best
                # would hold the sound back 5 ms; this one holds it back 1.5 ms.
                self.resampler = samplerate.Resampler("sinc_medium", channels=1)

                _LOGGER.info(
                    "Audio source opened: %s: %s",
                    hostapi_name,
                    device.get("name", device.get("client")),
                )

                AudioInputSource._stream.start()
            except Exception:
                stream = AudioInputSource._stream
                AudioInputSource._stream = None
                if stream is not None:
                    try:
                        stream.close()
                    except Exception as close_err:  # noqa: BLE001
                        _LOGGER.debug("Failed closing failed audio stream: %s", close_err)
                raise
            with AudioInputSource._class_lock:
                AudioInputSource._audio_stream_active = True
                opened_stream = AudioInputSource._stream
            self._autogain_env = 0.1
            self._auto_scale = 1.0
            self._breakdown_hold = False
            self._volume_measured_at = None
            if is_portaudio:
                self._portaudio_stream = opened_stream
                self._may_pause = is_loopback or not is_stalled_when_quiet(
                    hostapi_name, device_name
                )
                _call_on_loop(
                    getattr(self._ledfx, "loop", None),
                    self._start_stall_watch,
                )
            else:
                self._portaudio_stream = None
                _call_on_loop(
                    getattr(self._ledfx, "loop", None),
                    self._stop_stall_watch,
                )

        def restart_and_list_again() -> bool:
            """Restart PortAudio (clears poisoned state from WDM-KS devices)
            and re-read the device list so indexes stay accurate."""
            nonlocal input_devices, hostapis
            if getattr(self._ledfx, "stopping", False):
                return False
            self.deactivate()
            if sd is None:
                return False
            try:
                sd._terminate()
                sd._initialize()
            except Exception as reinit_err:  # noqa: BLE001
                _LOGGER.warning("PortAudio reinit failed: %s", reinit_err)
                return False
            input_devices = self.query_devices()
            hostapis = self.query_hostapis()
            return True

        def try_open_device(dev_idx: int | None) -> bool:
            """Open an audio device, if there is one. Returns whether it
            opened."""
            if dev_idx is None or dev_idx < 0 or dev_idx >= len(input_devices):
                return False
            try:
                open_audio_stream(dev_idx)
                update_device_tracking(dev_idx)
                return True
            except (getattr(sd, "PortAudioError", OSError), OSError) as err:
                _LOGGER.warning("Audio device [%s] failed: %s", dev_idx, err)
                return False

        # Audio device startup sequence:
        # PortAudio's internal state may be poisoned at startup
        # (e.g. WDM-KS devices interfere during initial enumeration).
        # Recovery: try configured → reinit + re-find + retry → reinit + fallback
        if try_open_device(device_idx):
            self._persist_active_device_config()
            return

        _LOGGER.info("Reinitializing PortAudio and retrying device [%s]...", device_idx)
        if restart_and_list_again():
            retry_idx = device_idx
            if chosen_input is not None:
                refound = (
                    find_very_same(self.inputs(), chosen_input)
                    if only_chosen
                    else find_again(self.inputs(), chosen_input)
                )
                retry_idx = None if refound is None else refound.index
            if try_open_device(retry_idx):
                _LOGGER.info(
                    "Audio device [%s] opened successfully after PortAudio reinit.",
                    retry_idx,
                )
                self._persist_active_device_config()
                return

        if not only_chosen and restart_and_list_again():
            fallback_device = self.default_device_index()
            _LOGGER.info("Falling back to default device [%s]...", fallback_device)
            if try_open_device(fallback_device):
                self._persist_active_device_config()
                return

        _LOGGER.warning(
            "All audio devices failed - please retry or select a different device."
        )
        self.deactivate()

    def deactivate(self):
        # Stop the stream outside the lock to avoid deadlock with audio callback
        # The audio callback thread may be waiting to complete, and if it needs
        # any locks, holding the lock while calling stop() creates a circular wait
        stream_to_close = None
        with AudioInputSource._class_lock:
            if AudioInputSource._stream:
                stream_to_close = AudioInputSource._stream
                AudioInputSource._stream = None
            AudioInputSource._audio_stream_active = False
        self._portaudio_stream = None
        self._volume_measured_at = None

        # Stop/close outside the lock; skip stop() if PipeWire is away so
        # PortAudio cannot hang or leak memory on a dead server connection.
        if stream_to_close:
            try:
                _close_stream(
                    stream_to_close, stop=not self._pipewire_is_away()
                )
            except Exception as err:  # noqa: BLE001
                _LOGGER.warning("Error closing audio stream: %s", err)
            _LOGGER.info("Audio source closed.")

    def _should_always_keep_active(self):
        """Check if the current audio source should stay active regardless of subscribers."""
        sendspin_always_on = self._ledfx.config.sendspin_always_on
        if not sendspin_always_on:
            return False

        configured_name = (
            self._config.audio_device_name if hasattr(self, "_config") else ""
        )
        if isinstance(configured_name, str) and configured_name.startswith("SENDSPIN:"):
            return True

        device_idx = self._config.audio_device if hasattr(self, "_config") else None
        result = is_sendspin_always_on(
            device_idx,
            self.query_devices,
            self.query_hostapis,
        )
        return result

    def subscribe(self, callback):
        """Registers a callback with the input source. A stop armed when the
        last subscriber left is cancelled, on the loop."""
        with self.lock:
            self._callbacks.append(callback)
            self._idle_gen += 1
            should_activate = (
                len(self._callbacks) > 0 and not AudioInputSource._audio_stream_active
            )
        if should_activate:
            self.activate()
        _call_on_loop(
            getattr(self._ledfx, "loop", None), self._cancel_idle_stop_if_active
        )

    def unsubscribe(self, callback):
        """Unregisters a callback with the input source. Safe from any
        thread: a render thread lets go of a transition's old effect. The
        loop then arms the stream's stop, if nothing else listens."""
        with self.lock:
            if callback in self._callbacks:
                self._callbacks.remove(callback)
            self._failing_callbacks.discard(callback)
            self._idle_gen += 1
        _call_on_loop(getattr(self._ledfx, "loop", None), self._arm_idle_stop)

    def _is_idle(self) -> bool:
        """Whether the stream is open with no subscriber but the analysis."""
        return (
            len(self._callbacks) <= self._subscriber_threshold
            and AudioInputSource._audio_stream_active
        )

    def _arm_idle_stop(self) -> None:
        """Loop only. If the stream is idle, stop it STREAM_IDLE_SECONDS from
        now, or at once while LedFx is stopping. Replaces a stop already
        armed."""
        self._cancel_idle_stop()
        with self.lock:
            if not self._is_idle():
                return
            idle_gen = self._idle_gen
        if getattr(self._ledfx, "stopping", False):
            self._stop_if_idle(idle_gen)
        else:
            loop = getattr(self._ledfx, "loop", None)
            if loop is not None and not loop.is_closed():
                self._idle_stop = loop.call_later(
                    STREAM_IDLE_SECONDS, self._stop_if_idle, idle_gen
                )

    def _cancel_idle_stop(self) -> None:
        """Loop only."""
        if self._idle_stop is not None:
            self._idle_stop.cancel()
            self._idle_stop = None

    def _cancel_idle_stop_if_active(self) -> None:
        """Loop only. Cancel any armed idle stop only if subscribers remain."""
        with self.lock:
            if self._is_idle():
                return
        self._cancel_idle_stop()

    def _stop_if_idle(self, idle_gen: int) -> None:
        """Loop only. Hands check_and_deactivate to the executor, for the
        idle period the stop was armed in: closing a stream blocks."""
        self._idle_stop = None
        loop = getattr(self._ledfx, "loop", None)
        executor = getattr(self._ledfx, "thread_executor", None)
        if loop is not None and not loop.is_closed():
            try:
                loop.run_in_executor(executor, self._stop_if_still_idle, idle_gen)
            except RuntimeError:
                # Executor already shut down during exit.
                _LOGGER.debug("Skipping idle audio stop: executor is shut down.")

    def _stop_if_still_idle(self, idle_gen: int) -> None:
        """In the executor: check_and_deactivate, unless a subscribe or an
        unsubscribe has started a new idle period since the stop was queued."""
        with self.lock:
            if self._idle_gen != idle_gen:
                return
        self.check_and_deactivate()

    def _start_stall_watch(self) -> None:
        """Loop only."""
        if self._stall_watch is not None:
            self._stall_watch.start()

    def _stop_stall_watch(self) -> None:
        """Loop only."""
        if self._stall_watch is not None:
            self._stall_watch.stop()

    def _see_input(self) -> SeenInput | None:
        """Snapshot of the current PortAudio stream for StallWatch."""
        with AudioInputSource._class_lock:
            stream = AudioInputSource._stream
            own = self._portaudio_stream
            ended = False
            if stream is not None:
                if own is None or stream is not own:
                    return None
                try:
                    ended = not bool(getattr(own, "active", True))
                except Exception as err:  # noqa: BLE001
                    _LOGGER.debug("PortAudio does not know the stream: %s", err)
                    ended = True
        host_api, _name = split_name(self._config.audio_device_name)
        if stream is None and host_api in _OWN_HOST_APIS:
            return None
        return SeenInput(
            chosen=self._choices,
            stream=stream,
            blocks=self._blocks_done,
            ended=ended,
            should_send=self._should_send(
                is_open=stream is not None and not ended
            ),
        )

    def _should_send(self, is_open: bool) -> bool:
        """Whether silence (no blocks arriving) indicates a fault."""
        if (
            not self._wants_stream()
            or self._in_callback
            or getattr(self._ledfx, "stopping", False)
        ):
            return False
        if not self._may_pause:
            return True
        # While PipeWire is away, PipeWireWatch handles recovery first.
        return not is_open and not self._pipewire_is_away()

    def _reopen_after_a_stall(self, seen: SeenInput) -> None:
        """Loop only. Dispatch stall recovery onto the executor."""
        loop = getattr(self._ledfx, "loop", None)
        executor = getattr(self._ledfx, "thread_executor", None)
        if loop is not None and not loop.is_closed():
            try:
                loop.run_in_executor(
                    executor, self._reopen_if_still_stalled, seen
                )
            except RuntimeError:
                _LOGGER.debug(
                    "Skipping stall recovery: executor is shut down."
                )

    def _reopen_if_still_stalled(self, seen: SeenInput) -> None:
        """Reopen the stalled input if state still matches what StallWatch saw."""
        now = self._see_input()
        if (
            now is None
            or not now.should_send
            or (now.chosen, now.stream, now.blocks)
            != (seen.chosen, seen.stream, seen.blocks)
        ):
            return
        if self._stall_watch is not None:
            _call_on_loop(
                getattr(self._ledfx, "loop", None), self._stall_watch.tried
            )
        self.deactivate()
        self.activate(
            only_chosen=True,
            list_again=seen.stream is None or self._may_pause,
        )
        _call_on_loop(
            getattr(self._ledfx, "loop", None), self._arm_idle_stop
        )

    def _on_shutdown(self, event: Event) -> None:
        """Loop only. Stop the stall watch and stop any idle stream immediately."""
        self._stop_stall_watch()
        self._arm_idle_stop()

    def check_and_deactivate(self):
        """Stop the stream if nothing but the analysis listens and Sendspin's
        always-on does not keep it open. Blocks while the stream closes."""
        stream_to_close = None
        with self.lock:
            stopping = getattr(self._ledfx, "stopping", False) or getattr(
                self._ledfx, "_stopping", False
            )
            if self._should_always_keep_active() and not stopping:
                _LOGGER.debug("Sendspin always-on active, skipping deactivate")
                return
            if not self._is_idle():
                return
            with AudioInputSource._class_lock:
                if AudioInputSource._stream:
                    stream_to_close = AudioInputSource._stream
                    AudioInputSource._stream = None
                AudioInputSource._audio_stream_active = False
            self._portaudio_stream = None
            self._volume_measured_at = None
        if stream_to_close:
            try:
                _close_stream(
                    stream_to_close, stop=not self._pipewire_is_away()
                )
            except Exception as err:  # noqa: BLE001
                _LOGGER.warning("Error closing audio stream: %s", err)
            _LOGGER.info("Audio source closed.")

    @staticmethod
    def get_device_index_by_name(device_name: str) -> int:
        """
        Find device index by name string.
        Tries exact match first, then falls back to partial match since
        device names can be truncated.

        Uses careful partial matching to avoid false positives when device
        names are similar (e.g., "Microphone" vs "Microphone (Realtek)").
        """
        devices = AudioInputSource.input_devices()

        # First try exact match
        for key, value in devices.items():
            if device_name == value:
                return key

        if device_name.startswith("SENDSPIN:"):
            # Server IDs are exact; a similarly named server is a different input.
            return -1

        # Fallback to partial match (device names can be truncated)
        # Only match if the stored name is contained in the current device name
        # (not the reverse, to avoid matching shorter names incorrectly)
        best_match_idx = -1
        best_match_len = 0

        for key, value in devices.items():
            # Case 1: Stored name is substring of current device name
            # This handles truncation where stored name is shorter
            if device_name in value and len(value) > best_match_len:
                # Prefer longer matches to find the most specific device
                best_match_idx = key
                best_match_len = len(value)

        if best_match_idx != -1:
            _LOGGER.debug(
                "Found device by partial match: '%s' in '%s' at index %s",
                device_name,
                devices[best_match_idx],
                best_match_idx,
            )
            return best_match_idx

        return -1

    def _audio_sample_callback(self, in_data, frame_count, time_info, status):
        """Callback for when a new audio sample is acquired"""
        self._in_callback = True
        try:
            self._take_block(in_data, status)
        finally:
            self._in_callback = False

    def _take_block(self, in_data, status):
        # Web audio and Sendspin have no status: only PortAudio reports one.
        if status and status.input_overflow:
            self._input_overflows.count_one()

        raw_sample = np.frombuffer(in_data, dtype=np.float32)

        in_sample_len = len(raw_sample)
        out_sample_len = MIC_RATE // self._config.sample_rate

        if in_sample_len != out_sample_len:
            # Simple resampling
            processed_audio_sample = self.resampler.process(
                raw_sample,
                # MIC_RATE / self._stream.samplerate
                out_sample_len / in_sample_len,
                # end_of_input=True
            )
        else:
            processed_audio_sample = raw_sample

        if len(processed_audio_sample) != out_sample_len:
            _LOGGER.debug(
                "Discarded malformed audio frame - %s samples, expected %s",
                len(processed_audio_sample),
                out_sample_len,
            )
            return

        # handle delaying the audio with the queue
        if self.delay_queue:
            # A block that needed no resampling is a view of PortAudio's
            # buffer, which the next block overwrites.
            delayed_sample = processed_audio_sample.copy()
            try:
                self.delay_queue.put_nowait(delayed_sample)
            except queue.Full:
                self._raw_audio_sample = self.delay_queue.get_nowait()
                self.delay_queue.put_nowait(delayed_sample)
                self.pre_process_audio()
                self._invalidate_caches()
                self._invoke_callbacks()
        else:
            self._raw_audio_sample = processed_audio_sample
            self.pre_process_audio()
            self._invalidate_caches()
            self._invoke_callbacks()
        self._blocks_done += 1

        # print(f"Core Audio Processing Latency {round(time.time()-time_start, 3)} s")
        # return self._raw_audio_sample

    def _invoke_callbacks(self):
        """Tell every subscriber about the new block.

        One that fails is logged and skipped: PortAudio ends a stream whose
        callback raises. It is logged again only once it has worked since,
        or a broken effect would fill the log 60 times a second.
        """
        with self.lock:
            callbacks = list(self._callbacks)
        for callback in callbacks:
            try:
                callback()
            except Exception:
                if callback not in self._failing_callbacks:
                    self._failing_callbacks.add(callback)
                    _LOGGER.exception("Audio subscriber %r failed", callback)
            else:
                self._failing_callbacks.discard(callback)
        cond = getattr(self, "_audio_hop_cond", None)
        if cond is not None:
            with cond:
                self._audio_hop_seq = getattr(self, "_audio_hop_seq", 0) + 1
                cond.notify_all()

    def current_audio_hop_seq(self) -> int:
        """Return the monotonically increasing audio hop sequence counter."""
        return int(getattr(self, "_audio_hop_seq", 0))

    def wait_for_audio_hop(self, last_seq: int, timeout: float) -> int:
        """Wait until a newer audio hop completes or `timeout` seconds elapse."""
        cond = getattr(self, "_audio_hop_cond", None)
        if cond is None or timeout <= 0.0:
            if timeout > 0.0:
                time.sleep(timeout)
            return int(getattr(self, "_audio_hop_seq", 0))
        with cond:
            cur = int(getattr(self, "_audio_hop_seq", 0))
            if cur == last_seq:
                cond.wait(timeout=timeout)
                cur = int(getattr(self, "_audio_hop_seq", 0))
            return cur

    def _invalidate_caches(self):
        """Invalidates the necessary cache"""

    def pre_process_audio(self):
        """
        Pre-processing stage that will run on every sample, only
        core functionality that will be used for every audio effect
        should be done here. Everything else should be deferred until
        queried by an effect.
        """
        # Copy read-only buffers (e.g. bytes views) before in-place NaN cleanup.
        if not self._raw_audio_sample.flags.writeable:
            self._raw_audio_sample = self._raw_audio_sample.copy()
        # clean up NaNs and Infs before gain/IIR/FFT processing
        np.nan_to_num(
            self._raw_audio_sample,
            copy=False,
            nan=0.0,
            posinf=0.0,
            neginf=0.0,
        )

        # Apply manual input gain and optional RMS autogain before volume/FFT
        gain = float(getattr(self._config, "input_gain", 1.0) or 1.0)
        if gain != 1.0:
            self._raw_audio_sample = np.asarray(
                self._raw_audio_sample * np.float32(gain), dtype=np.float32
            )
        if bool(getattr(self._config, "autogain", False)):
            if bool(getattr(self, "_breakdown_hold", False)):
                auto_scale = float(getattr(self, "_auto_scale", 1.0))
                self._raw_audio_sample = np.asarray(
                    self._raw_audio_sample * np.float32(auto_scale), dtype=np.float32
                )
            else:
                rms = float(np.sqrt(np.mean(self._raw_audio_sample ** 2)))
                if rms > 5e-4:
                    speed = max(
                        0.05,
                        min(
                            1.0,
                            float(getattr(self._config, "autogain_speed", 0.5) or 0.5),
                        ),
                    )
                    attack_alpha = 0.05 + 0.40 * speed
                    release_alpha = 0.001 + 0.014 * speed
                    alpha = attack_alpha if rms > self._autogain_env else release_alpha
                    self._autogain_env = (
                        1.0 - alpha
                    ) * self._autogain_env + alpha * rms
                    target = float(
                        getattr(self._config, "autogain_target", 0.5) or 0.5
                    )
                    auto_scale = max(
                        0.25, min(6.0, target / max(1e-4, self._autogain_env))
                    )
                    self._auto_scale = auto_scale
                    self._raw_audio_sample = np.asarray(
                        self._raw_audio_sample * np.float32(auto_scale),
                        dtype=np.float32,
                    )
                else:
                    self._auto_scale = 1.0
        else:
            self._auto_scale = 1.0

        raw_f32 = np.asarray(self._raw_audio_sample, dtype=np.float32)
        self._raw_audio_sample = raw_f32

        # Calculate the current volume for silence detection
        self._volume = 1 + aubio.db_spl(raw_f32) / 100
        self._volume = max(0, min(1, self._volume))
        self._volume_filter.update(self._volume)
        self._volume_measured_at = time.monotonic()

        # Calculate the frequency domain from the filtered data and
        # force all zeros when below the volume threshold
        volume = self._volume_filter.value
        silence_controller = getattr(self._ledfx, "silence_scene", None)
        if silence_controller is not None:
            silence_controller.report_volume(volume)
        if volume is not None and volume > self._config.min_volume:
            processed_f32 = raw_f32

            # Perform a pre-emphasis to balance the highs and lows
            if self.pre_emphasis:
                processed_f32 = self.pre_emphasis(raw_f32)
            self._processed_audio_sample = processed_f32

            # Pass into the phase vocoder to get a windowed FFT
            self._frequency_domain = self._phase_vocoder(processed_f32)
            eq_curve = self._eq_curve
            if eq_curve is not None and len(eq_curve) == len(
                self._frequency_domain.norm
            ):
                self._frequency_domain.norm *= eq_curve
        else:
            self._frequency_domain = self._frequency_domain_null

    def audio_sample(self, raw=False):
        """Returns the raw audio sample"""

        if raw:
            return self._raw_audio_sample
        return self._processed_audio_sample

    def frequency_domain(self):
        return self._frequency_domain

    def volume(self, filtered=True):
        if filtered:
            return self._volume_filter.value
        return self._volume

    def stream_active(self) -> bool:
        """Whether an audio stream is currently open."""
        return bool(AudioInputSource._audio_stream_active)

    def measured_volume(self) -> float | None:
        """The filtered volume LedFx hears now, or None while it hears nothing:
        the stream is closed, or has sent no block for VOLUME_VALID_SECONDS.
        Safe from any thread."""
        measured_at = self._volume_measured_at
        if (
            measured_at is None
            or not self.stream_active()
            or time.monotonic() - measured_at > VOLUME_VALID_SECONDS
        ):
            return None
        return self._volume_filter.value

    @property
    def _has_volume_measurement(self) -> bool:
        return self.measured_volume() is not None


# Centre of aubio's tempo prior for each tempo_range choice, in bpm. "auto"
# keeps aubio's own prior, and "custom" takes tempo_bpm.
AUBIO_DEFAULT_TEMPO_PRIOR_BPM = 120.0
TEMPO_RANGE_BPM: dict[str, float] = {"slow": 90.0, "house": 128.0, "fast": 170.0}

# Song sections, as aubio.sections reports them (SongSection.section).
SECTION_OTHER, SECTION_BUILDUP, SECTION_DROP, SECTION_BREAKDOWN = 0, 1, 2, 3
# aubio.sections' model is trained on 1024-point windows.
SECTIONS_WIN = 1024


@dataclass(frozen=True)
class SongSection:
    """One audio block's reading of aubio-ledfx's section tracker."""

    section: int  # SECTION_OTHER, SECTION_BUILDUP, SECTION_DROP or SECTION_BREAKDOWN
    intensity: float  # 0 (breakdown) to 1 (drop)
    riser: float  # 0 to 1: rises over the beats before an expected drop
    drop_start: bool  # a drop starts on this block


@cache
def tempo_methods() -> list[str]:
    """The tempo methods the settings page offers: beatnn only where the
    installed aubio-ledfx has it. aubio takes the names of its onset methods
    too; a config may still use one."""
    methods = ["default"]
    try:
        aubio.tempo("beatnn", FFT_SIZE, MIC_RATE // 60, MIC_RATE)
    except RuntimeError:  # "unknown tempo method"
        return methods
    return [*methods, "beatnn"]


def tempo_prior_supported() -> bool:
    """Whether the installed aubio can centre the tempo prior (0.5.0+)."""
    return hasattr(aubio.tempo, "set_prior")


def tempo_phase_supported() -> bool:
    """Whether the installed aubio reports the beat phase (0.5.0+)."""
    return hasattr(aubio.tempo, "get_phase")


def tempo_prior_bpm(config: AudioConfig) -> float | None:
    """The prior centre config asks for, or None to keep aubio's own."""
    if config.tempo_range == "auto":
        return None
    if config.tempo_range == "custom":
        return float(config.tempo_bpm)
    return TEMPO_RANGE_BPM[config.tempo_range]


# Each fallback warning is logged once per process, not on every audio restart.
_tempo_warnings: set[str] = set()


def _warn_tempo_once(key: str, message: str, *args: object) -> None:
    if key not in _tempo_warnings:
        _tempo_warnings.add(key)
        _LOGGER.warning(message, *args)


class _TempoPrior(Protocol):
    """The part of aubio.tempo (0.5.0+) that sets the tempo prior and beat advance."""

    def get_prior(self) -> float: ...
    def get_prior_width(self) -> float: ...
    def set_prior(self, centre_bpm: float, width: float) -> object: ...
    def set_phase_advance_ms(self, advance_ms: float) -> object: ...


def apply_tempo_prior(tracker: object, config: AudioConfig) -> None:
    """Centre the tracker's tempo prior on config's tempo range. aubio takes a
    new prior while it tracks, from its next tempo estimate. A fresh tracker
    on "auto" is left alone; one with another centre goes back to aubio's
    120 bpm. Also has it report its beats config.beat_advance_ms early."""
    if hasattr(tracker, "set_phase_advance_ms"):
        cast(_TempoPrior, tracker).set_phase_advance_ms(config.beat_advance_ms)
    centre = tempo_prior_bpm(config)
    if not tempo_prior_supported():
        if centre is not None:
            _warn_tempo_once(
                "prior",
                "tempo_range needs aubio-ledfx 0.5.0 or later (installed: %s); "
                "ignoring it.",
                getattr(aubio, "version", "unknown"),
            )
        return
    tempo = cast(_TempoPrior, tracker)
    if centre is None:
        centre = AUBIO_DEFAULT_TEMPO_PRIOR_BPM
    if tempo.get_prior() == centre and tempo.get_prior_width() == 1.0:
        return
    try:
        tempo.set_prior(centre, 1.0)
    except ValueError as e:
        # Only when the tracker's tempo range, set by the audio frame rate,
        # leaves the centre out.
        _LOGGER.warning("Could not centre the tempo prior on %s bpm: %s", centre, e)


def phase_oscillator_enabled(config: AudioConfig) -> bool:
    """Whether config's beat oscillator follows aubio's beat phase."""
    if config.beat_oscillator_source != "phase":
        return False
    if not tempo_phase_supported():
        _warn_tempo_once(
            "phase",
            "beat_oscillator_source 'phase' needs aubio-ledfx 0.5.0 or later "
            "(installed: %s); using 'beats'.",
            getattr(aubio, "version", "unknown"),
        )
        return False
    return True


# Onset detection window, in samples at MIC_RATE (the hop stays one frame).
# Measured on 2026-12-17 on the 23 full mixes of MDB Drums at 30 kHz and hop
# 500: hfc with the 4096-sample window reported onsets a median 103 ms late
# and caught 42% of them within 100 ms; at 1024 with the threshold below,
# 63 ms and 83%.
ONSET_WINDOW = 1024
# Thresholds for ONSET_WINDOW, chosen on synthetic music and checked on MDB
# Drums. phase, wphase and specdiff did no better than with aubio's default
# threshold, so they keep it.
ONSET_THRESHOLDS: dict[str, float] = {
    "hfc": 0.0145,
    "complex": 0.0375,
    "energy": 0.075,
    "kl": 0.0875,
    "mkl": 0.0125,
    "specflux": 0.54,
}


def onset_window(hop: int) -> int:
    """ONSET_WINDOW, doubled until it holds a hop: aubio refuses a window
    shorter than its hop, which a sample_rate below 30 fps would give."""
    window = ONSET_WINDOW
    while window < hop:
        window *= 2
    return window


# superflux is never run with a shorter window: at 1024 samples no threshold
# kept it quiet on sustained pads without losing most drum onsets (2026-12-17).
SUPERFLUX_MIN_WINDOW = 4096

# Thresholds for the low-latency peak picker, by onset window and method. Its
# own defaults report up to 600 onsets a minute on sustained pads (detuned
# chords, no drums) at the shorter windows. Each value is the one with the best
# F (reports within -10/+100 ms) on five MDB Drums full mixes among those that
# report at most 5 a minute on the pads; hfc 0.15 and specflux 0.3 at 1024 were
# also checked on an LED matrix with a camera. A method missing for a window
# keeps aubio's own threshold, which already meets that. Offline at 30 kHz,
# hop 500, aubio-ledfx 0.5.0 (2026-12-17).
LOW_LATENCY_THRESHOLDS: dict[int, dict[str, float]] = {
    1024: {
        "hfc": 0.15,
        "specflux": 0.3,
        "energy": 0.6,
        "complex": 0.12,
        "kl": 0.2,
        "mkl": 0.12,
        "phase": 0.25,
        "wphase": 0.6,
        "specdiff": 0.4,
    },
    2048: {
        "hfc": 0.1,
        "specflux": 0.2,
        "energy": 0.6,
        "complex": 0.08,
        "kl": 0.1,
        "mkl": 0.08,
        "phase": 0.25,
        "wphase": 0.6,
        "specdiff": 0.25,
    },
    4096: {
        "hfc": 0.12,
        "specflux": 0.15,
        "superflux": 0.2,
        "energy": 0.6,
        "complex": 0.05,
        "kl": 0.08,
        "phase": 0.1,
        "wphase": 0.6,
        "specdiff": 0.3,
    },
}


def low_latency_threshold(method: str, window: int) -> float | None:
    """The low-latency picker's threshold for method at window, or None for
    aubio's own. A window not in the table uses the nearest one that is."""
    nearest = min(LOW_LATENCY_THRESHOLDS, key=lambda w: abs(math.log2(w / window)))
    return LOW_LATENCY_THRESHOLDS[nearest].get(method)


# Methods that keep aubio's default peak picker on "auto", as aubio-ledfx
# 0.6.0 does (src/onset/onset.c, aubio_onset_set_default_parameters): the
# low-latency picker gained nothing for energy and wphase. Every other method
# gets the low-latency picker; with it, hfc at LedFx's settings went from F
# 0.28 to 0.68 (within 50 ms) on 45 annotated recordings (LedFx#2242).
DEFAULT_PICKER_METHODS = frozenset({"energy", "wphase"})


def low_latency_on_auto(method: str) -> bool:
    """Whether "auto" runs method with the low-latency peak picker."""
    return method not in DEFAULT_PICKER_METHODS


def create_onset(
    method: str,
    low_latency: str,
    window: int,
    hop: int,
    samplerate: int,
    thresholds: Mapping[str, float] | None = None,
):
    """aubio's onset detector for method, with the low-latency peak picker on
    or off as low_latency says ("auto": low_latency_on_auto).

    With the low-latency picker on, the threshold comes from
    LOW_LATENCY_THRESHOLDS for the method actually built and its window. With
    aubio's default picker, it comes from thresholds (by method) when given,
    else aubio's own. The threshold is set last, since set_low_latency resets it.
    """
    if method == "superflux":
        window = max(window, SUPERFLUX_MIN_WINDOW)
    onset = aubio.onset(method, window, hop, samplerate)
    # set_low_latency resets the threshold and delay to the mode's defaults.
    if low_latency == "auto":
        on = low_latency_on_auto(method)
        if bool(onset.get_low_latency()) != on:
            onset.set_low_latency(int(on))
    else:
        onset.set_low_latency(int(low_latency == "on"))
    if onset.get_low_latency():
        threshold = low_latency_threshold(method, window)
    else:
        threshold = (thresholds or {}).get(method)
    if threshold is not None:
        onset.set_threshold(threshold)
    return onset


# aubio.drums (aubio-ledfx 0.6.0+): kick, snare and hi-hat hits on each frame,
# tuned at 30 kHz, hop 500 and a 1024-point window on the raw (not
# pre-emphasised) signal, so it has a phase vocoder of its own at the onset
# window.
DRUMS_OUTPUTS = 6
# The detector runs only while an effect reads it: dropped after this long
# with no read, so it costs nothing when no effect uses it.
DRUMS_IDLE_S = 1.0


class AudioAnalysisSource(AudioInputSource):
    # Fallback upper-edge frequencies (Hz) for beat, bass, low_mids, high_mids, high.
    # Live band cutoffs are unified with melbanks.max_frequencies.
    freq_max_mels: ClassVar[list[int]] = [
        100,
        250,
        1000,
        3500,
        15000,
    ]
    # aubio's drums detector and its phase vocoder: None until an effect
    # reads drums(), and again once none has for DRUMS_IDLE_S.
    _drums: aubio.drums | None
    _drums_pvoc: aubio.pvoc | None

    def __init__(self, ledfx, config):
        super().__init__(ledfx, config)
        self.initialise_analysis()

        # Subscribe functions to be run on every frame of audio
        self.subscribe(self._update_iir_kick_and_bass)
        self.subscribe(self._update_melbanks)
        self.subscribe(self._pitch_tick)
        self.subscribe(self.onset)
        self.subscribe(self.bar_oscillator)
        self.subscribe(self._update_energy_envelope)
        self.subscribe(self.volume_beat_now)
        self.subscribe(self.freq_power)
        self.subscribe(self._sections_tick)
        self.subscribe(self._drums_frame)

        # ensure any new analysis callbacks are above this line
        self._subscriber_threshold = len(self._callbacks)

    def initialise_analysis(self):
        # melbanks
        if not hasattr(self, "melbanks"):
            self.melbanks = Melbanks(
                self._ledfx, self, self._ledfx.config.melbanks.model_dump()
            )
            self._chosen_melbanks = self.melbanks

        fft_params = (
            self._config.fft_size,
            MIC_RATE // self._config.sample_rate,
            MIC_RATE,
        )

        # pitch, tempo, onset
        self._tempo_method = self._config.tempo_method
        try:
            self._tempo = aubio.tempo(self._tempo_method, *fft_params)
        except RuntimeError as err:
            _LOGGER.warning(
                "Unknown tempo method %r (%s); falling back to default",
                self._config.tempo_method,
                err,
            )
            self._tempo_method = "default"
            self._tempo = aubio.tempo(self._tempo_method, *fft_params)
        apply_tempo_prior(self._tempo, self._config)
        # A new tracker waits for sound: it hears no silence before it.
        self._tempo_waiting = True
        self._silent_frames = 0
        self._tempo_restart_frames = max(
            1, round(TEMPO_RESTART_SILENCE_S * self._config.sample_rate)
        )
        self._tempo_lpf = self._make_lowpass_biquad(160.0, MIC_RATE)
        self._bpm_history: deque[float] = deque(maxlen=24)
        self._stable_bpm: float | None = None
        self._bpm_last_sample_ts: float = 0.0
        self._bpm_outlier_count: int = 0
        self._pitch_demand = Demand()
        self._sections_demand = Demand()
        self._sections: object | None = None
        # Onsets use a short window of their own: with the 4096-sample one,
        # most onsets were reported more than 100 ms late. ONSET_THRESHOLDS
        # applies with aubio's default peak picker only; create_onset picks the
        # low-latency picker's own threshold when that is on.
        self._onset = create_onset(
            self._config.onset_method,
            self._config.onset_low_latency,
            onset_window(fft_params[1]),
            *fft_params[1:],
            thresholds=ONSET_THRESHOLDS,
        )
        self._pitch = aubio.pitch(self._config.pitch_method, *fft_params)
        self._pitch.set_unit("midi")
        self._pitch.set_tolerance(self._config.pitch_tolerance)
        # The drums detector depends on the hop: a new one if it runs.
        self._reset_drums()

        # bar oscillator
        self.beat_counter = 0

        # beat oscillator
        self.beat_timestamp = time.time()
        self.beat_period = 2
        self._phase_oscillator = phase_oscillator_enabled(self._config)
        self._last_phase: float | None = None
        self._phase_shown: float | None = None
        self._phase_count = 0

        # freq power
        self.freq_power_raw = np.zeros(len(self.freq_max_mels))
        self.freq_power_filter = ExpFilter(
            np.zeros(len(self.freq_max_mels)), alpha_decay=0.2, alpha_rise=0.97
        )
        self._update_melbank_freq_indexes()

        self.beat_min_percent_diff = 0.5
        self.beat_min_time_since = 0.1
        self.beat_min_amplitude = 0.5
        self.beat_power_history_len = int(self._config.sample_rate * 0.2)

        self.beat_prev_time = time.monotonic()
        self.beat_power_history = deque(maxlen=self.beat_power_history_len)

        # Zero-window-delay IIR bandpass kick detector & rhythmic bass punch tracker
        self._iir_band_freqs: tuple[float, float] = (0.0, 0.0)
        self._iir_kick_hpf: object | None = None
        self._iir_kick_lpf: object | None = None
        self._iir_bass_lpf: object = self._make_lowpass_biquad(
            250.0, MIC_RATE
        )
        self._iir_kick_history_len: int = self.beat_power_history_len
        self._iir_kick_history: deque[float] = deque(
            maxlen=self._iir_kick_history_len
        )
        self._iir_kick_rms: float = 0.0
        self._iir_kick_peak: float = 0.02
        self._iir_kick_norm: float = 0.0
        self._iir_kick_diff: float = 0.0
        self._iir_last_ts: float = time.monotonic()
        self._bass_env_fast: float = 0.0
        self._bass_env_floor: float = 0.0
        self._bass_punch: float = 0.5
        self._ensure_iir_kick_filters()

        # drop & breakdown envelope detector
        if not hasattr(self, "_energy_lock"):
            self._energy_lock = threading.Lock()
        self._energy_short: float = 0.0
        self._energy_long: float = 0.0
        self._energy_state: str = "normal"  # "normal" | "breakdown" | "drop"
        self._breakdown_since: float = 0.0
        self._drop_until: float = 0.0
        self._drop_cooldown_until: float = 0.0
        self._energy_last_ts: float = time.monotonic()
        self._bass_ratio: float = 1.0
        self._bass_energy_raw: float = 0.0
        self._bass_energy_full_raw: float = 0.0
        self._bass_share: float = 0.5
        self._raw_bass_share: float = 0.5
        self._quiet_since: float = 0.0
        self._quiet_groove_since: float = 0.0
        self._gate_flash_scale: float = 1.0
        self._breakdown_glow: float = 0.0
        self._gate_scale_last_ts: float = time.monotonic()
        self._last_beat_ts: float = 0.0
        self._gate_is_open: bool = True
        self._gate_want_close_since: float = 0.0
        self._breakdown_hold = False

    def _get_energy_lock(self) -> contextlib.AbstractContextManager[object]:
        lock: contextlib.AbstractContextManager[object] | None = getattr(
            self, "_energy_lock", None
        )
        return lock if lock is not None else contextlib.nullcontext()

    def _band_cutoff_frequencies(self) -> tuple[int, int, int, int]:
        """Return unified (bass_max, low_mid_max, high_mid_max, high_max) Hz from melbanks."""
        mb_cfg = getattr(self.melbanks, "melbanks_config", None)
        raw_freqs = getattr(mb_cfg, "max_frequencies", None)
        freqs: list[int] = [int(f) for f in raw_freqs] if raw_freqs else []
        if len(freqs) >= 4:
            return freqs[0], freqs[1], freqs[2], freqs[3]
        if len(freqs) == 3:
            bass, mid, high = freqs[0], freqs[1], freqs[2]
            if bass > 0 and mid > bass:
                low_mid = round((bass * mid) ** 0.5)
            else:
                low_mid = (bass + mid) // 2
            low_mid = max(bass + 1, min(mid - 1, low_mid)) if mid > bass + 1 else mid
            return bass, low_mid, mid, high
        if freqs:
            top = max(1, freqs[-1])
            scale = min(1.0, top / 15000.0)
            return (
                min(top, max(1, round(250 * scale))),
                min(top, max(1, round(1000 * scale))),
                min(top, max(1, round(3500 * scale))),
                top,
            )
        return (
            self.freq_max_mels[1],
            self.freq_max_mels[2],
            self.freq_max_mels[3],
            self.freq_max_mels[4],
        )

    def _update_melbank_freq_indexes(self) -> None:
        procs = self.melbanks.melbank_processors
        if not procs:
            self.freq_mel_indexes = [0, 0, 0, 0]
            self._update_beat_freq_indexes()
            return
        full_freqs = procs[-1].melbank_frequencies
        cutoffs = self._band_cutoff_frequencies()
        new_freq_mel_indexes: list[int] = []
        for freq in cutoffs:
            new_freq_mel_indexes.append(
                next(
                    (i for i, f in enumerate(full_freqs) if f > freq),
                    len(full_freqs),
                )
            )
        self.freq_mel_indexes = new_freq_mel_indexes
        self._update_beat_freq_indexes()

    def _update_beat_freq_indexes(self) -> None:
        lock = getattr(self.melbanks, "_lock", None)
        with lock if lock is not None else contextlib.nullcontext():
            procs = self.melbanks.melbank_processors
            if not procs:
                self.beat_min_mel_index = 0
                self.beat_max_mel_index = 1
                self.beat_power_min_idx = 0
                self.beat_power_max_idx = 1
                return
            beat_min_hz = min(self._config.beat_min_freq, self._config.beat_max_freq - 10)
            beat_max_hz = max(beat_min_hz + 10, self._config.beat_max_freq)
            freqs_0 = procs[0].melbank_frequencies
            min_0 = next(
                (i for i, f in enumerate(freqs_0) if f >= beat_min_hz),
                0,
            )
            max_0 = max(
                min_0 + 1,
                next(
                    (i for i, f in enumerate(freqs_0) if f > beat_max_hz),
                    len(freqs_0),
                ),
            )
            freqs_full = procs[-1].melbank_frequencies
            min_full = next(
                (i for i, f in enumerate(freqs_full) if f >= beat_min_hz),
                0,
            )
            max_full = max(
                min_full + 1,
                next(
                    (i for i, f in enumerate(freqs_full) if f > beat_max_hz),
                    len(freqs_full),
                ),
            )
            self.beat_min_mel_index = min_0
            self.beat_max_mel_index = max_0
            self.beat_power_min_idx = min_full
            self.beat_power_max_idx = max_full
            self._rebuild_band_weights()

    def _rebuild_band_weights(self) -> None:
        """Build fractional per-bar weight matrices for [beat, bass, low_mids, high_mids, high]."""
        procs = self.melbanks.melbank_processors
        if not procs:
            self._band_weights = np.zeros((5, 0), dtype=np.float32)
            self._band_peak_mask = np.zeros((5, 0), dtype=np.float32)
            return
        full_freqs = np.asarray(procs[-1].melbank_frequencies, dtype=np.float64)
        n = len(full_freqs)
        if n == 0:
            self._band_weights = np.zeros((5, 0), dtype=np.float32)
            self._band_peak_mask = np.zeros((5, 0), dtype=np.float32)
            return

        # Compute bar frequency spans [edges[i], edges[i+1]] around each center.
        edges = np.empty(n + 1, dtype=np.float64)
        if n == 1:
            edges[0] = max(0.0, full_freqs[0] * 0.5)
            edges[1] = full_freqs[0] * 1.5
        else:
            mids = 0.5 * (full_freqs[:-1] + full_freqs[1:])
            edges[1:-1] = mids
            edges[0] = max(0.0, full_freqs[0] - (mids[0] - full_freqs[0]))
            edges[-1] = full_freqs[-1] + (full_freqs[-1] - mids[-1])
        bar_widths = np.maximum(edges[1:] - edges[:-1], 1e-6)

        mb_cfg = getattr(self.melbanks, "melbanks_config", None)
        min_hz = float(getattr(mb_cfg, "min_frequency", 20))
        c_bass, c_low_mid, c_high_mid, c_high = self._band_cutoff_frequencies()
        beat_min_hz = float(
            min(self._config.beat_min_freq, self._config.beat_max_freq - 10)
        )
        beat_max_hz = float(max(beat_min_hz + 10.0, self._config.beat_max_freq))

        zone_bounds = (
            (beat_min_hz, beat_max_hz),
            (min_hz, float(c_bass)),
            (float(c_bass), float(c_low_mid)),
            (float(c_low_mid), float(c_high_mid)),
            (float(c_high_mid), float(c_high)),
        )

        weights = np.zeros((5, n), dtype=np.float32)
        peak_mask = np.zeros((5, n), dtype=np.float32)
        for row_idx, (lo_hz, hi_hz) in enumerate(zone_bounds):
            overlap = np.maximum(
                0.0, np.minimum(edges[1:], hi_hz) - np.maximum(edges[:-1], lo_hz)
            )
            frac = overlap / bar_widths
            total = float(np.sum(frac))
            if total > 1e-6:
                weights[row_idx] = (frac / total).astype(np.float32)
                peak_mask[row_idx] = frac.astype(np.float32)
            else:
                # Narrow zone between centers: fall back to nearest bar.
                nearest = int(np.argmin(np.abs(full_freqs - 0.5 * (lo_hz + hi_hz))))
                weights[row_idx, nearest] = 1.0
                peak_mask[row_idx, nearest] = 1.0

        self._band_weights = weights
        self._band_peak_mask = peak_mask
        self._band_weight_pack = (weights, peak_mask)

    _ANALYSIS_REBUILD_KEYS: ClassVar[tuple[str, ...]] = (
        "fft_size",
        "sample_rate",
        "tempo_method",
        "onset_method",
        "onset_low_latency",
        "pitch_method",
        "pitch_tolerance",
    )
    _PIPELINE_KEYS: ClassVar[tuple[str, ...]] = (
        "delay_ms",
        "sample_rate",
        "fft_size",
        "tempo_method",
        "onset_method",
        "onset_low_latency",
        "pitch_method",
        "pitch_tolerance",
    )

    def _get_analysis_lock(self) -> threading.RLock:
        lock = getattr(self, "_analysis_lock", None)
        if lock is None:
            lock = threading.RLock()
            self._analysis_lock = lock
        return lock

    def change_melbanks(self, melbanks: MelbanksConfig) -> None:
        """Build melbanks with new settings. The audio thread takes them at
        its next block (_update_melbanks), so no block sees half a change."""
        self._chosen_melbanks = Melbanks(
            self._ledfx, self, melbanks.model_dump()
        )

    def _update_melbanks(self) -> None:
        """Apply any queued melbank settings between two audio blocks, then
        update the melbanks. Audio thread."""
        chosen = getattr(self, "_chosen_melbanks", self.melbanks)
        if self.melbanks is not chosen:
            self.melbanks = chosen
            self._update_melbank_freq_indexes()
            self.pre_emphasis = pre_emphasis_filter(
                chosen.melbanks_config.coeffs_type
            )
        self.melbanks()

    def _on_pipeline_config_updated(
        self, old_config: AudioConfig | None
    ) -> None:
        """Rebuild melbanks and analysis objects while stream is deactivated."""
        if (
            old_config is not None
            and (
                old_config.fft_size != self._config.fft_size
                or old_config.sample_rate != self._config.sample_rate
            )
            and hasattr(self, "melbanks")
        ):
            self.melbanks = Melbanks(
                self._ledfx, self, self._ledfx.config.melbanks.model_dump()
            )
            self._chosen_melbanks = self.melbanks
        with self._get_analysis_lock():
            self.initialise_analysis()
        self._pipeline_rebuilt = True

    def update_config(self, config):
        old_config = getattr(self, "_config", None)
        self._pipeline_rebuilt = False
        super().update_config(config)
        if self._pipeline_rebuilt:
            return
        if old_config is None or any(
            getattr(old_config, k) != getattr(self._config, k)
            for k in self._ANALYSIS_REBUILD_KEYS
        ):
            with self._get_analysis_lock():
                self.initialise_analysis()
            return
        if hasattr(self, "_tempo"):
            # Keep the running tracker when only live tempo/oscillator keys change.
            with self._get_analysis_lock():
                apply_tempo_prior(self._tempo, self._config)
                phase = phase_oscillator_enabled(self._config)
                if phase != getattr(self, "_phase_oscillator", False):
                    self._phase_oscillator = phase
                    self._last_phase = None
                    self._phase_shown = None
        if (
            old_config.beat_min_freq != self._config.beat_min_freq
            or old_config.beat_max_freq != self._config.beat_max_freq
        ):
            self._update_beat_freq_indexes()

    def _invalidate_caches(self):
        """Invalidates the cache for all melbank related data"""
        super()._invalidate_caches()

        self.pitch.cache_clear()
        self._pitch_compute.cache_clear()
        self.onset.cache_clear()
        self._drums_step.cache_clear()
        self.block_time.cache_clear()
        self.sections.cache_clear()
        self._sections_compute.cache_clear()
        self.bpm_beat_now.cache_clear()
        self.volume_beat_now.cache_clear()
        self.bar_oscillator.cache_clear()

    def _sections_tick(self) -> None:
        """Keep aubio's section tracker fed while something reads sections()."""
        if self._sections_demand.next_block():
            self._sections_compute()

    @cache  # noqa: B019
    def _sections_compute(self) -> "SongSection | None":
        finder = self._sections
        if finder is None:
            return None
        self.bpm_beat_now()  # the tracker has run on this block: sections reads its beats
        try:
            finder(self.audio_sample(raw=True), self._tempo)  # type: ignore[operator]
        except (ValueError, TypeError) as e:
            _LOGGER.warning("%s", e)
            return None
        drop_start = getattr(finder, "get_drop_start", None)
        return SongSection(
            section=int(finder.get_section()),  # type: ignore[union-attr]
            intensity=float(finder.get_intensity()),  # type: ignore[union-attr]
            riser=float(finder.get_riser()),  # type: ignore[union-attr]
            drop_start=bool(drop_start()) if drop_start is not None else False,
        )

    @cache  # noqa: B019
    def sections(self) -> "SongSection | None":
        """Where the song is, from aubio-ledfx's section tracker (aubio.sections)."""
        if self._sections is None:
            make = getattr(aubio, "sections", None)
            hop = MIC_RATE // self._config.sample_rate
            if make is None or hop > SECTIONS_WIN:
                return None
            self._sections = make(SECTIONS_WIN, hop, MIC_RATE)
        self._sections_demand.read()
        return self._sections_compute()

    def _pitch_tick(self):
        """Keep aubio's pitch detector fed while something reads pitch()."""
        if self._pitch_demand.next_block():
            self._pitch_compute()

    @cache  # noqa: B019
    def _pitch_compute(self):
        # If our audio handler is returning null, then we just return 0 for midi_value and wait for the device starts sending audio.
        try:
            return self._pitch(self.audio_sample(raw=True))[0]
        except ValueError as e:
            _LOGGER.warning("%s", e)
            return 0

    @cache  # noqa: B019
    def pitch(self):
        self._pitch_demand.read()
        return self._pitch_compute()

    @cache  # noqa: B019
    def onset(self):
        try:
            return bool(self._onset(self.audio_sample(raw=True))[0])
        except ValueError as e:
            _LOGGER.warning("%s", e)
            return 0

    @staticmethod
    def _make_lowpass_biquad(
        cutoff_hz: float, sample_rate: int, q: float = 0.70710678
    ) -> aubio.digital_filter:
        """Build a 2nd-order Butterworth low-pass filter for kick/bass tempo tracking."""
        w0 = 2.0 * math.pi * cutoff_hz / sample_rate
        cos_w0 = math.cos(w0)
        alpha = math.sin(w0) / (2.0 * q)
        a0 = 1.0 + alpha
        filt = aubio.digital_filter(3)
        filt.set_biquad(
            ((1.0 - cos_w0) / 2.0) / a0,
            (1.0 - cos_w0) / a0,
            ((1.0 - cos_w0) / 2.0) / a0,
            (-2.0 * cos_w0) / a0,
            (1.0 - alpha) / a0,
        )
        return filt

    @staticmethod
    def _make_highpass_biquad(
        cutoff_hz: float, sample_rate: int, q: float = 0.70710678
    ) -> object:
        """Build a 2nd-order Butterworth high-pass filter for time-domain kick bandpass."""
        clamped = max(10.0, min(sample_rate * 0.45, float(cutoff_hz)))
        w0 = 2.0 * math.pi * clamped / sample_rate
        cos_w0 = math.cos(w0)
        alpha = math.sin(w0) / (2.0 * q)
        a0 = 1.0 + alpha
        filt = aubio.digital_filter(3)  # type: ignore[attr-defined]
        filt.set_biquad(
            ((1.0 + cos_w0) / 2.0) / a0,
            (-(1.0 + cos_w0)) / a0,
            ((1.0 + cos_w0) / 2.0) / a0,
            (-2.0 * cos_w0) / a0,
            (1.0 - alpha) / a0,
        )
        return filt

    def _ensure_iir_kick_filters(self) -> None:
        """Build or rebuild the zero-window-delay kick bandpass biquad cascade."""
        lo = float(getattr(self._config, "beat_min_freq", 50) or 50)
        hi = float(getattr(self._config, "beat_max_freq", 180) or 180)
        lo = max(20.0, min(5000.0, lo))
        hi = max(lo + 20.0, min(10000.0, hi))
        if (lo, hi) != getattr(self, "_iir_band_freqs", (0.0, 0.0)) or (
            getattr(self, "_iir_kick_hpf", None) is None
        ):
            self._iir_kick_hpf = self._make_highpass_biquad(lo, MIC_RATE)
            self._iir_kick_lpf = self._make_lowpass_biquad(hi, MIC_RATE)
            self._iir_band_freqs = (lo, hi)

    def _update_iir_kick_and_bass(self, now: float | None = None) -> None:
        """Compute zero-window-delay kick RMS onset and rhythmic bass modulation on raw PCM."""
        raw = getattr(self, "_raw_audio_sample", None)
        if raw is None or len(raw) == 0:
            return
        self._ensure_iir_kick_filters()
        hpf = self._iir_kick_hpf
        lpf = self._iir_kick_lpf
        bass_lpf = getattr(self, "_iir_bass_lpf", None)
        if not callable(hpf) or not callable(lpf):
            return

        cur_now = time.monotonic() if now is None else now
        last_ts = float(getattr(self, "_iir_last_ts", cur_now))
        dt = min(0.2, max(0.001, cur_now - last_ts))
        self._iir_last_ts = cur_now

        # Copy to contiguous float32 so aubio.digital_filter never mutates _raw_audio_sample
        pcm = np.array(raw, dtype=np.float32, copy=True)
        bp = np.asarray(lpf(hpf(pcm)), dtype=np.float32)
        kick_rms = float(np.sqrt(np.mean(bp * bp)))
        if not math.isfinite(kick_rms):
            kick_rms = 0.0
            # Reset poisoned recursive biquad state for next hop
            self._iir_kick_hpf = None
            self._iir_kick_lpf = None

        # Rhythmic bass punch / modulation index (distinguishes kicking drums
        # from flat sustained sub/Reese drone pads during DnB & techno breakdowns)
        if callable(bass_lpf):
            bass_pcm = np.asarray(
                bass_lpf(np.array(raw, dtype=np.float32, copy=True)),
                dtype=np.float32,
            )
            bass_rms = float(np.sqrt(np.mean(bass_pcm * bass_pcm)))
            if not math.isfinite(bass_rms):
                bass_rms = 0.0
                self._iir_bass_lpf = self._make_lowpass_biquad(
                    250.0, MIC_RATE
                )
        else:
            bass_rms = kick_rms

        # BPM-coupled rolling baseline length for kick onset contrast
        eff_bpm = self._effective_bpm()
        if eff_bpm > 0.0:
            beat_sec = 60.0 / eff_bpm
            target_len = max(
                int(self._config.sample_rate * 0.2),
                min(
                    int(self._config.sample_rate * 1.0),
                    round(self._config.sample_rate * beat_sec),
                ),
            )
        else:
            target_len = int(self._config.sample_rate * 0.2)

        with self._get_energy_lock():
            # Adaptive peak follower for normalized kick level (0..1).
            # Slow decay (10s) prevents quiet DnB/techno breakdown transients
            # from re-normalizing back up to 1.0 and firing false beats.
            prev_peak = float(getattr(self, "_iir_kick_peak", 0.02))
            peak_tau = 0.008 if kick_rms > prev_peak else 10.0
            peak_alpha = 1.0 - math.exp(-dt / peak_tau)
            new_peak = max(
                0.015, prev_peak + peak_alpha * (kick_rms - prev_peak)
            )
            self._iir_kick_peak = new_peak
            kick_norm = min(1.0, kick_rms / max(0.015, new_peak * 0.88))

            if target_len != getattr(self, "_iir_kick_history_len", 0):
                self._iir_kick_history_len = target_len
                self._iir_kick_history = deque(
                    getattr(self, "_iir_kick_history", ()), maxlen=target_len
                )
            hist = self._iir_kick_history
            hist_sum = sum(hist)
            if hist_sum > 1e-6 and len(hist) >= 3:
                kick_diff = (kick_rms * len(hist) / hist_sum) - 1.0
            else:
                kick_diff = 0.0
            hist.appendleft(kick_rms)

            self._iir_kick_rms = kick_rms
            self._iir_kick_norm = kick_norm
            self._iir_kick_diff = kick_diff

            fast_prev = float(getattr(self, "_bass_env_fast", 0.0))
            fast_tau = 0.012 if bass_rms > fast_prev else 0.22
            fast_alpha = 1.0 - math.exp(-dt / fast_tau)
            fast_val = fast_prev + fast_alpha * (bass_rms - fast_prev)

            floor_prev = float(getattr(self, "_bass_env_floor", 0.0))
            # Asymmetric trough follower: rises slowly (0.60s) so kicks don't
            # pull the floor up, falls quickly (0.14s) into gaps between kicks.
            # Flat sustained drones still converge to fast_val (~0.0 punch).
            floor_tau = 0.60 if bass_rms > floor_prev else 0.14
            floor_alpha = 1.0 - math.exp(-dt / floor_tau)
            floor_val = floor_prev + floor_alpha * (bass_rms - floor_prev)

            if fast_val > 0.004:
                # 0.0 on flat sustained sine/Reese drone, 0.35..0.85 on kicking drums
                raw_mod = max(
                    0.0, min(1.0, (fast_val - floor_val) / max(1e-5, fast_val))
                )
            else:
                raw_mod = 0.0

            self._bass_env_fast = fast_val
            self._bass_env_floor = floor_val
            punch_prev = float(getattr(self, "_bass_punch", 0.5))
            # Fast attack (0.06s) so brief kick transients over rolling sub-bass
            # register cleanly; smooth decay (0.95s) so gaps between kicks stay
            # open while sustained drones decay cleanly.
            punch_tau = 0.06 if raw_mod > punch_prev else 0.95
            punch_alpha = 1.0 - math.exp(-dt / punch_tau)
            self._bass_punch = punch_prev + punch_alpha * (
                raw_mod - punch_prev
            )

    def _restart_tempo(self):
        """A new beat tracker, with the same method, that waits for sound."""
        fft_params = (
            self._config.fft_size,
            MIC_RATE // self._config.sample_rate,
            MIC_RATE,
        )
        self._tempo = aubio.tempo(self._tempo_method, *fft_params)
        apply_tempo_prior(self._tempo, self._config)
        self._tempo_waiting = True
        # The drums' running means would carry the silence over too.
        self._reset_drums()

    @cache  # noqa: B019
    def block_time(self) -> float:
        """When this block of audio came, on the clock Effect.now reads
        (timeit.default_timer): an effect that times what it hears by this
        and draws by Effect.now has one timeline."""
        return timeit.default_timer()

    def _build_drums(self) -> None:
        """aubio's kick, snare and hi-hat detector, with a phase vocoder of
        its own at the onset window, for the raw sample."""
        hop = MIC_RATE // self._config.sample_rate
        window = onset_window(hop)
        self._drums_pvoc = aubio.pvoc(window, hop)
        self._drums = aubio.drums(window, hop, MIC_RATE)
        self._drums_idle_frames = 0

    def _reset_drums(self) -> None:
        """A new drums detector if one is running; none otherwise."""
        if getattr(self, "_drums", None) is not None:
            self._build_drums()
        else:
            self._drums = None
            self._drums_pvoc = None
            self._drums_idle_frames = 0

    def _drums_frame(self) -> None:
        """Per frame: feed the drums detector while an effect reads it, so it
        sees every frame; drop it DRUMS_IDLE_S after the last read."""
        with self._get_analysis_lock():
            if self._drums is None:
                return
            self._drums_idle_frames += 1
            if self._drums_idle_frames > DRUMS_IDLE_S * self._config.sample_rate:
                self._drums = None
                self._drums_pvoc = None
                return
            self._drums_step()

    @cache  # noqa: B019
    def _drums_step(self) -> bool:
        """Run the drums detector on this frame's raw sample, once a frame:
        its spectrum, and the samples themselves for the kick classifier.
        Whether it ran; its getters then read this frame's values."""
        with self._get_analysis_lock():
            drums, pvoc = self._drums, self._drums_pvoc
            if drums is None or pvoc is None:
                return False
            sample = self.audio_sample(raw=True)
            try:
                drums.do_kick(pvoc(sample), sample)
            except ValueError as e:
                _LOGGER.warning("%s", e)
                return False
            return True

    def _read_drums(self) -> aubio.drums | None:
        """The drums detector after this frame's step, or None if the step
        failed. The first read starts the detector."""
        with self._get_analysis_lock():
            if self._drums is None:
                self._build_drums()
            self._drums_idle_frames = 0
            return self._drums if self._drums_step() else None

    def drums(self) -> NDArray[np.float32]:
        """This frame's kick, snare and hi-hat hit strengths (0 for no hit),
        then the three bands' continuous levels (about 1 when steady)."""
        drums = self._read_drums()
        if drums is None:
            return np.zeros(DRUMS_OUTPUTS, dtype=np.float32)
        return np.array(
            [
                drums.get_kick(),
                drums.get_snare(),
                drums.get_hat(),
                drums.get_kick_flux(),
                drums.get_snare_flux(),
                drums.get_hat_flux(),
            ],
            dtype=np.float32,
        )

    def kick_now(self) -> bool:
        """Whether aubio heard a kick on this frame. On dense music the
        bassline moves the kick band too: see kick_filtered_now()."""
        drums = self._read_drums()
        return drums is not None and drums.get_kick() > 0

    def kick_filtered_now(self) -> bool:
        """Whether aubio's classifier judged a kick hit a kick drum, not a
        bass note. It reports the hit of 2 frames ago (get_kick_delay()):
        about 33 ms later than kick_now()."""
        drums = self._read_drums()
        return drums is not None and drums.get_filtered_kick() > 0

    def kick_probability(self) -> float:
        """For the kick hit of 2 frames ago, the probability that it was a
        kick drum and not a bass note; 0 if that frame had none."""
        drums = self._read_drums()
        return float(drums.get_kick_probability()) if drums is not None else 0.0

    def snare_now(self) -> bool:
        """Whether aubio heard a snare (or a clap, tom or rim shot)."""
        drums = self._read_drums()
        return drums is not None and drums.get_snare() > 0

    def hat_now(self) -> bool:
        """Whether aubio heard a hi-hat or cymbal."""
        drums = self._read_drums()
        return drums is not None and drums.get_hat() > 0

    @cache  # noqa: B019
    def bpm_beat_now(self):
        """
        Returns True if a beat is expected now based on BPM data

        A tracker hears no silence before the sound it follows: a new one
        waits for sound, and after TEMPO_RESTART_SILENCE_S of silence the
        tracker is replaced by a new one. A shorter gap keeps the beat found.
        """
        with self._get_analysis_lock():
            volume = self._volume_filter.value
            if volume is not None and volume > self._config.min_volume:
                self._silent_frames = 0
                self._tempo_waiting = False
            else:
                self._silent_frames += 1
                if (
                    not self._tempo_waiting
                    and self._silent_frames >= self._tempo_restart_frames
                ):
                    self._restart_tempo()
                if self._tempo_waiting:
                    return False
            try:
                sample = self.audio_sample(raw=True)
                # beatnn expects full-spectrum audio; only low-pass the classic tracker.
                if self._tempo_method != "beatnn":
                    lpf = getattr(self, "_tempo_lpf", None)
                    if lpf is not None:
                        sample = lpf(sample)
                return bool(self._tempo(sample)[0])
            except ValueError as e:
                _LOGGER.warning("%s", e)
                return False

    def _effective_bpm(self) -> float:
        """Return active controller BPM if set, else smoothed auto-detected BPM (or 0.0)."""
        cfg_bpm = float(getattr(self._config, "active_bpm", 0.0) or 0.0)
        if 30.0 <= cfg_bpm <= 300.0:
            return cfg_bpm
        if self._stable_bpm is not None and 30.0 <= self._stable_bpm <= 300.0:
            return float(self._stable_bpm)
        return 0.0

    def detected_bpm(self) -> float | None:
        """Return a confidence-gated, octave-normalized, time-averaged BPM."""
        tempo = getattr(self, "_tempo", None)
        if tempo is None:
            return None
        vol = self.volume(filtered=True)
        if vol is None or vol <= self._config.min_volume:
            return self._stable_bpm
        # Freeze Auto BPM updates during breakdowns; only gate on bass_present()
        # once an initial stable BPM has been acquired so high beat_threshold
        # doesn't block initial tempo lock.
        if getattr(self, "_breakdown_hold", False) or (
            self._stable_bpm is not None and not self.bass_present()
        ):
            return self._stable_bpm
        now = time.monotonic()
        if now - self._bpm_last_sample_ts < 0.25:
            return self._stable_bpm
        self._bpm_last_sample_ts = now
        try:
            raw_bpm = float(tempo.get_bpm())
            conf = float(tempo.get_confidence())
        except (TypeError, ValueError):
            return self._stable_bpm
        if not (30.0 <= raw_bpm <= 300.0) or not (conf >= 0.12):
            return self._stable_bpm

        # Fold only clear double-time (>195) / half-time (<62) estimates so
        # tempos in 120-190 BPM aren't mistakenly halved into the 80-95 range.
        val = raw_bpm
        while val > 195.0:
            val *= 0.5
        while val < 62.0:
            val *= 2.0
        if self._stable_bpm is not None:
            if (
                val * 0.5 >= 65.0
                and abs(val * 0.5 - self._stable_bpm) < 0.06 * self._stable_bpm
            ):
                val *= 0.5
            elif (
                val * 2.0 <= 190.0
                and abs(val * 2.0 - self._stable_bpm) < 0.06 * self._stable_bpm
            ):
                val *= 2.0
            # Reject sudden >10% jumps unless sustained for 4+ consecutive readings
            if abs(val - self._stable_bpm) > 0.10 * self._stable_bpm:
                self._bpm_outlier_count += 1
                if self._bpm_outlier_count < 4:
                    return self._stable_bpm
                self._bpm_outlier_count = 0
                self._bpm_history.clear()
            else:
                self._bpm_outlier_count = 0

        self._bpm_history.append(val)
        if len(self._bpm_history) < 3 and self._stable_bpm is None:
            return None
        med = float(np.median(self._bpm_history))
        if self._stable_bpm is None:
            self._stable_bpm = round(med, 1)
        elif abs(med - self._stable_bpm) >= 0.4:
            self._stable_bpm = round(
                self._stable_bpm + 0.25 * (med - self._stable_bpm), 1
            )
        return self._stable_bpm

    @cache  # noqa: B019
    def volume_beat_now(self):
        """
        Returns True if a beat is expected now based on volume of the beat freq region.
        Couples rolling baseline window & refractory lockout to active BPM when available.
        """

        time_now = time.monotonic()
        want = getattr(self.melbanks, "want", None)
        if callable(want):
            want(0)
        mels = self.melbanks.melbanks
        if not mels:
            return False
        melbank = mels[0][self.beat_min_mel_index : self.beat_max_mel_index]
        if len(melbank) == 0:
            return False
        beat_power = np.sum(melbank)
        melbank_max = np.max(melbank)

        # Scale rolling baseline window to ~1 beat when BPM is known (clamped 0.2s..1.0s)
        eff_bpm = self._effective_bpm()
        if eff_bpm > 0.0:
            beat_sec = 60.0 / eff_bpm
            target_len = max(
                int(self._config.sample_rate * 0.2),
                min(int(self._config.sample_rate * 1.0), round(self._config.sample_rate * beat_sec)),
            )
        else:
            beat_sec = 0.0
            target_len = int(self._config.sample_rate * 0.2)
        if target_len != self.beat_power_history_len:
            self.beat_power_history_len = target_len
            self.beat_power_history = deque(self.beat_power_history, maxlen=target_len)

        # calculates the % difference of the first value of the channel to the average for the channel
        hist_sum = sum(self.beat_power_history)
        if hist_sum > 0:
            difference = (
                beat_power * len(self.beat_power_history) / hist_sum
                - 1
            )
        else:
            difference = 0

        self.beat_power_history.appendleft(beat_power)

        beat_thresh = float(getattr(self._config, "beat_threshold", self.beat_min_amplitude))
        vol = self.volume(filtered=True)
        if vol is None or vol <= self._config.min_volume:
            return False

        lockout_pct = float(getattr(self._config, "beat_lockout_pct", 65.0))
        min_gap = self.beat_min_time_since
        if eff_bpm > 0.0 and lockout_pct > 0.0:
            min_gap = max(min_gap, beat_sec * (lockout_pct / 100.0))

        # Zero-window-delay time-domain IIR kick trigger (~30-40 ms faster than FFT window)
        # combined with melbank confirmation as a fallback for soft sub kicks.
        iir_rms = float(getattr(self, "_iir_kick_rms", 0.0))
        iir_norm = float(getattr(self, "_iir_kick_norm", 0.0))
        iir_diff = float(getattr(self, "_iir_kick_diff", 0.0))
        bass_env_fast = float(getattr(self, "_bass_env_fast", 0.0))
        bass_raw_now = float(getattr(self, "_bass_energy_raw", 0.0))
        bass_full_raw_now = float(getattr(self, "_bass_energy_full_raw", 0.0))
        has_raw_low = (
            iir_rms >= 0.004
            or bass_env_fast >= 0.004
            or bass_raw_now >= 0.003
            or bass_full_raw_now >= 0.003
        )
        iir_beat_hit = (
            iir_rms >= 0.008
            and iir_diff >= self.beat_min_percent_diff * 1.1
            and iir_norm >= beat_thresh
        )
        fft_beat_hit = (
            has_raw_low
            and difference >= self.beat_min_percent_diff
            and melbank_max >= beat_thresh
        )

        if (iir_beat_hit or fft_beat_hit) and time_now - self.beat_prev_time > min_gap:
            was_gated = self.bass_gate_active()
            gate_thresh = float(
                getattr(self._config, "beat_gate_threshold", 0.35)
            )
            gate_target = str(
                getattr(self._config, "beat_gate_target", "beat_and_bass")
            )
            gate_mode = str(
                getattr(self._config, "beat_gate_mode", "hybrid")
            )
            strong_iir_drop = (
                was_gated
                and gate_mode == "hybrid"
                and iir_beat_hit
                and iir_norm >= max(beat_thresh, 0.85)
                and iir_diff >= 1.2
            )
            with self._get_energy_lock():
                energy_long = float(getattr(self, "_energy_long", 0.0))
                bass_raw = float(getattr(self, "_bass_energy_raw", 0.0))
                bass_share = float(getattr(self, "_bass_share", 0.5))
                raw_share = float(getattr(self, "_raw_bass_share", bass_share))
                real_drop_hit = (
                    bass_raw >= max(0.02, energy_long * 0.85)
                    or strong_iir_drop
                )
                # Reject AGC-amplified low-end bleed during breakdowns or
                # low-energy sections so it cannot spuriously refresh
                # _last_beat_ts and keep resetting the gate delay timer.
                # Bypass for strong zero-latency IIR drop kicks (which fire
                # 30-40ms before the FFT melbank bass_raw catches up).
                if (
                    not strong_iir_drop
                    and energy_long >= 0.005
                    and bass_raw < energy_long * 0.45
                ):
                    return False
                if gate_mode == "beat_timer":
                    self._last_beat_ts = time_now
                    self._gate_is_open = True
                    self._gate_want_close_since = 0.0
                    self.beat_prev_time = time_now
                    return True
                if (
                    was_gated
                    and not real_drop_hit
                    and bass_share < gate_thresh * 0.65
                ):
                    return False
                # When the gate is already open in Groove (hybrid) mode and
                # bass_share is below gate_thresh with no rhythmic groove, do
                # not let a stray beat refresh _last_beat_ts and keep
                # resetting _gate_want_close_since for 1.6s.
                bass_punch = float(getattr(self, "_bass_punch", 0.0))
                if (
                    was_gated
                    or gate_mode != "hybrid"
                    or bass_share >= gate_thresh
                    or bass_punch >= 0.20
                ):
                    self._last_beat_ts = time_now
                # Only snap-reopen a *closed* gate here; when the gate is already
                # open, let _update_gate_state_locked() enforce beat_gate_delay
                # instead of letting stray beats wipe _gate_want_close_since while
                # bass_share is below gate_thresh.
                if (
                    was_gated
                    and real_drop_hit
                    and (
                        strong_iir_drop
                        or (
                            gate_mode == "hybrid"
                            and raw_share >= gate_thresh * 0.65
                        )
                        or raw_share >= gate_thresh
                        or bass_share >= gate_thresh
                    )
                ):
                    self._gate_is_open = True
                    self._gate_want_close_since = 0.0
                    if strong_iir_drop:
                        # Give the 4096-sample FFT melbank ~120ms to catch up
                        # so beat_gate_delay == 0 doesn't re-close on the next frame.
                        self._iir_drop_grace_until = time_now + 0.12
            allowed = not (
                was_gated
                and gate_target in ("beat_only", "beat_and_bass")
                and not real_drop_hit
                and bass_share < gate_thresh
            )
            if allowed:
                self.beat_prev_time = time_now
            return allowed
        else:
            return False

    def _update_energy_envelope(self, now: float | None = None) -> None:
        with self._get_energy_lock():
            cur_now = time.monotonic() if now is None else now
            dt = min(0.2, max(0.001, cur_now - self._energy_last_ts))
            self._energy_last_ts = cur_now

            vol = self.volume(filtered=True)
            mels = self.melbanks.melbanks
            melbank = (
                mels[0][self.beat_min_mel_index : self.beat_max_mel_index]
                if mels
                else np.empty(0)
            )
            # Undo MelbankProcessor's per-frame mel_gain normalization so quiet
            # breakdowns aren't scaled back up to 1.0 when mel_gain decays.
            procs = getattr(self.melbanks, "melbank_processors", None)
            mel_gain = 1.0
            if procs:
                mg = getattr(getattr(procs[0], "mel_gain", None), "value", None)
                if mg is not None and math.isfinite(float(mg)):
                    mel_gain = max(1e-6, float(mg))
            mel_mean = float(np.mean(melbank)) if len(melbank) > 0 else 0.0
            if not math.isfinite(mel_mean):
                mel_mean = 0.0
            bass = mel_mean * mel_gain
            if not math.isfinite(bass):
                bass = 0.0

            # Compute AGC-invariant Bass Share (0.0..1.0) on full-spectrum
            # melbank: mel_gain cancels out in bass / (bass + mids_highs).
            # Require a minimal raw low-end floor (from IIR kick, beat-slice
            # melbank 0, or un-normalized full-band bass) so mel_gain-boosted
            # room/hum noise when no music is playing cannot report high Share.
            b_mean = 0.0
            r_mean = 0.0
            full_bass_raw = 0.0
            has_full_mb = bool(mels) and len(self.freq_mel_indexes) >= 4
            if has_full_mb:
                full_mb = mels[-1]
                bass_end = self.freq_mel_indexes[0]
                high_end = self.freq_mel_indexes[3]
                bass_slice = full_mb[0:bass_end]
                rest_slice = full_mb[bass_end:high_end]
                b_mean = float(np.mean(bass_slice)) if len(bass_slice) > 0 else 0.0
                r_mean = float(np.mean(rest_slice)) if len(rest_slice) > 0 else 0.0
                if not math.isfinite(b_mean):
                    b_mean = 0.0
                if not math.isfinite(r_mean):
                    r_mean = 0.0
                full_mel_gain = 1.0
                if procs:
                    fmg = getattr(
                        getattr(procs[-1], "mel_gain", None), "value", None
                    )
                    if fmg is not None and math.isfinite(float(fmg)):
                        full_mel_gain = max(1e-6, float(fmg))
                full_bass_raw = b_mean * full_mel_gain
                if not math.isfinite(full_bass_raw):
                    full_bass_raw = 0.0

            # Keep _bass_energy_raw on the same mels[0] scale as _energy_short /
            # _energy_long so ratio & drop comparisons are always apples-to-apples.
            self._bass_energy_raw = bass
            self._bass_energy_full_raw = full_bass_raw
            bass_env_fast = float(getattr(self, "_bass_env_fast", 0.0))
            has_raw_bass = (
                bass_env_fast >= 0.004
                or bass >= 0.003
                or full_bass_raw >= 0.003
            )
            raw_share = 0.0
            if has_raw_bass and has_full_mb:
                denom = b_mean + r_mean
                if denom > 1e-6:
                    raw_share = max(0.0, min(1.0, b_mean / denom))
            elif has_raw_bass and len(melbank) > 0:
                raw_share = max(0.0, min(1.0, mel_mean))
            self._raw_bass_share = raw_share

            gate_thresh = float(
                getattr(self._config, "beat_gate_threshold", 0.35)
            )

            if vol is None or vol <= self._config.min_volume:
                if self._quiet_since == 0.0:
                    self._quiet_since = cur_now
                self._quiet_groove_since = 0.0
                self._bass_share *= math.exp(-dt / 1.0)
                self._energy_short *= math.exp(-dt / 1.0)
                self._energy_long *= math.exp(-dt / 20.0)
                self._breakdown_hold = False
                self._breakdown_since = 0.0
                if cur_now >= self._drop_until:
                    self._energy_state = "normal"
                self._bass_ratio = min(
                    4.0, max(0.0, self._energy_short / max(1e-4, self._energy_long))
                )
                self._update_gate_state_locked(cur_now)
                return

            self._quiet_since = 0.0
            # Fast attack (0.18s) so drops snap open; smooth decay (1.6s) so
            # gaps between individual kicks stay steady instead of pumping.
            share_tau = 0.18 if raw_share > self._bass_share else 1.6
            alpha_share = 1.0 - math.exp(-dt / share_tau)
            self._bass_share += alpha_share * (raw_share - self._bass_share)

            bass_punch = float(getattr(self, "_bass_punch", 0.5))
            groove_present = (
                has_raw_bass
                and self._bass_share >= gate_thresh
                and bass_punch >= 0.25
            )

            alpha_short = 1.0 - math.exp(-dt / 1.0)
            alpha_long = 1.0 - math.exp(-dt / 12.0)
            self._energy_short += alpha_short * (bass - self._energy_short)
            provisional_ratio = min(
                4.0, max(0.0, self._energy_short / max(1e-4, self._energy_long))
            )
            # Pause long-term bass decay during breakdowns & severe dips (< 0.35)
            # so _energy_long remembers the real drop level instead of drifting
            # down mid-breakdown. When a real quieter groove is playing, adapt
            # smoothly so mixing from a loud track into a quieter track never
            # locks the gate.
            if self._energy_state != "breakdown":
                if self._energy_long < 0.005 or provisional_ratio >= 0.55:
                    self._energy_long += alpha_long * (bass - self._energy_long)
                elif groove_present:
                    self._energy_long += (alpha_long * 0.60) * (
                        bass - self._energy_long
                    )
                elif provisional_ratio >= 0.35:
                    self._energy_long += (alpha_long * 0.25) * (
                        bass - self._energy_long
                    )

            ratio = min(
                4.0, max(0.0, self._energy_short / max(1e-4, self._energy_long))
            )
            self._bass_ratio = ratio

            if cur_now < self._drop_until:
                self._energy_state = "drop"
                self._breakdown_hold = False
                self._quiet_groove_since = 0.0
            elif self._energy_state == "breakdown":
                if bass >= max(0.02, self._energy_long * 0.85) or ratio >= 0.90:
                    if cur_now >= self._drop_cooldown_until:
                        self._energy_state = "drop"
                        self._drop_until = cur_now + 1.2
                        self._drop_cooldown_until = cur_now + 4.0
                    else:
                        self._energy_state = "normal"
                    self._breakdown_since = 0.0
                    self._quiet_groove_since = 0.0
                    self._breakdown_hold = False
                    self._energy_short = max(self._energy_short, bass)
                elif groove_present:
                    # A sustained kicking groove at a lower absolute level
                    # (e.g. mixing from a loud banger into a quieter track)
                    # exits breakdown cleanly after 2.5s and re-anchors baseline.
                    if self._quiet_groove_since == 0.0:
                        self._quiet_groove_since = cur_now
                    elif (cur_now - self._quiet_groove_since) >= 2.5:
                        self._energy_state = "normal"
                        self._breakdown_hold = False
                        self._breakdown_since = 0.0
                        self._quiet_groove_since = 0.0
                        self._energy_long = max(self._energy_short, bass)
                        self._bass_ratio = 1.0
                else:
                    self._quiet_groove_since = 0.0
                    if (
                        self._breakdown_since > 0.0
                        and (cur_now - self._breakdown_since) > 45.0
                    ):
                        self._energy_state = "normal"
                        self._breakdown_hold = False
                        self._breakdown_since = 0.0
                        self._energy_long = self._energy_short
            else:
                self._quiet_groove_since = 0.0
                if self._energy_long >= 0.01 and ratio < 0.35 and not groove_present:
                    if self._breakdown_since == 0.0:
                        self._breakdown_since = cur_now
                    if cur_now - self._breakdown_since >= 2.5:
                        self._energy_state = "breakdown"
                        self._breakdown_hold = True
                    else:
                        self._energy_state = "normal"
                        self._breakdown_hold = False
                else:
                    self._breakdown_since = 0.0
                    self._energy_state = "normal"
                    self._breakdown_hold = False

            self._update_gate_state_locked(cur_now)

        # Keep Auto BPM advancing even when no GRAPH_UPDATE WebSocket client is connected.
        if getattr(self, "_tempo", None) is not None:
            self.detected_bpm()

    def _update_gate_state_locked(self, cur_now: float) -> None:
        """Update stateful Groove/Breakdown Gate with hysteresis and full Gate Delay hold.

        Must be called while holding `self._get_energy_lock()`.
        """
        gate_delay = float(getattr(self._config, "beat_gate_delay", 5.0))
        gate_thresh = float(getattr(self._config, "beat_gate_threshold", 0.35))
        mode = str(getattr(self._config, "beat_gate_mode", "hybrid"))
        quiet_hold = min(1.5, max(0.3, gate_delay)) if gate_delay > 0.0 else 0.3
        reopen_thresh = min(0.95, gate_thresh + 0.05)

        if self._quiet_since > 0.0 and (cur_now - self._quiet_since) >= quiet_hold:
            self._gate_is_open = False
            self._gate_want_close_since = 0.0
            return

        beat_recent = (
            self._last_beat_ts > 0.0
            and (cur_now - self._last_beat_ts) <= 1.6
        )
        beat_timer_recent = (
            self._last_beat_ts > 0.0
            and (cur_now - self._last_beat_ts) <= max(1.5, gate_delay)
        )
        bass_punch = float(getattr(self, "_bass_punch", 0.5))
        bass_env_fast = float(getattr(self, "_bass_env_fast", 0.0))
        bass_full_raw = float(getattr(self, "_bass_energy_full_raw", 0.0))
        has_bass_signal = (
            bass_env_fast >= 0.004
            or self._bass_energy_raw >= 0.003
            or bass_full_raw >= 0.003
        )
        has_groove = beat_recent or bass_punch >= 0.20
        ratio_collapsed = (
            self._energy_long >= 0.005 and self._bass_ratio < 0.48
        )
        in_breakdown = self._energy_state == "breakdown"

        if mode == "beat_timer":
            keep_open = (
                beat_timer_recent
                if gate_delay > 0.0
                else (has_bass_signal and self._bass_share >= gate_thresh)
            )
            can_reopen = (
                (
                    self._last_beat_ts > 0.0
                    and (cur_now - self._last_beat_ts) <= 1.0
                )
                if gate_delay > 0.0
                else (has_bass_signal and self._bass_share >= reopen_thresh)
            )
        elif mode == "energy":
            # Pure AGC-invariant Bass Share comparison (steady basslines & quieter
            # tracks with strong low-end share stay open).
            keep_open = has_bass_signal and self._bass_share >= gate_thresh
            can_reopen = self._energy_state == "drop" or (
                has_bass_signal and self._bass_share >= reopen_thresh
            )
        else:
            # Hybrid (Groove): keep open while Bass Share >= Gate TRH AND
            # rhythmic groove/punch is present (so sustained DnB/techno sub
            # or Reese drone pads without drums close cleanly after Gate Delay).
            keep_open = (
                has_bass_signal
                and not in_breakdown
                and not ratio_collapsed
                and (
                    (self._bass_share >= gate_thresh and has_groove)
                    or (beat_recent and self._bass_share >= gate_thresh * 0.80)
                )
            )
            # Proper hysteresis: reopening on recent beats requires >= 0.90x
            # gate_thresh (higher than keep_open's 0.80x) and non-collapsed ratio.
            can_reopen = (
                self._energy_state == "drop"
                or (
                    has_bass_signal
                    and not in_breakdown
                    and not ratio_collapsed
                    and self._bass_share >= reopen_thresh
                    and has_groove
                )
                or (
                    has_bass_signal
                    and not in_breakdown
                    and not ratio_collapsed
                    and self._last_beat_ts > 0.0
                    and (cur_now - self._last_beat_ts) <= 1.2
                    and self._bass_share >= gate_thresh * 0.90
                )
            )

        if getattr(self, "_gate_is_open", True):
            in_iir_drop_grace = cur_now < getattr(self, "_iir_drop_grace_until", 0.0)
            if keep_open or in_iir_drop_grace:
                self._gate_want_close_since = 0.0
            elif mode == "beat_timer" and gate_delay > 0.0:
                # beat_timer_recent already enforced the full gate_delay window
                # since _last_beat_ts; close immediately without double-counting.
                self._gate_is_open = False
                self._gate_want_close_since = 0.0
            else:
                if self._gate_want_close_since == 0.0:
                    self._gate_want_close_since = cur_now
                if (
                    gate_delay <= 0.0
                    or (cur_now - self._gate_want_close_since) >= gate_delay
                ):
                    self._gate_is_open = False
                    self._gate_want_close_since = 0.0
        elif can_reopen:
            self._gate_is_open = True
            self._gate_want_close_since = 0.0

    def energy_state(self) -> str:
        with self._get_energy_lock():
            return self._energy_state

    def drop_now(self) -> bool:
        with self._get_energy_lock():
            return self._energy_state == "drop"

    def bass_ratio(self) -> float:
        with self._get_energy_lock():
            return round(float(self._bass_ratio), 2)

    def bass_share(self) -> float:
        """Return smoothed AGC-invariant low-end share (0.0..1.0)."""
        with self._get_energy_lock():
            return round(float(getattr(self, "_bass_share", 0.5)), 3)

    def bass_punch(self) -> float:
        """Return smoothed rhythmic bass modulation index (0.0=flat drone, 1.0=punchy kicks)."""
        with self._get_energy_lock():
            return round(float(getattr(self, "_bass_punch", 0.5)), 3)

    def gate_flash_scale(self) -> float:
        """Return smooth flash attenuation multiplier (0.0..1.0) driven by the Groove/Breakdown Gate."""
        with self._get_energy_lock():
            return float(getattr(self, "_gate_flash_scale", 1.0))

    def gate_sputter_scale(self) -> float:
        """Return smooth fluorescent sputter/flicker attenuation (1.0 when Sputter inhibit is off)."""
        if not bool(getattr(self._config, "beat_gate_inhibit_sputter", True)):
            return 1.0
        return self.gate_flash_scale()

    def gate_spark_scale(self) -> float:
        """Return smooth spark/sparkle attenuation (1.0 when Sparks inhibit is off)."""
        if not bool(getattr(self._config, "beat_gate_inhibit_sparks", False)):
            return 1.0
        return self.gate_flash_scale()

    def breakdown_glow(self) -> float:
        """Return smooth 0.0..1.0 glow factor (1.0 when breakdown/groove gate is active)."""
        with self._get_energy_lock():
            return float(getattr(self, "_breakdown_glow", 0.0))

    def bass_present(self) -> bool:
        """Return True when real groove/bass is present according to beat_gate_mode."""
        with self._get_energy_lock():
            return bool(getattr(self, "_gate_is_open", True))

    def bass_gate_active(self) -> bool:
        """Return True when the bass gate is enabled and actively damping."""
        target = str(getattr(self._config, "beat_gate_target", "beat_and_bass"))
        if target == "off" or not getattr(self._config, "beat_bass_gate", True):
            return False
        return not self.bass_present()

    def reset_energy_envelope(self) -> None:
        """Reset short/long bass energy envelopes and drop/breakdown state."""
        with self._get_energy_lock():
            self._energy_short = 0.0
            self._energy_long = 0.0
            self._energy_state = "normal"
            self._breakdown_since = 0.0
            self._drop_until = 0.0
            self._drop_cooldown_until = 0.0
            self._energy_last_ts = time.monotonic()
            self._bass_ratio = 1.0
            self._bass_energy_raw = 0.0
            self._bass_energy_full_raw = 0.0
            self._bass_share = 0.5
            self._raw_bass_share = 0.5
            self._quiet_since = 0.0
            self._quiet_groove_since = 0.0
            self._gate_flash_scale = 1.0
            self._breakdown_glow = 0.0
            self._gate_scale_last_ts = time.monotonic()
            self._last_beat_ts = 0.0
            self._gate_is_open = True
            self._gate_want_close_since = 0.0
            self._breakdown_hold = False
            self._bass_punch = 0.5
            self._bass_env_fast = 0.0
            self._bass_env_floor = 0.0
            self._iir_kick_peak = 0.02
            self._iir_kick_rms = 0.0
            self._iir_kick_norm = 0.0
            self._iir_kick_diff = 0.0
            if hasattr(self, "_iir_kick_history"):
                self._iir_kick_history.clear()

    def freq_power(self):
        # Compute 5 band powers on the full-spectrum melbank:
        # [0] beat, [1] bass, [2] low_mids, [3] high_mids, [4] high
        mel_lock = getattr(self.melbanks, "_lock", None)
        if mel_lock is not None:
            with mel_lock:
                mels = self.melbanks.melbanks
                if mels:
                    want = getattr(self.melbanks, "want", None)
                    if callable(want):
                        want(len(mels) - 1)
                melbank = mels[-1].copy() if mels else None
                pack = getattr(self, "_band_weight_pack", None)
                indexes = self.freq_mel_indexes
                beat_min = self.beat_power_min_idx
                beat_max = self.beat_power_max_idx
        else:
            mels = self.melbanks.melbanks
            melbank = mels[-1] if mels else None
            pack = getattr(self, "_band_weight_pack", None)
            indexes = self.freq_mel_indexes
            beat_min = self.beat_power_min_idx
            beat_max = self.beat_power_max_idx

        if melbank is None:
            self.freq_power_raw[:] = 0.0
            self.freq_power_filter.update(self.freq_power_raw)
            return

        if pack is not None:
            weights, peak_mask = pack
        else:
            weights = getattr(self, "_band_weights", None)
            peak_mask = getattr(self, "_band_peak_mask", None)

        if weights is not None and weights.shape == (5, len(melbank)):
            mode = str(getattr(self._config, "band_power_mode", "mean"))
            if mode == "rms":
                self.freq_power_raw[:] = np.sqrt(
                    np.maximum(0.0, weights @ (melbank * melbank))
                )
            elif mode == "punch":
                rms = np.sqrt(np.maximum(0.0, weights @ (melbank * melbank)))
                if peak_mask is not None and peak_mask.shape == weights.shape:
                    peaks = np.max(melbank[None, :] * peak_mask, axis=1)
                else:
                    peaks = rms
                self.freq_power_raw[:] = 0.5 * rms + 0.5 * peaks
            else:
                self.freq_power_raw[:] = weights @ melbank
        else:
            beat_slice = melbank[beat_min:beat_max]
            bass_slice = melbank[0 : indexes[0]]
            low_mid_slice = melbank[indexes[0] : indexes[1]]
            high_mid_slice = melbank[indexes[1] : indexes[2]]
            high_slice = melbank[indexes[2] : indexes[3]]
            self.freq_power_raw[0] = (
                np.average(beat_slice) if len(beat_slice) else 0.0
            )
            self.freq_power_raw[1] = (
                np.average(bass_slice) if len(bass_slice) else 0.0
            )
            self.freq_power_raw[2] = (
                np.average(low_mid_slice) if len(low_mid_slice) else 0.0
            )
            self.freq_power_raw[3] = (
                np.average(high_mid_slice) if len(high_mid_slice) else 0.0
            )
            self.freq_power_raw[4] = (
                np.average(high_slice) if len(high_slice) else 0.0
            )
        gated = self.bass_gate_active()
        damp = float(getattr(self._config, "beat_gate_dampen", 0.2))
        target = str(getattr(self._config, "beat_gate_target", "beat_and_bass"))
        if gated:
            if target in ("beat_only", "beat_and_bass"):
                self.freq_power_raw[0] *= damp
            if target in ("bass_only", "beat_and_bass"):
                self.freq_power_raw[1] *= damp
        # Smoothly ramp gate_flash_scale so tube flashes calm down gracefully
        # on breakdowns and snap open immediately on drops.
        now_s = time.monotonic()
        with self._get_energy_lock():
            last_s = float(getattr(self, "_gate_scale_last_ts", now_s))
            dt_s = min(0.2, max(0.001, now_s - last_s))
            self._gate_scale_last_ts = now_s
            cur_scale = float(getattr(self, "_gate_flash_scale", 1.0))
            scale_target = (
                damp
                if (gated and target in ("beat_only", "beat_and_bass"))
                else 1.0
            )
            tau_s = 0.55 if scale_target < cur_scale else 0.12
            alpha_s = 1.0 - math.exp(-dt_s / tau_s)
            self._gate_flash_scale = cur_scale + alpha_s * (
                scale_target - cur_scale
            )
            cur_glow = float(getattr(self, "_breakdown_glow", 0.0))
            glow_target = 1.0 if gated else 0.0
            tau_g = 0.80 if glow_target > cur_glow else 0.20
            alpha_g = 1.0 - math.exp(-dt_s / tau_g)
            self._breakdown_glow = cur_glow + alpha_g * (glow_target - cur_glow)
        np.minimum(self.freq_power_raw, 1, out=self.freq_power_raw)
        self.freq_power_filter.update(self.freq_power_raw)

    def get_freq_power(self, i, filtered=True):
        if filtered:
            value = self.freq_power_filter.value[i]
        else:
            value = self.freq_power_raw[i]

        return value if not np.isnan(value) else 0.0

    def beat_power(self, filtered=True):
        """
        Returns a float (0<=x<=1) corresponding to the beat power
        """
        return self.get_freq_power(0, filtered)

    def bass_power(self, filtered=True):
        """
        Returns a float (0<=x<=1) corresponding to the bass power
        """
        return self.get_freq_power(1, filtered)

    def lows_power(self, filtered=True):
        """
        Returns a float (0<=x<=1) corresponding to the lows power.
        this is just the average of bass and beat power.
        """
        return (
            self.get_freq_power(0, filtered) + self.get_freq_power(1, filtered)
        ) * 0.5

    def low_mids_power(self, filtered=True):
        """
        Returns a float (0<=x<=1) corresponding to the lower mids power
        """
        return self.get_freq_power(2, filtered)

    def high_mids_power(self, filtered=True):
        """
        Returns a float (0<=x<=1) corresponding to the upper mids power
        """
        return self.get_freq_power(3, filtered)

    def mids_power(self, filtered=True):
        """
        Returns a float (0<=x<=1) corresponding to the combined mids power
        (average of lower and upper mids for backwards compatibility).
        """
        return (
            self.get_freq_power(2, filtered) + self.get_freq_power(3, filtered)
        ) * 0.5

    def high_power(self, filtered=True):
        """
        Returns a float (0<=x<=1) corresponding to the highs power
        """
        return self.get_freq_power(4, filtered)

    @cache  # noqa: B019
    def bar_oscillator(self):
        """
        Returns a float (0<=x<4) corresponding to the position of the beat
        tracker in the musical bar (4 beats)
        This is synced and quantized to the bpm of whatever is playing.
        While the beat number might not necessarily be accurate, the
        relative position of the tracker between beats will be quite accurate.

        NOTE: currently this makes no attempt to guess which beat is the first
        in the bar. It simple counts to four with each beat that is detected.
        The actual value of the current beat in the bar is completely arbitrary,
        but in time with each beat.

        0           1           2           3
        {----------time for one bar---------}
               ^    -->      -->      -->
            value of
        beat grid pointer
        """
        # update tempo and oscillator
        # print(self._tempo.get_delay_s())
        beat_now = self.bpm_beat_now()  # runs the tracker on this frame
        if self._phase_oscillator:
            oscillator = self._phase_bar_oscillator()
            if oscillator is not None:
                return oscillator
        if beat_now:
            self.beat_counter = (self.beat_counter + 1) % 4
            self.beat_period = self._tempo.get_period_s()
            # print("beat at:", self._tempo.get_delay_s())
            self.beat_timestamp = time.time()
            oscillator = self.beat_counter
        else:
            beat_period = self.beat_period
            if beat_period <= 0:
                return self.beat_counter
            time_since_beat = time.time() - self.beat_timestamp
            oscillator = (
                1 - (beat_period - time_since_beat) / beat_period
            ) + self.beat_counter
            # ensure it's between [0 and 4). useful when audio cuts
            oscillator = oscillator % 4
        return oscillator

    # In beats: a smaller step back of aubio's phase is held, not drawn.
    _PHASE_HOLD = 0.15

    def _phase_bar_oscillator(self):
        """
        The bar oscillator from aubio's beat phase, or None while aubio has no
        phase (no tempo found yet, or silence), when the beat counting above
        takes over from where the phase left it.

        The phase is in [0, 1) and 0 on the beat, so the beat count moves on
        when it wraps. It is estimated afresh every frame and often steps back
        a little (a median of 0.03-0.09 beat on drum recordings): a step back
        smaller than _PHASE_HOLD is noise, and the oscillator holds still
        until the phase passes it again. A larger step back is a re-sync and
        is followed; across 0 it takes the count back too, so the oscillator
        never jumps by a whole beat.
        """
        with self._get_analysis_lock():
            phase = float(self._tempo.get_phase())
            if phase == 0.0 and self._tempo.get_pulse() == 0.0:
                # aubio reports a phase of 0 with a pulse of 0 only when it has
                # none: on the beat (phase 0) the pulse is 1.
                self._last_phase = None
                self._phase_shown = None
                return None
            # Wraps are counted on _phase_count from the previous frame's phase,
            # holds from the value shown, so a re-sync after a hold is not read as
            # a wrap. beat_counter and beat_timestamp follow only what is shown,
            # so the counting fallback carries on from there.
            last = self._last_phase
            if last is None:
                self._phase_count = self.beat_counter
            elif last - phase > 0.5:
                self._phase_count = (self._phase_count + 1) % 4
            elif phase - last > 0.5:
                self._phase_count = (self._phase_count - 1) % 4
            self._last_phase = phase
            position = self._phase_count + phase
            shown = self._phase_shown
            if shown is not None:
                step = (position - shown + 2.0) % 4.0 - 2.0
                if -self._PHASE_HOLD < step < 0.0:
                    # The counting fallback goes on from the held value, now.
                    self.beat_timestamp = time.time() - (shown % 1.0) * self.beat_period
                    return shown
            self._phase_shown = position
            self.beat_counter = self._phase_count
            # Where the counting fallback starts from if the phase drops out.
            self.beat_period = self._tempo.get_period_s()
            self.beat_timestamp = time.time() - phase * self.beat_period
            return position

    def beat_oscillator(self):
        """
        returns a float (0<=x<1) corresponding to the relative position of the
        bar oscillator in the current beat.

        0                0.5                 <1
        {----------time for one beat---------}
               ^    -->      -->      -->
            value of
           oscillator
        """
        return self.bar_oscillator() % 1


@Effect.no_registration
class AudioReactiveEffect(Effect):
    """
    Base for audio reactive effects. This really just subscribes
    to the melbank input source and forwards input along to the
    subclasses. This can be expanded to do the common r/g/b filters.
    """

    # this can be used by inheriting classes for power func selection in schema
    # see magnitude or scan effect for examples
    POWER_FUNCS_MAPPING: ClassVar[dict[str, str]] = {
        "Beat": "beat_power",
        "Bass": "bass_power",
        "Lows (beat+bass)": "lows_power",
        "Low Mids": "low_mids_power",
        "High Mids": "high_mids_power",
        "Mids": "mids_power",
        "High": "high_power",
    }

    def __init__(self, ledfx, config):
        super().__init__(ledfx, config)
        # protect against possible deactivate race condition
        self.audio = None
        # The melbanks the cached band indexes below were worked out for.
        self._indexed_melbanks: Melbanks | None = None
        self._melbank_cache_lock = threading.Lock()
        self._melbank_cache: dict[tuple[bool, int], np.ndarray] = {}

    def activate(self, channel):
        _LOGGER.info("Activating AudioReactiveEffect.")
        super().activate(channel)

        if not self._ledfx.audio or id(AudioAnalysisSource) != id(
            self._ledfx.audio.__class__
        ):
            self._ledfx.audio = AudioAnalysisSource(
                self._ledfx, self._ledfx.config.audio.model_dump()
            )

        self.audio = self._ledfx.audio
        self._ledfx.audio.subscribe(self._audio_data_updated)

    def deactivate(self):
        _LOGGER.info("Deactivating AudioReactiveEffect.")

        self._active = False

        if self.audio:
            self.audio.unsubscribe(self._audio_data_updated)
        self.audio = None
        self.clear_melbank_freq_props()
        super().deactivate()

    def create_filter(self, alpha_decay, alpha_rise):
        # TODO: Since most effects reuse the same general filters it would be
        # nice for all that computation to be shared. This mean that shared
        # filters are needed, or if there is really just a small set of filters
        # that those get added to the Melbank input source instead.
        return ExpFilter(alpha_decay=alpha_decay, alpha_rise=alpha_rise)

    def _audio_data_updated(self):
        with self._melbank_cache_lock:
            self._melbank_cache.clear()
        with self.lock:
            if self.is_active and self.audio is not None:
                if self._indexed_melbanks is not self.audio.melbanks:
                    self.clear_melbank_freq_props()
                    self._indexed_melbanks = self.audio.melbanks
                self.audio_data_updated(self.audio)

    def audio_data_updated(self, data):
        """
        Callback for when the audio data is updated. Should
        be implemented by subclasses
        """

    def clear_melbank_freq_props(self):
        """
        Clears the cached data for selecting and interpolating melbank.
        Almost all the properties used to build the melbank are cached
        to try and ease computational load.
        """
        with self._melbank_cache_lock:
            for prop in [
                "_selected_melbank",
                "_melbank_min_idx",
                "_melbank_max_idx",
                "_input_mel_length",
            ]:
                # Not hasattr: it would work the value out first.
                self.__dict__.pop(prop, None)

            self._melbank_interp_linspaces.cache_clear()
            self._melbank_cache.clear()

    @cached_property
    def _selected_melbank(self):
        assert self.audio is not None
        max_freqs = getattr(
            self.audio.melbanks,
            "max_frequencies",
            self.audio.melbanks.melbanks_config.max_frequencies,
        )
        return next(
            (
                i
                for i, x in enumerate(max_freqs)
                if x >= self._virtual.frequency_range.max
            ),
            max(0, len(max_freqs) - 1),
        )

    @cached_property
    def _melbank_min_idx(self):
        procs = self.audio.melbanks.melbank_processors
        if not procs:
            return 0
        mb_idx = min(self._selected_melbank, len(procs) - 1)
        frequencies = procs[mb_idx].melbank_frequencies
        return next(
            (
                idx
                for idx, freq in enumerate(frequencies)
                if freq >= self._virtual.frequency_range.min
            ),
            max(0, len(frequencies) - 1),  # none reaches that high: the top band is nearest
        )

    @cached_property
    def _melbank_max_idx(self):
        procs = self.audio.melbanks.melbank_processors
        if not procs:
            return self._melbank_min_idx + 1
        mb_idx = min(self._selected_melbank, len(procs) - 1)
        freqs = procs[mb_idx].melbank_frequencies
        max_idx = next(
            (
                idx
                for idx, freq in enumerate(freqs)
                if freq >= self._virtual.frequency_range.max
            ),
            len(freqs),
        )
        # Ensure max_idx is always at least min_idx + 1 to prevent empty slices
        return max(max_idx, self._melbank_min_idx + 1)

    @cached_property
    def _input_mel_length(self):
        length = self._melbank_max_idx - self._melbank_min_idx
        # Ensure we have at least 1 frequency bin to avoid crashes
        if length < 1:
            _LOGGER.warning(
                "Frequency range %s-%sHz resulted in %s melbank bins. Adjusting to minimum of 1 bin. Consider using a wider frequency range.",
                self._virtual.frequency_range.min,
                self._virtual.frequency_range.max,
                length,
            )
            return 1
        return length

    @lru_cache(maxsize=16)  # noqa: B019
    def _melbank_interp_linspaces(self, size):
        old = np.linspace(0, 1, self._input_mel_length)
        new = np.linspace(0, 1, size)
        return (new, old)

    def melbank_no_nan(self, melbank):
        # Check for NaN values in the melbank array, replace with 0 in place
        # Difficult to determine why this happens, but it seems to be related to
        # the audio input device.
        # TODO: Investigate why NaNs are present in the melbank array for some people/devices
        if np.isnan(melbank).any():
            _LOGGER.warning(
                "NaN values detected in the melbank array and replaced with 0."
            )
            # Replace NaN values with 0
            np.nan_to_num(melbank, copy=False)

    def melbank(self, filtered=False, size=0):
        """
        This little bit of code pulls together information from the effect's
        virtual (which controls the audio frequency range), and uses that
        to deliver the melbank, correctly selected and interpolated, to the effect

        size, int      : interpolate the melbank to the target size. value of 0 is no interpolation
        filtered, bool : melbank with smoothed attack and decay
        """
        key = (bool(filtered), int(size))
        with self._melbank_cache_lock:
            cached = self._melbank_cache.get(key)
            if cached is not None:
                return cached.copy()

            audio = self.audio
            if audio is None:
                result = np.zeros(max(1, int(size)), dtype=np.float64)
                self._melbank_cache[key] = result
                return result.copy()

            mb = audio.melbanks
            want = getattr(mb, "want", None)
            if callable(want):
                want(self._selected_melbank)
            mels_tuple = mb.melbanks_filtered if filtered else mb.melbanks
            if not mels_tuple:
                result = np.zeros(max(1, int(size)), dtype=np.float64)
                self._melbank_cache[key] = result
                return result.copy()

            selected_idx = min(
                max(0, self._selected_melbank), len(mels_tuple) - 1
            )
            melbank_arr = mels_tuple[selected_idx]
            if len(melbank_arr) == 0:
                result = np.zeros(max(1, int(size)), dtype=np.float64)
                self._melbank_cache[key] = result
                return result.copy()

            min_idx = min(max(0, self._melbank_min_idx), len(melbank_arr) - 1)
            max_idx = max(min_idx + 1, min(self._melbank_max_idx, len(melbank_arr)))
            melbank = melbank_arr[min_idx:max_idx].copy()

            self.melbank_no_nan(melbank)

            if size and (len(melbank) != size):
                if len(melbank) == self._input_mel_length:
                    new_xp, old_xp = self._melbank_interp_linspaces(size)
                else:
                    old_xp = np.linspace(0, 1, len(melbank))
                    new_xp = np.linspace(0, 1, size)
                result = np.interp(new_xp, old_xp, melbank)
            else:
                result = melbank

            self._melbank_cache[key] = result
            return result.copy()

    def melbank_thirds(self, **kwargs):
        """
        Returns the melbank split into three sections (unequal length)
        Useful for effects that use lows, mids, and highs

        Returns three arrays guaranteed to be safe for max/mean operations
        (empty arrays replaced with array containing 0.0)
        """
        melbank = self.melbank(**kwargs)
        mel_length = len(melbank)
        splits = tuple(int(i * mel_length) for i in [0.2, 0.5])

        thirds = np.split(melbank, splits)

        # Ensure each third has at least one element to prevent NaN from max/mean
        # on empty arrays (can happen with very narrow frequency ranges)
        return tuple(arr if len(arr) > 0 else np.array([0.0]) for arr in thirds)


register_enum_source(
    "audio_devices",
    # Lambdas look the methods up at call time, so tests that patch them still work.
    # {**...} widens dict[int, str] to the dict[object, str] the source declares.
    EnumSource(
        options=lambda: {**AudioInputSource.input_devices()},
        validate=lambda v: AudioInputSource.device_index_validator(v),
    ),
)
register_enum_source("tempo_methods", EnumSource(options=lambda: tempo_methods()))
