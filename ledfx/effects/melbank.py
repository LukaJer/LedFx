import logging
import threading
import time
from collections import namedtuple
from math import exp, log

import aubio
import numpy as np

# import sounddevice as sd
from ledfx.configuration.models import (
    MelbankCollectionEntry,
    MelbankConfig,
    MelbanksConfig,
    replace_model,
)
from ledfx.effects import fast_blur_array, mel
from ledfx.effects.math import ExpFilter
from ledfx.events import Event, GraphUpdateEvent
from ledfx.utils import generate_id

# Since fft size and mic rate are tightly linked to melbank resolution,
# they're defined here and imported into ledfx.audio
# good to have it all in one place (and avoids circular imports)
# I've forced fft to use mic rate of 30000Hz even if mic is actually ~40000Hz.
# This increases frequency resolution a lot and reduces latency a bit,
# improved resolution is noticable for bass, where frequency differs by only 10s of Hz

# these parameters are hard coded and will break configs if changed

FFT_SIZE = 4096
MIC_RATE = 30000
MAX_FREQ = MIC_RATE // 2
MIN_FREQ = 20
MEL_MAX_FREQS = [350, 2000, MAX_FREQ]

FrequencyRange = namedtuple("FrequencyRange", "min,max")

FREQUENCY_RANGES = {
    "Ultra Low (1-20Hz)": FrequencyRange(1, 20),
    "Sub Bass (20-60Hz)": FrequencyRange(20, 60),
    "Bass (60-250Hz)": FrequencyRange(60, 250),
    "Low Midrange (250-500Hz)": FrequencyRange(250, 500),
    "Midrange (500Hz-2kHz)": FrequencyRange(500, 2000),
    "Upper Midrange (2Khz-4kHz)": FrequencyRange(2000, 4000),
    "High Midrange (4kHz-6kHz)": FrequencyRange(4000, 6000),
    "High Frequency (6kHz-24kHz)": FrequencyRange(6000, 24000),
}

LOWS_RANGE = f"Low ({MIN_FREQ}Hz-{MEL_MAX_FREQS[0]}Hz)"
MIDS_RANGE = f"Mid ({MEL_MAX_FREQS[0]}Hz-{MEL_MAX_FREQS[1]}Hz)"
HIGH_RANGE = f"High ({MEL_MAX_FREQS[1]}Hz-{MEL_MAX_FREQS[2]}Hz)"

FREQUENCY_RANGES_SIMPLE = {
    LOWS_RANGE: FrequencyRange(MIN_FREQ, MEL_MAX_FREQS[0]),
    MIDS_RANGE: FrequencyRange(MEL_MAX_FREQS[0], MEL_MAX_FREQS[1]),
    HIGH_RANGE: FrequencyRange(MEL_MAX_FREQS[1], MEL_MAX_FREQS[2]),
}

_LOGGER = logging.getLogger(__name__)


class MelbankProcessorConfig(MelbankConfig):
    """One melbank's config with the global melbanks settings applied.

    Runtime only: never persisted or served, so it adds no schema. The global
    settings arrive already checked by MelbanksConfig. Frozen (inherited):
    changes go through replace_model.
    """

    samples: int
    peak_isolation: float
    coeffs_type: str


class Melbank:
    """A single melbank"""

    def __init__(self, audio, config):
        """Initialize all the melbank related variables"""
        self._audio = audio
        self._config = MelbankProcessorConfig.model_validate(config)
        fft_size = int(
            getattr(getattr(audio, "_config", None), "fft_size", FFT_SIZE)
        )
        self._fft_bins = (fft_size // 2) + 1
        # adjustable power (peak isolation) based on parameter a (0-1)
        # a=0    -> linear response (filter bank value maps to itself)
        # a=0.4  -> roughly equivalent to filter_banks ** 2.0
        # a=0.6  -> roughly equivalent to filter_banks ** 3.0
        # a=1    -> no response (infinite power as filter bank value approaches 1)
        # https://www.desmos.com/calculator/xxa2l9radu
        self.power_factor = np.tan(0.5 * np.pi * (self._config.peak_isolation + 1) / 2)

        # Few difference coefficient types for experimentation
        if self._config.coeffs_type == "triangle":
            melbank_mel = np.linspace(
                aubio.hztomel(self._config.min_frequency),
                aubio.hztomel(self._config.max_frequency),
                self._config.samples + 2,
            )
            self.melbank_frequencies = np.array(
                [aubio.meltohz(mel) for mel in melbank_mel]
            ).astype(np.float32)

            self.filterbank = aubio.filterbank(self._config.samples, fft_size)
            self.filterbank.set_triangle_bands(self.melbank_frequencies, MIC_RATE)
            self.melbank_frequencies = self.melbank_frequencies[1:-1]

        if self._config.coeffs_type == "bark":
            melbank_bark = np.linspace(
                6.0 * np.arcsinh(self._config.min_frequency / 600.0),
                6.0 * np.arcsinh(self._config.max_frequency / 600.0),
                self._config.samples + 2,
            )
            self.melbank_frequencies = (600.0 * np.sinh(melbank_bark / 6.0)).astype(
                np.float32
            )

            self.filterbank = aubio.filterbank(self._config.samples, fft_size)
            self.filterbank.set_triangle_bands(self.melbank_frequencies, MIC_RATE)
            self.melbank_frequencies = self.melbank_frequencies[1:-1]

        # Slaney coefficients will always produce 40 samples spanning 133Hz to
        # 6000Hz
        if self._config.coeffs_type == "slaney":
            self.filterbank = aubio.filterbank(40, fft_size)
            self.filterbank.set_mel_coeffs_slaney(MIC_RATE)

            # Sanley frequencies are linear-log spaced where 133Hz to 1000Hz is linear
            # spaced and 1000Hz to 6000Hz is log spaced. It also produced a hardcoded
            # 40 samples.
            lowestFrequency = 133.3
            linearSpacing = 66.6666666
            logSpacing = 1.0711703
            linearFilters = 13
            logFilters = 27
            linearSpacedFreqs = (
                lowestFrequency + np.arange(0, linearFilters) * linearSpacing
            )
            logSpacedFreqs = linearSpacedFreqs[-1] * np.power(
                logSpacing, np.arange(1, logFilters + 1)
            )

            self._config = replace_model(self._config, samples=40)
            self.melbank_frequencies = np.hstack(
                (linearSpacedFreqs, logSpacedFreqs)
            ).astype(np.float32)

        # Standard mel coefficients
        if self._config.coeffs_type == "mel":
            self.filterbank = aubio.filterbank(self._config.samples, fft_size)
            self.filterbank.set_mel_coeffs(
                MIC_RATE,
                self._config.min_frequency,
                self._config.max_frequency,
            )

            # Frequencies wil be linearly spaced in the mel scale
            melbank_mel = np.linspace(
                aubio.hztomel(self._config.min_frequency),
                aubio.hztomel(self._config.max_frequency),
                self._config.samples,
            )
            self.melbank_frequencies = np.array(
                [aubio.meltohz(mel) for mel in melbank_mel]
            )

        # HTK mel coefficients
        if self._config.coeffs_type == "htk":
            self.filterbank = aubio.filterbank(self._config.samples, fft_size)
            self.filterbank.set_mel_coeffs_htk(
                MIC_RATE,
                self._config.min_frequency,
                self._config.max_frequency,
            )

            # Frequencies wil be linearly spaced in the mel scale
            melbank_mel = np.linspace(
                aubio.hztomel(self._config.min_frequency),
                aubio.hztomel(self._config.max_frequency),
                self._config.samples,
            )
            self.melbank_frequencies = np.array(
                [aubio.meltohz(mel) for mel in melbank_mel]
            )

        # Coefficients based on Scott's audio reactive led project
        if self._config.coeffs_type == "scott":
            (
                melmat,
                center_frequencies_hz,
                freqs,
            ) = mel.compute_melmat(
                num_mel_bands=self._config.samples,
                freq_min=self._config.min_frequency,
                freq_max=self._config.max_frequency,
                num_fft_bands=int(fft_size // 2) + 1,
                sample_rate=MIC_RATE,
            )
            self.filterbank = aubio.filterbank(self._config.samples, fft_size)
            self.filterbank.set_coeffs(melmat.astype(np.float32))
            self.melbank_frequencies = center_frequencies_hz

        # "Mel"-spacing based on Scott's audio reactive led project. This
        # should in theory be the same as the above, but there seems to be
        # slight differences. Leaving both for science!
        if self._config.coeffs_type == "scott_mel":

            def hertz_to_scott(freq):
                return 3340.0 * log(1 + (freq / 250.0), 9)

            def scott_to_hertz(scott):
                return 250.0 * (9 ** (scott / 3340.0)) - 250.0

            melbank_scott = np.linspace(
                hertz_to_scott(self._config.min_frequency),
                hertz_to_scott(self._config.max_frequency),
                self._config.samples + 2,
            )
            self.melbank_frequencies = np.array(
                [scott_to_hertz(scott) for scott in melbank_scott]
            ).astype(np.float32)

            self.filterbank = aubio.filterbank(self._config.samples, fft_size)
            self.filterbank.set_triangle_bands(self.melbank_frequencies, MIC_RATE)
            self.melbank_frequencies = self.melbank_frequencies[1:-1]

        # Modified scott_mel, spreads out the low range and compresses the
        # highs
        if self._config.coeffs_type == "matt_mel":

            def hertz_to_matt(freq):
                return 3700.0 * log(1 + (freq / 230.0), 12)

            def matt_to_hertz(matt):
                return 230.0 * (12 ** (matt / 3700.0)) - 230.0

            melbank_matt = np.linspace(
                hertz_to_matt(self._config.min_frequency),
                hertz_to_matt(self._config.max_frequency),
                self._config.samples + 2,
            )
            self.melbank_frequencies = np.array(
                [matt_to_hertz(matt) for matt in melbank_matt]
            ).astype(np.float32)

            self.filterbank = aubio.filterbank(self._config.samples, fft_size)
            self.filterbank.set_triangle_bands(self.melbank_frequencies, MIC_RATE)
            self.melbank_frequencies = self.melbank_frequencies[1:-1]

        if self._config.coeffs_type == "log_bass":

            def hertz_to_log_bass(freq: float) -> float:
                return log(1.0 + (freq / 60.0))

            def log_bass_to_hertz(val: float) -> float:
                return 60.0 * (exp(val) - 1.0)

            melbank_log = np.linspace(
                hertz_to_log_bass(self._config.min_frequency),
                hertz_to_log_bass(self._config.max_frequency),
                self._config.samples + 2,
            )
            self.melbank_frequencies = np.array(
                [log_bass_to_hertz(float(v)) for v in melbank_log]
            ).astype(np.float32)

            self.filterbank = aubio.filterbank(self._config.samples, fft_size)
            self.filterbank.set_triangle_bands(self.melbank_frequencies, MIC_RATE)
            self.melbank_frequencies = self.melbank_frequencies[1:-1]

        if self._config.coeffs_type == "fixed":
            ranges = FREQUENCY_RANGES.values()
            upper_edges_hz = np.zeros(len(ranges))
            lower_edges_hz = np.zeros(len(ranges))
            for idx, value in enumerate(ranges):
                lower_edges_hz[idx] = value.min
                upper_edges_hz[idx] = value.max

            (
                melmat,
                center_frequencies_hz,
                freqs,
            ) = mel.compute_melmat_from_range(
                lower_edges_hz=lower_edges_hz,
                upper_edges_hz=upper_edges_hz,
                num_fft_bands=int(fft_size // 2) + 1,
                sample_rate=MIC_RATE,
            )

            self._config = replace_model(
                self._config, samples=len(center_frequencies_hz)
            )
            self.filterbank = aubio.filterbank(self._config.samples, fft_size)
            self.filterbank.set_coeffs(melmat.astype(np.float32))
            self.melbank_frequencies = center_frequencies_hz

        if self._config.coeffs_type == "fixed_simple":
            ranges = FREQUENCY_RANGES_SIMPLE.values()
            upper_edges_hz = np.zeros(len(ranges))
            lower_edges_hz = np.zeros(len(ranges))
            for idx, value in enumerate(ranges):
                lower_edges_hz[idx] = value.min
                upper_edges_hz[idx] = value.max

            (
                melmat,
                center_frequencies_hz,
                freqs,  # noqa: RUF059
            ) = mel.compute_melmat_from_range(
                lower_edges_hz=lower_edges_hz,
                upper_edges_hz=upper_edges_hz,
                num_fft_bands=int(fft_size // 2) + 1,
                sample_rate=MIC_RATE,
            )

            self._config = replace_model(
                self._config, samples=len(center_frequencies_hz)
            )
            self.filterbank = aubio.filterbank(self._config.samples, fft_size)
            self.filterbank.set_coeffs(melmat.astype(np.float32))
            self.melbank_frequencies = center_frequencies_hz

        self.melbank_frequencies = self.melbank_frequencies.astype(int)

        # Normalize the filterbank triangles to a consistent height, the
        # default coeffs (for types other than legacy) will be normalized
        # by the triangles area which results in an uneven melbank
        if self._config.coeffs_type not in (
            "scott",
            "scott_mel",
            "matt_mel",
            "log_bass",
        ):
            coeffs = self.filterbank.get_coeffs()
            coeffs /= np.maximum(np.max(coeffs, axis=-1)[:, None], 1e-6)
            self.filterbank.set_coeffs(coeffs)
        elif self._config.coeffs_type in ("matt_mel", "log_bass"):
            # Area-normalized triangle bands can under-sample or miss FFT bins
            # at the low end (especially at fft_size=1024 where bin spacing is
            # 29.3 Hz), leaving dead gaps or sawtooth gain ripples. Smoothly
            # interpolate narrow (<2-bin) low-end bands across their two
            # bracketing FFT bins and equalize row sums to the median band area.
            coeffs = self.filterbank.get_coeffs().copy()
            row_sums = coeffs.sum(axis=-1)
            pos_sums = row_sums[row_sums > 0]
            if pos_sums.size > 0:
                target_sum = float(np.median(pos_sums))
                bin_hz = MIC_RATE / float(fft_size)
                n_bins = coeffs.shape[-1]
                for i in range(coeffs.shape[0]):
                    if np.count_nonzero(coeffs[i] > 0) < 2 and i < len(
                        self.melbank_frequencies
                    ):
                        pos = float(self.melbank_frequencies[i]) / bin_hz
                        lo = max(1, min(n_bins - 1, int(np.floor(pos))))
                        hi = max(1, min(n_bins - 1, lo + 1))
                        frac = max(0.0, min(1.0, pos - lo))
                        coeffs[i, :] = 0.0
                        if lo == hi:
                            coeffs[i, lo] = target_sum
                        else:
                            coeffs[i, lo] = target_sum * (1.0 - frac)
                            coeffs[i, hi] = target_sum * frac
                    elif row_sums[i] > 0:
                        coeffs[i, :] *= target_sum / row_sums[i]
                self.filterbank.set_coeffs(coeffs.astype(np.float32))

        # Find the indexes for each of the frequency ranges
        self.lows_index = self.mids_index = self.highs_index = 1
        for i in range(len(self.melbank_frequencies)):
            if self.melbank_frequencies[i] < FREQUENCY_RANGES_SIMPLE[LOWS_RANGE].max:
                self.lows_index = i + 1
            elif self.melbank_frequencies[i] < FREQUENCY_RANGES_SIMPLE[MIDS_RANGE].max:
                self.mids_index = i + 1
            elif self.melbank_frequencies[i] < FREQUENCY_RANGES_SIMPLE[HIGH_RANGE].max:
                self.highs_index = i + 1

        # Build up some of the common filters.
        # Shorter FFT windows (<= 1024) have less frame-to-frame overlap (~51% vs
        # ~76% at 2048) and sharper single-frame transient peaks. Soften release
        # decay (0 ms attack penalty) and tame single-frame mel_gain spikes.
        fast_fft = fft_size <= 1024
        self.mel_gain = ExpFilter(
            alpha_decay=0.01,
            alpha_rise=0.6 if fast_fft else 0.99,
        )
        self.mel_smoothing = ExpFilter(
            alpha_decay=0.45 if fast_fft else 0.7,
            alpha_rise=0.99,
        )
        self.common_filter = ExpFilter(alpha_decay=0.99, alpha_rise=0.01)
        self.diff_filter = ExpFilter(alpha_decay=0.15, alpha_rise=0.99)

    def __call__(self, frequency_domain, filter_banks, filter_banks_filtered):
        """
        computes the melbank curve for frequency domain .
        this function has been modified a bit to make sure all operations
        are applied to filter_banks in place
        """

        # Guard against transient size mismatch during live fft_size switches.
        if len(frequency_domain.norm) != self._fft_bins:
            return

        # Compute the filterbank from the frequency information.
        filter_banks[:] = self.filterbank(frequency_domain)

        np.power(
            filter_banks,
            self.power_factor,
            out=filter_banks,
        )

        # Avoid decaying mel_gain on null/all-zero frames (e.g. during silence
        # or min_volume transitions), which would otherwise amplify the next
        # faint noise blip to full scale.
        peak = float(np.max(fast_blur_array(filter_banks, sigma=1.0)))
        if peak > 1e-12:
            self.mel_gain.update(peak)
            mg_val = self.mel_gain.value
            gain = max(float(mg_val), 1e-6) if mg_val is not None else 1e-6
            filter_banks /= gain
        else:
            filter_banks[:] = 0.0
        filter_banks[:] = self.mel_smoothing.update(filter_banks)

        self.common_filter.update(filter_banks)
        filter_banks_filtered[:] = self.diff_filter.update(
            filter_banks - self.common_filter.value
        )


class Melbanks:
    """
    Creates a set of filterbanks to process FFT at different resolutions.
    A constant amount are used to ensure consistent performance.
    If each virtual had its own melbank, you could run into performance issues
    with a high number of virtuals.
    """

    DEFAULT_MELBANK_CONFIG = MelbankConfig().model_dump()

    # Broadcast every audio hop (60 Hz) when a UI listener is attached;
    # WebSocketConnection coalesces GRAPH_UPDATE via a latest-value-wins mailbox
    # so slow clients never build a backlog, and has_listeners() skips all work
    # when no UI is connected.
    GRAPH_BROADCAST_MIN_INTERVAL = 0.0

    def __init__(self, ledfx, audio, config):
        self._ledfx = ledfx
        self._audio = audio
        self._lock = threading.RLock()
        self._last_graph_emit: dict[int, float] = {}
        self.update_config(config)
        self.dev_enabled = self._ledfx.dev_enabled()

    def update_config(self, config):
        melbanks_config = MelbanksConfig.model_validate(config)
        # Global settings every melbank is built with; not editable per melbank,
        # so they are stripped from the melbank_collection config below.
        global_settings = melbanks_config.model_dump(
            include={"samples", "peak_isolation", "coeffs_type"}
        )
        with self._lock:
            existing_collection = [
                {"id": entry.id, "config": entry.config.model_dump()}
                for entry in self._ledfx.config.melbank_collection
            ]

        max_freqs = melbanks_config.max_frequencies
        min_freq = melbanks_config.min_frequency

        melbank_collection = []
        cleaned_melbank_collection = []
        melbank_processors = []

        for i, freq in enumerate(max_freqs):
            effective_max = max(1, freq)
            effective_min = min(min_freq, max(0, effective_max - 1))
            if i < len(existing_collection):
                entry = existing_collection[i]
                melbank_id = entry["id"]
                base_config = dict(entry["config"])
                base_config["min_frequency"] = effective_min
                base_config["max_frequency"] = effective_max
                melbank_config = {**base_config, **global_settings}
                _LOGGER.debug("Melbank %s loaded from config.", melbank_id)
            else:
                melbank_config = {
                    **self.DEFAULT_MELBANK_CONFIG,
                    "name": f"Melbank {i}",
                    "min_frequency": effective_min,
                    "max_frequency": effective_max,
                    **global_settings,
                }
                melbank_id = generate_id(melbank_config["name"])
                _LOGGER.debug("Melbank %s created from default config.", i)

            melbank = Melbank(self._audio, melbank_config)
            melbank_processors.append(melbank)
            melbank_collection.append(
                {"id": melbank_id, "config": melbank_config}
            )
            cleaned_melbank_collection.append(
                {
                    "id": melbank_id,
                    "config": {
                        k: v
                        for k, v in melbank_config.items()
                        if k not in global_settings
                    },
                }
            )

        validated_collection = [
            MelbankCollectionEntry.model_validate(entry)
            for entry in cleaned_melbank_collection
        ]
        # some useful info that will be accessed faster as variables
        mel_count = len(max_freqs)
        mel_len = melbanks_config.samples
        # set up melbank data buffers.
        # these are stored as numpy arrays in a tuple to allow direct access to the buffers
        melbanks = tuple(np.zeros(mel_len) for _ in range(mel_count))
        melbanks_filtered = tuple(np.zeros(mel_len) for _ in range(mel_count))
        minimum_volume = self._audio._config.min_volume

        with self._lock:
            self.melbanks_config = melbanks_config
            self.melbank_collection = melbank_collection
            self.melbank_processors = melbank_processors
            self.cleaned_melbank_collection = cleaned_melbank_collection
            self._ledfx.config.melbank_collection = validated_collection
            # Shared, not copied: MelbanksConfig is frozen.
            self._ledfx.config.melbanks = melbanks_config
            self.mel_count = mel_count
            self.mel_len = mel_len
            self.melbanks = melbanks
            self.melbanks_filtered = melbanks_filtered
            self.minimum_volume = minimum_volume
            if getattr(self._audio, "melbanks", None) is self:
                update_mels = getattr(
                    self._audio, "_update_melbank_freq_indexes", None
                )
                if callable(update_mels):
                    update_mels()
                else:
                    update_beat = getattr(
                        self._audio, "_update_beat_freq_indexes", None
                    )
                    if callable(update_beat):
                        update_beat()

        virtuals = getattr(self._ledfx, "virtuals", None)
        if virtuals is not None and hasattr(virtuals, "values"):
            for virtual in virtuals.values():
                for attr in ("active_effect", "_transition_effect"):
                    eff = getattr(virtual, attr, None)
                    clear_props = getattr(
                        eff, "clear_melbank_freq_props", None
                    )
                    if callable(clear_props):
                        clear_props()

    def __call__(self):
        # fastest way i could think of.
        # melbank function is directly referenced by the self.melbanks tuple.
        # melbank function is given the data buffer to operate directly on
        # rather than returning and assigning the data.
        with self._lock:
            procs = self.melbank_processors
            if not procs:
                return
            mels = self.melbanks
            mels_filtered = self.melbanks_filtered
            # Read audio.min_volume live so slider changes take effect
            # immediately and stay in lockstep with AudioInputSource.
            audio_cfg = getattr(self._audio, "_config", None)
            min_vol = float(
                getattr(audio_cfg, "min_volume", self.minimum_volume)
            )
            self.minimum_volume = min_vol

            frequency_domain = self._audio._frequency_domain
            null_fd = getattr(self._audio, "_frequency_domain_null", None)
            # Only do the melbank processing if the volume is above the threshold
            # and the FFT frame is non-null.
            volume_threshold = (
                self._audio.volume(filtered=True) > min_vol
                and frequency_domain is not null_fd
            )

            if volume_threshold:
                for i, proc in enumerate(procs):
                    if i >= len(mels) or i >= len(mels_filtered):
                        break
                    proc(
                        frequency_domain,
                        mels[i],
                        mels_filtered[i],
                    )
            else:
                for melbank in mels:
                    melbank[:] = 0
                for melbank_filtered in mels_filtered:
                    melbank_filtered[:] = 0

            if self.dev_enabled:
                for i in range(len(procs)):
                    self.send_melbank_event(
                        i, procs=procs, mels_filtered=mels_filtered
                    )
            else:
                self.send_melbank_event(
                    len(procs) - 1, procs=procs, mels_filtered=mels_filtered
                )

    def send_melbank_event(
        self,
        i: int,
        procs: list[Melbank] | tuple[Melbank, ...] | None = None,
        mels_filtered: tuple[np.ndarray, ...] | None = None,
    ) -> None:
        has_listeners = getattr(self._ledfx.events, "has_listeners", None)
        if callable(has_listeners) and not has_listeners(Event.GRAPH_UPDATE):
            return

        drop_now_fn = getattr(self._audio, "drop_now", None)
        drop_now = bool(drop_now_fn()) if callable(drop_now_fn) else False
        min_dt = self.GRAPH_BROADCAST_MIN_INTERVAL
        if min_dt > 0.0:
            now = time.monotonic()
            if not drop_now:
                due = self._last_graph_emit.get(i, now)
                if now < due:
                    return
                self._last_graph_emit[i] = now + min_dt - (now - due) % min_dt
            else:
                self._last_graph_emit[i] = now + min_dt

        with self._lock:
            if procs is None:
                procs = self.melbank_processors
            if mels_filtered is None:
                mels_filtered = self.melbanks_filtered
            if not (0 <= i < len(procs) and i < len(mels_filtered)):
                return
            proc = procs[i]
            mel_filtered = mels_filtered[i]
            mel_freqs = proc.melbank_frequencies
            mel_gain_obj = getattr(proc, "mel_gain", None)
            mel_gain_val = getattr(mel_gain_obj, "value", None)
            mel_gain = (
                round(float(mel_gain_val), 2)
                if mel_gain_val is not None
                else None
            )

        bpm = None
        detected_bpm_fn = getattr(self._audio, "detected_bpm", None)
        if callable(detected_bpm_fn):
            bpm = detected_bpm_fn()
        else:
            tempo = getattr(self._audio, "_tempo", None)
            if tempo is not None:
                try:
                    val = float(tempo.get_bpm())
                    if 30.0 <= val <= 240.0:
                        bpm = round(val, 1)
                except (TypeError, ValueError):
                    bpm = None
        agc_gain = None
        if getattr(self._audio._config, "autogain", False):
            agc_gain = round(float(getattr(self._audio, "_auto_scale", 1.0)), 2)
        vol_val = self._audio.volume(filtered=True)
        volume = round(float(vol_val), 2) if vol_val is not None else None
        energy_state_fn = getattr(self._audio, "energy_state", None)
        energy_state: str | None = None
        if callable(energy_state_fn):
            raw_state = energy_state_fn()
            if raw_state is not None:
                energy_state = str(raw_state)
        bass_ratio_fn = getattr(self._audio, "bass_ratio", None)
        bass_ratio: float | None = None
        if callable(bass_ratio_fn):
            raw_ratio = bass_ratio_fn()
            if raw_ratio is not None:
                try:
                    bass_ratio = round(float(raw_ratio), 2)
                except (TypeError, ValueError):
                    bass_ratio = None
        bass_gate_fn = getattr(self._audio, "bass_gate_active", None)
        bass_gate_active = bool(bass_gate_fn()) if callable(bass_gate_fn) else None
        bass_share_fn = getattr(self._audio, "bass_share", None)
        bass_share: float | None = None
        if callable(bass_share_fn):
            raw_share = bass_share_fn()
            if raw_share is not None:
                try:
                    bass_share = round(float(raw_share), 3)
                except (TypeError, ValueError):
                    bass_share = None
        bass_punch_fn = getattr(self._audio, "bass_punch", None)
        bass_punch: float | None = None
        if callable(bass_punch_fn):
            raw_punch = bass_punch_fn()
            if raw_punch is not None:
                try:
                    bass_punch = round(float(raw_punch), 3)
                except (TypeError, ValueError):
                    bass_punch = None
        gate_scale_fn = getattr(self._audio, "gate_flash_scale", None)
        gate_flash_scale: float | None = None
        if callable(gate_scale_fn):
            raw_scale = gate_scale_fn()
            if raw_scale is not None:
                try:
                    gate_flash_scale = round(float(raw_scale), 3)
                except (TypeError, ValueError):
                    gate_flash_scale = None
        self._ledfx.events.fire_event(
            GraphUpdateEvent(
                f"melbank_{i}",
                mel_filtered,
                mel_freqs,
                bpm=bpm,
                agc_gain=agc_gain,
                mel_gain=mel_gain,
                volume=volume,
                energy_state=energy_state,
                drop_now=drop_now,
                bass_ratio=bass_ratio,
                bass_gate_active=bass_gate_active,
                bass_share=bass_share,
                bass_punch=bass_punch,
                gate_flash_scale=gate_flash_scale,
            )
        )
