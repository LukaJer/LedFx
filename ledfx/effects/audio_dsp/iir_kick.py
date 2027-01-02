"""Zero-window-delay time-domain IIR biquad kick and bass-punch detector."""

from __future__ import annotations

import math
import time
from collections import deque

import aubio
import numpy as np

from ledfx.effects.melbank import MIC_RATE


class IirKickMixin:
    """Mixin providing C-speed aubio biquad kick/bass-punch detection."""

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

        # Built-in laptop mics roll off steeply below ~150 Hz; mirror positive
        # low-end EQ boost into time-domain IIR kick & bass RMS so kick hits
        # aren't starved when EQ is compensating for mic roll-off.
        is_laptop_mic = (
            str(getattr(self._config, "input_profile", "booth")) == "laptop_mic"
        )
        if is_laptop_mic and bool(getattr(self._config, "eq_enabled", False)):
            eq_low = float(getattr(self._config, "eq_low", 0.0) or 0.0)
            eq_low_mid = float(getattr(self._config, "eq_low_mid", 0.0) or 0.0)
            low_db = max(0.0, 0.5 * (eq_low + eq_low_mid))
            if low_db > 0.05:
                low_gain = min(4.0, 10.0 ** (low_db / 20.0))
                kick_rms *= low_gain
                bass_rms *= low_gain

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
                prev_hist = list(getattr(self, "_iir_kick_history", ()))
                self._iir_kick_history = deque(
                    prev_hist[:target_len], maxlen=target_len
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

            bass_mod_floor = 0.002 if is_laptop_mic else 0.004
            if fast_val > bass_mod_floor:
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
