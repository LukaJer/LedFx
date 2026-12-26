"""Unified 4-band + beat fractional weight matrix and power computation."""

from __future__ import annotations

import contextlib
import math
import time

import numpy as np


class BandPowerMixin:
    """Mixin providing unified 4-band + beat melbank slicing and power accessors."""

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
                self.beat_melbank_index = 0
                self.beat_min_mel_index = 0
                self.beat_max_mel_index = 1
                self.beat_power_min_idx = 0
                self.beat_power_max_idx = 1
                return
            beat_min_hz = min(self._config.beat_min_freq, self._config.beat_max_freq - 10)
            beat_max_hz = max(beat_min_hz + 10, self._config.beat_max_freq)
            freqs_0 = procs[0].melbank_frequencies
            freqs_full = procs[-1].melbank_frequencies
            if len(freqs_0) > 0 and beat_min_hz <= freqs_0[-1]:
                beat_mb_idx = 0
                beat_freqs = freqs_0
            else:
                beat_mb_idx = len(procs) - 1
                beat_freqs = freqs_full
            last_beat_idx = max(0, len(beat_freqs) - 1)
            min_0 = next(
                (i for i, f in enumerate(beat_freqs) if f >= beat_min_hz),
                last_beat_idx,
            )
            max_0 = max(
                min_0 + 1,
                next(
                    (i for i, f in enumerate(beat_freqs) if f > beat_max_hz),
                    len(beat_freqs),
                ),
            )
            last_full_idx = max(0, len(freqs_full) - 1)
            min_full = next(
                (i for i, f in enumerate(freqs_full) if f >= beat_min_hz),
                last_full_idx,
            )
            max_full = max(
                min_full + 1,
                next(
                    (i for i, f in enumerate(freqs_full) if f > beat_max_hz),
                    len(freqs_full),
                ),
            )
            self.beat_melbank_index = beat_mb_idx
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
            self._band_weight_pack = (self._band_weights, self._band_peak_mask)
            return
        full_freqs = np.asarray(procs[-1].melbank_frequencies, dtype=np.float64)
        n = len(full_freqs)
        if n == 0:
            self._band_weights = np.zeros((5, 0), dtype=np.float32)
            self._band_peak_mask = np.zeros((5, 0), dtype=np.float32)
            self._band_weight_pack = (self._band_weights, self._band_peak_mask)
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
        np.nan_to_num(
            self.freq_power_raw, copy=False, nan=0.0, posinf=1.0, neginf=0.0
        )
        np.minimum(self.freq_power_raw, 1, out=self.freq_power_raw)
        if self.freq_power_filter.value is not None and not np.all(
            np.isfinite(self.freq_power_filter.value)
        ):
            self.freq_power_filter.value = None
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
        Returns a float (0<=x<=1) corresponding to the lows power
        (full bass band min_frequency..c_bass, decoupled from beat_*_freq).
        """
        return self.get_freq_power(1, filtered)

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
