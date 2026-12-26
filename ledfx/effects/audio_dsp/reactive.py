"""AudioReactiveEffect base class for audio-driven LED effects."""

from __future__ import annotations

import logging
import threading
from functools import cached_property, lru_cache
from typing import ClassVar

import numpy as np

from ledfx.effects import Effect
from ledfx.effects.math import ExpFilter
from ledfx.effects.melbank import Melbanks

_LOGGER = logging.getLogger(__name__)


@lru_cache(maxsize=64)
def _cached_melbank_interp_linspaces(
    input_len: int, size: int
) -> tuple[np.ndarray, np.ndarray]:
    old = np.linspace(0, 1, input_len)
    new = np.linspace(0, 1, size)
    return (new, old)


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

        from ledfx.effects.audio import AudioAnalysisSource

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

    def _melbank_interp_linspaces(self, size):
        return _cached_melbank_interp_linspaces(self._input_mel_length, size)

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
