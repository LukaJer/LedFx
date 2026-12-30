import logging
import math
import threading
import time
from collections import namedtuple
from collections.abc import Callable
from math import exp, log
from typing import Protocol

import aubio
import numpy as np

# import sounddevice as sd
from ledfx.configuration.models import (
    AudioInputConfig,
    MelbankCollectionEntry,
    MelbankConfig,
    MelbankNormalization,
    MelbanksConfig,
    replace_model,
)
from ledfx.effects import fast_blur_array, mel
from ledfx.effects.demand import Demand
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

# normalization="pcen" (aubio-ledfx 0.5.0+). aubio.pcen keeps librosa's defaults
# (gain 0.98, bias 2, power 0.5), which assume int32-scaled audio; LedFx's
# samples are in [-1, 1], so the band energies are scaled up first.
PCEN_INPUT_SCALE = 2.0**31
# PCEN output that maps to 1 before the peak_isolation power: about its 99th
# percentile on music, which gives the same spread of values as the gain path
# (median 99th percentile 0.83 vs 0.89 over five clips).
PCEN_FULL_SCALE = 1.75
# The gain path tops out near 2.5 (a lone band over its sigma-1 blurred peak).
# PCEN overshoots for about half a second when the music gets much louder;
# capping it there keeps effects and the downstream filters in today's range.
PCEN_MAX_VALUE = 2.5
# 0-d arrays: a Python or numpy scalar operand makes numpy allocate per call.
_PCEN_INPUT_SCALE = np.array(PCEN_INPUT_SCALE, dtype=np.float32)
_PCEN_OUTPUT_SCALE = np.array(1.0 / PCEN_FULL_SCALE, dtype=np.float32)

_LOGGER = logging.getLogger(__name__)


def fill_empty_bands(coeffs: np.ndarray) -> np.ndarray:
    """Fill each all-zero filterbank row from its nearest non-empty rows.

    A band narrower than the FFT bin spacing can hold no bin (aubio-ledfx
    0.5.0 leaves such a triangle all zeros, as librosa does), so it would
    stay dark whatever the music. Each empty row becomes the linear
    interpolation, by band index, of the nearest non-empty rows below and
    above it, or a copy of the only one there is. Since the filterbank is
    linear, the band then reads between its neighbours, as an effect
    interpolating the melbank to more pixels would.

    Changes coeffs (bands x bins) in place and returns the filled row indexes.
    """
    live = np.max(coeffs, axis=-1) > 0
    empty = np.flatnonzero(~live)
    rows = np.flatnonzero(live)
    if not len(empty) or not len(rows):
        return empty[:0]
    for row in empty:
        above = np.searchsorted(rows, row)
        if above == 0:
            coeffs[row] = coeffs[rows[0]]
        elif above == len(rows):
            coeffs[row] = coeffs[rows[-1]]
        else:
            low, high = rows[above - 1], rows[above]
            t = (row - low) / (high - low)
            coeffs[row] = (1 - t) * coeffs[low] + t * coeffs[high]
    return empty


class _Pcen(Protocol):
    """The part of aubio.pcen (aubio-ledfx 0.5.0+) that LedFx uses."""

    n_channels: int
    hop_size: int
    samplerate: int

    def __call__(self, energies: np.ndarray, /) -> np.ndarray: ...

    def set_time_constant(self, time_constant: float, /) -> None: ...

    def get_time_constant(self) -> float: ...


def _hop_size(audio: object) -> int:
    """Samples per audio frame: the PCEN smoother runs once per frame."""
    sample_rate: int = getattr(
        getattr(audio, "_config", None),
        "sample_rate",
        AudioInputConfig.model_fields["sample_rate"].default,
    )
    return MIC_RATE // sample_rate


class MelbankProcessorConfig(MelbankConfig):
    """One melbank's config with the global melbanks settings applied.

    Runtime only: never persisted or served, so it adds no schema. The global
    settings arrive already checked by MelbanksConfig. Frozen (inherited):
    changes go through replace_model.
    """

    samples: int
    peak_isolation: float
    coeffs_type: str
    normalization: MelbankNormalization = "gain"
    pcen_time_constant: float = 0.4


class Melbank:
    """A single melbank"""

    # One warning per process when pcen is asked for and aubio lacks it.
    _pcen_fallback_warned = False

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
            # The labels are the band centres aubio uses: samples + 2 edges
            # spaced evenly on Slaney's mel scale, band i peaking at edge i + 1.
            melbank_mel = np.linspace(
                aubio.hztomel(self._config.min_frequency),
                aubio.hztomel(self._config.max_frequency),
                self._config.samples + 2,
            )
            self.melbank_frequencies = np.array(
                [aubio.meltohz(mel) for mel in melbank_mel[1:-1]]
            ).astype(np.float32)

        # HTK mel coefficients
        if self._config.coeffs_type == "htk":
            self.filterbank = aubio.filterbank(self._config.samples, fft_size)
            self.filterbank.set_mel_coeffs_htk(
                MIC_RATE,
                self._config.min_frequency,
                self._config.max_frequency,
            )
            # The labels are the band centres aubio uses: samples + 2 edges
            # spaced evenly on the HTK mel scale, band i peaking at edge i + 1.
            melbank_mel = np.linspace(
                aubio.hztomel(self._config.min_frequency, htk=True),
                aubio.hztomel(self._config.max_frequency, htk=True),
                self._config.samples + 2,
            )
            self.melbank_frequencies = np.array(
                [aubio.meltohz(mel, htk=True) for mel in melbank_mel[1:-1]]
            ).astype(np.float32)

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

        self.melbank_frequencies = np.round(
            self.melbank_frequencies.astype(np.float64), 2
        )

        coeffs = self.filterbank.get_coeffs().copy()
        peaks = np.max(coeffs, axis=-1)
        changed = False
        # Normalize the filterbank triangles to a consistent height, the
        # default coeffs (for types other than legacy) will be normalized
        # by the triangles area which results in an uneven melbank.
        # An empty band has a peak of 0 and is left alone, not divided into NaN.
        if self._config.coeffs_type not in (
            "scott",
            "scott_mel",
            "matt_mel",
            "log_bass",
        ):
            np.divide(coeffs, peaks[:, None], out=coeffs, where=peaks[:, None] > 0)
            changed = True
        elif self._config.coeffs_type in ("matt_mel", "log_bass"):
            # Area-normalized triangle bands can under-sample or miss FFT bins
            # at the low end (especially at fft_size=1024 where bin spacing is
            # 29.3 Hz), leaving dead gaps or sawtooth gain ripples. Smoothly
            # interpolate narrow (<2-bin) low-end bands across their two
            # bracketing FFT bins and equalize row sums to the median band area.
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
                changed = True
        filled = fill_empty_bands(coeffs)
        if len(filled):
            _LOGGER.debug(
                "Melbank %s-%sHz, %s %s bands: bands %s hold no FFT bin; "
                "each follows its neighbours.",
                self._config.min_frequency,
                self._config.max_frequency,
                self._config.samples,
                self._config.coeffs_type,
                filled.tolist(),
            )
            changed = True
        if changed:
            self.filterbank.set_coeffs(coeffs.astype(np.float32))

        self.melbank_frequencies_list: list[float] = (
            self.melbank_frequencies.tolist()
        )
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

        # The gain path raises energies to power_factor (127 at peak_isolation
        # 0.99), which overflows for a band louder than this. They are measured
        # in a unit that keeps them below it: 1 until one is louder.
        self._energy_limit: float = 1e300 ** (1.0 / self.power_factor)
        self._energy_unit = 1.0

        self._pcen: _Pcen | None = None
        self._gain_path_buffer: np.ndarray | None = None
        self.gain_only_bands: np.ndarray | None = None
        self.normalization: str = self._config.normalization
        if self.normalization == "pcen":
            self._setup_pcen(audio)

    def _setup_pcen(self, audio: object) -> None:
        """Build this melbank's PCEN, or fall back to gain without aubio.pcen."""
        pcen: Callable[[int, int, int], _Pcen] | None = getattr(aubio, "pcen", None)
        if pcen is None:
            self.normalization = "gain"
            if not Melbank._pcen_fallback_warned:
                Melbank._pcen_fallback_warned = True
                _LOGGER.warning(
                    "Melbank normalization 'pcen' needs aubio-ledfx 0.5.0 or "
                    "later (installed: %s); using 'gain'.",
                    getattr(aubio, "version", "unknown"),
                )
            return
        self._pcen = pcen(self._config.samples, _hop_size(audio), MIC_RATE)
        self._pcen.set_time_constant(self._config.pcen_time_constant)
        self._pcen_buffer = np.zeros(self._config.samples, dtype=np.float32)
        self._pcen_power = np.array(self.power_factor, dtype=np.float64)
        # Capping before the power keeps it finite at any peak_isolation, and
        # caps the result at PCEN_MAX_VALUE.
        self._pcen_cap = np.array(
            PCEN_MAX_VALUE ** (1.0 / self.power_factor), dtype=np.float64
        )
        self._gain_path_buffer = np.zeros(self._config.samples, dtype=np.float64)
        self.gain_only_bands = self._gain_path_buffer

    def _normalize_pcen(
        self, pcen: _Pcen, energies: np.ndarray, filter_banks: np.ndarray
    ) -> None:
        """PCEN, then the peak_isolation power, written into filter_banks.

        Every step writes into a buffer made in _setup_pcen and aubio reuses
        its output vector, so a frame allocates nothing here.
        """
        np.multiply(energies, _PCEN_INPUT_SCALE, out=self._pcen_buffer)
        np.multiply(pcen(self._pcen_buffer), _PCEN_OUTPUT_SCALE, out=self._pcen_buffer)
        np.copyto(filter_banks, self._pcen_buffer)
        np.minimum(filter_banks, self._pcen_cap, out=filter_banks)
        np.power(filter_banks, self._pcen_power, out=filter_banks)

    def _raise_energy_unit(self, unit: float) -> None:
        """Measure the energies in this larger unit, and the gain with them, so
        the bands read what they would if the power had not overflowed."""
        if self.mel_gain.value is not None:
            self.mel_gain.value *= (self._energy_unit / unit) ** self.power_factor
        self._energy_unit = unit

    def _apply_gain(self, bands: np.ndarray, blocks: int = 1) -> None:
        """The gain path, in place: band energies to the peak_isolation power,
        divided by the gain."""
        loudest = float(np.max(bands))
        if loudest > self._energy_limit * self._energy_unit:
            self._raise_energy_unit(2.0 * loudest / self._energy_limit)
        bands /= self._energy_unit
        np.power(bands, self.power_factor, out=bands)
        # Avoid decaying mel_gain on null/all-zero frames (e.g. during silence
        # or min_volume transitions), which would otherwise amplify the next
        # faint noise blip to full scale.
        peak = float(np.max(fast_blur_array(bands, sigma=1.0)))
        if math.isfinite(peak) and peak > 0.0:
            gain = self.mel_gain.update(peak, blocks)
            # The gain is 0 only when every band is 0 (silence from the first
            # frame, or for long enough that its decay underflows): leave them
            # at 0 instead of dividing into NaN, which the smoothing filters
            # would then keep for good.
            if gain > 0:
                bands /= gain
        else:
            bands[:] = 0.0

    def __call__(
        self,
        frequency_domain,
        filter_banks,
        filter_banks_filtered,
        blocks: int = 1,
    ):
        """
        computes the melbank curve for frequency domain .
        this function has been modified a bit to make sure all operations
        are applied to filter_banks in place

        blocks: how many audio blocks have passed since the last call. The
        gain and the smoothing move on by that many; PCEN by one.
        """

        # Guard against transient size mismatch during live fft_size switches.
        if len(frequency_domain.norm) != self._fft_bins:
            return

        # Compute the filterbank from the frequency information.
        energies = self.filterbank(frequency_domain)
        pcen = self._pcen
        if pcen is not None and self._gain_path_buffer is not None:
            # PCEN: each band is normalised by its own recent level.
            self._normalize_pcen(pcen, energies, filter_banks)
            # PCEN alone reads a loud band about as high as a quiet one, so
            # loud bands lose their height and the lows lose the pulse the
            # volume beat reads (#2250). Each band takes the larger of PCEN
            # and the gain path below: loud bands read as they do with gain,
            # quiet bands and quiet passages keep PCEN's level.
            self._gain_path_buffer[:] = energies
            self._apply_gain(self._gain_path_buffer, blocks)
            np.maximum(filter_banks, self._gain_path_buffer, out=filter_banks)
        else:
            filter_banks[:] = energies
            self._apply_gain(filter_banks, blocks)
        filter_banks[:] = self.mel_smoothing.update(filter_banks, blocks)

        self.common_filter.update(filter_banks, blocks)
        filter_banks_filtered[:] = self.diff_filter.update(
            filter_banks - self.common_filter.value, blocks
        )


class Melbanks:
    """
    Creates a set of filterbanks to process FFT at different resolutions.
    A constant amount are used to ensure consistent performance.
    If each virtual had its own melbank, you could run into performance issues
    with a high number of virtuals.
    """

    DEFAULT_MELBANK_CONFIG = MelbankConfig().model_dump()

    # Throttle UI GraphUpdateEvent broadcasts to ~30 Hz (internal audio
    # analysis, beat detection, and breakdown gate continue at full hop rate,
    # and drop_now bypasses the throttle immediately).
    GRAPH_BROADCAST_MIN_INTERVAL = 1.0 / 30.0

    def __init__(self, ledfx, audio, config):
        self._ledfx = ledfx
        self._audio = audio
        self._lock = threading.RLock()
        self._last_graph_emit: dict[int, float] = {}
        self.update_config(config)
        self.dev_enabled = self._ledfx.dev_enabled()

    def update_config(self, config):
        melbanks_config = MelbanksConfig.model_validate(config)
        if melbanks_config.normalization == "pcen" and bool(
            getattr(self._audio._config, "autogain", False)
        ):
            _LOGGER.warning(
                "Both audio.autogain and melbanks.normalization=%r are enabled; "
                "stacking broadband AGC with per-band PCEN can double-compress dynamics.",
                melbanks_config.normalization,
            )
        # Global settings every melbank is built with; not editable per melbank,
        # so they are stripped from the melbank_collection config below.
        global_settings = melbanks_config.model_dump(
            include={
                "samples",
                "peak_isolation",
                "coeffs_type",
                "normalization",
                "pcen_time_constant",
            }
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

        with self._lock:
            self.melbanks_config = melbanks_config
            self.melbank_collection = melbank_collection
            self.melbank_processors = melbank_processors
            self.cleaned_melbank_collection = cleaned_melbank_collection
            self._ledfx.config.melbank_collection = validated_collection
            # Shared, not copied: MelbanksConfig is frozen.
            self._ledfx.config.melbanks = melbanks_config
            self.mel_count = len(melbank_processors)
            # Where each melbank ends. melbanks_config.max_frequencies can say
            # something else, as a stored melbank_collection goes before it.
            self.max_frequencies = tuple(
                processor._config.max_frequency for processor in melbank_processors
            )
            self.mel_len = mel_len
            self.melbanks = melbanks
            self.melbanks_filtered = melbanks_filtered
            # New melbanks have had no reader yet: each reader asks on every read.
            self._demand = [Demand() for _ in melbank_processors]
            self._blocks_behind = [0 for _ in melbank_processors]
            self._loud = False
            if getattr(self._audio, "melbanks", None) is self:
                if hasattr(self._audio, "pre_emphasis"):
                    from ledfx.effects.audio import pre_emphasis_filter

                    self._audio.pre_emphasis = pre_emphasis_filter(
                        melbanks_config.coeffs_type
                    )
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

    @property
    def minimum_volume(self) -> float:
        """The source's min_volume as it is now: below it the melbanks are
        zeroed. Read each frame, since a change to the audio config keeps
        the melbanks (it rebuilds them only for a melbanks change)."""
        return self._audio._config.min_volume

    # A melbank that nothing reads is computed for one block in this many.
    # Its gain then still follows the music: left alone, it would make the
    # next reader's lights dark for seconds if the music got quieter.
    UNREAD_INTERVAL = 4

    def want(self, index: int) -> None:
        """Say that this melbank is about to be read, and bring it up to this
        block. Call it before every read, on the audio thread."""
        with self._lock:
            if not 0 <= index < len(self._demand):
                return
            self._demand[index].read()
            if self._loud and self._blocks_behind[index]:
                self._catch_up(index)

    def _catch_up(self, index: int) -> None:
        self.melbank_processors[index](
            self._audio._frequency_domain,
            self.melbanks[index],
            self.melbanks_filtered[index],
            self._blocks_behind[index],
        )
        self._blocks_behind[index] = 0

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
            min_vol = self.minimum_volume

            frequency_domain = self._audio._frequency_domain
            null_fd = getattr(self._audio, "_frequency_domain_null", None)
            # Only do the melbank processing if the volume is above the threshold
            # and the FFT frame is non-null.
            vol = self._audio.volume(filtered=True)
            self._loud = (
                vol is not None
                and math.isfinite(vol)
                and vol > min_vol
                and frequency_domain is not null_fd
            )

            if self._loud:
                for i, demand in enumerate(self._demand):
                    if i >= len(mels) or i >= len(mels_filtered):
                        break
                    self._blocks_behind[i] += 1
                    due = self._blocks_behind[i] >= self.UNREAD_INTERVAL
                    if demand.next_block() or due:
                        self._catch_up(i)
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
        graph_id = f"melbank_{i}"
        events = self._ledfx.events
        if not getattr(self._audio, "_audio_stream_active", True):
            return
        may_have = getattr(events, "may_have_listeners", None)
        if callable(may_have):
            if not may_have(Event.GRAPH_UPDATE, {"graph_id": graph_id}):
                return
        else:
            has_listeners = getattr(events, "has_listeners", None)
            if callable(has_listeners) and not has_listeners(Event.GRAPH_UPDATE):
                return

        with self._lock:
            self.want(i)
            drop_now_fn = getattr(self._audio, "drop_now", None)
            drop_now = bool(drop_now_fn()) if callable(drop_now_fn) else False
            vis_fps = getattr(
                getattr(self._ledfx, "config", None), "visualisation_fps", 30
            )
            try:
                vis_fps_f = max(1.0, min(60.0, float(vis_fps)))
            except (TypeError, ValueError):
                vis_fps_f = 30.0
            min_dt = 1.0 / vis_fps_f if self.GRAPH_BROADCAST_MIN_INTERVAL > 0.0 else 0.0
            if min_dt > 0.0:
                now = time.monotonic()
                if not drop_now:
                    due = self._last_graph_emit.get(i, now)
                    if now < due:
                        return
                    self._last_graph_emit[i] = now + min_dt - (now - due) % min_dt
                else:
                    self._last_graph_emit[i] = now + min_dt

            if procs is None:
                procs = self.melbank_processors
            if mels_filtered is None:
                mels_filtered = self.melbanks_filtered
            if not (0 <= i < len(procs) and i < len(mels_filtered)):
                return
            proc = procs[i]
            mel_filtered = mels_filtered[i]
            if not np.all(np.isfinite(mel_filtered)):
                mel_filtered = np.nan_to_num(
                    mel_filtered, nan=0.0, posinf=0.0, neginf=0.0
                )
            mel_freqs = getattr(
                proc, "melbank_frequencies_list", proc.melbank_frequencies
            )
            mel_gain_obj = getattr(proc, "mel_gain", None)
            mel_gain_val = getattr(mel_gain_obj, "value", None)

        def _finite_round(val: object, ndigits: int) -> float | None:
            if val is None:
                return None
            try:
                fval = float(val)  # type: ignore[arg-type]
            except (TypeError, ValueError):
                return None
            return round(fval, ndigits) if math.isfinite(fval) else None

        mel_gain = _finite_round(mel_gain_val, 2)

        bpm = None
        detected_bpm_fn = getattr(self._audio, "detected_bpm", None)
        if callable(detected_bpm_fn):
            bpm = _finite_round(detected_bpm_fn(), 1)
        else:
            tempo = getattr(self._audio, "_tempo", None)
            if tempo is not None:
                try:
                    val = float(tempo.get_bpm())
                    if math.isfinite(val) and 30.0 <= val <= 240.0:
                        bpm = round(val, 1)
                except (TypeError, ValueError):
                    bpm = None
        agc_gain = None
        if getattr(self._audio._config, "autogain", False):
            agc_gain = _finite_round(getattr(self._audio, "_auto_scale", 1.0), 2)
        volume = _finite_round(self._audio.volume(filtered=True), 2)
        energy_state_fn = getattr(self._audio, "energy_state", None)
        energy_state: str | None = None
        if callable(energy_state_fn):
            raw_state = energy_state_fn()
            if raw_state is not None:
                energy_state = str(raw_state)
        bass_ratio_fn = getattr(self._audio, "bass_ratio", None)
        bass_ratio = (
            _finite_round(bass_ratio_fn(), 2) if callable(bass_ratio_fn) else None
        )
        bass_gate_fn = getattr(self._audio, "bass_gate_active", None)
        bass_gate_active = bool(bass_gate_fn()) if callable(bass_gate_fn) else None
        bass_share_fn = getattr(self._audio, "bass_share", None)
        bass_share = (
            _finite_round(bass_share_fn(), 3) if callable(bass_share_fn) else None
        )
        bass_punch_fn = getattr(self._audio, "bass_punch", None)
        bass_punch = (
            _finite_round(bass_punch_fn(), 3) if callable(bass_punch_fn) else None
        )
        gate_scale_fn = getattr(self._audio, "gate_flash_scale", None)
        gate_flash_scale = (
            _finite_round(gate_scale_fn(), 3) if callable(gate_scale_fn) else None
        )
        input_clip_fn = getattr(self._audio, "is_clipping", None)
        input_clip = bool(input_clip_fn()) if callable(input_clip_fn) else False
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
                input_clip=input_clip,
            )
        )
