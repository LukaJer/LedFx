"""BPM tracking, BPM-coupled refractory lockout, and beat/bar oscillators."""

from __future__ import annotations

import logging
import time
from collections import deque
from functools import cache

import numpy as np

_LOGGER = logging.getLogger(__name__)

# Seconds of silence (volume at or below min_volume) after which the beat
# tracker starts afresh with the next sound.
TEMPO_RESTART_SILENCE_S = 1.0

# Where in a beat the oscillators rest when no more beats come: just before the
# next one.
_END_OF_BEAT = 0.999


class BpmBeatMixin:
    """Mixin providing BPM estimation, volume/tempo beat detection, and oscillators."""

    @cache  # noqa: B019
    def bpm_beat_now(self):
        """
        Returns True if a beat is expected now based on BPM data

        A tracker hears no silence before the sound it follows: a new one
        waits for sound, and after TEMPO_RESTART_SILENCE_S of silence the
        tracker is replaced by a new one. A shorter gap keeps the beat found.
        """
        with self._get_analysis_lock():
            if self.is_loud():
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

    def active_bpm(self) -> float:
        """Public accessor returning manual/tapped BPM if set, else smoothed auto BPM (or 0.0)."""
        return self._effective_bpm()

    def detected_bpm(self) -> float | None:
        """Return a confidence-gated, octave-normalized, time-averaged BPM."""
        vol = self.volume(filtered=True)
        with self._get_analysis_lock():
            tempo = getattr(self, "_tempo", None)
            if tempo is None:
                return None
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
        mels = self.melbanks.melbanks
        if not mels:
            return False
        beat_mb_idx = min(
            int(getattr(self, "beat_melbank_index", 0)),
            len(mels) - 1,
        )
        want = getattr(self.melbanks, "want", None)
        if callable(want):
            want(beat_mb_idx)
        melbank = mels[beat_mb_idx][self.beat_min_mel_index : self.beat_max_mel_index]
        if len(melbank) == 0:
            return False
        beat_power = float(np.mean(melbank))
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
            self.beat_power_history = deque(
                list(self.beat_power_history)[:target_len], maxlen=target_len
            )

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
        is_laptop_mic = (
            str(getattr(self._config, "input_profile", "booth"))
            == "laptop_mic"
        )
        raw_low_floor = 0.002 if is_laptop_mic else 0.004
        mel_low_floor = 0.002 if is_laptop_mic else 0.003
        iir_rms_floor = 0.004 if is_laptop_mic else 0.008
        iir_rms = float(getattr(self, "_iir_kick_rms", 0.0))
        iir_norm = float(getattr(self, "_iir_kick_norm", 0.0))
        iir_diff = float(getattr(self, "_iir_kick_diff", 0.0))
        bass_env_fast = float(getattr(self, "_bass_env_fast", 0.0))
        bass_raw_now = float(getattr(self, "_bass_energy_raw", 0.0))
        bass_full_raw_now = float(getattr(self, "_bass_energy_full_raw", 0.0))
        has_raw_low = (
            iir_rms >= raw_low_floor
            or bass_env_fast >= raw_low_floor
            or bass_raw_now >= mel_low_floor
            or bass_full_raw_now >= mel_low_floor
        )
        iir_beat_hit = (
            iir_rms >= iir_rms_floor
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

    def has_beat(self) -> bool:
        """Whether the oscillators move with a beat. After TEMPO_RESTART_SILENCE_S of
        silence, and before the first sound, they finish the beat that they are in and
        rest at its end, until the tracker finds the next one."""
        return not getattr(self, "_beat_rests", False)

    def _beats_since_counted(self) -> float:
        """How many beats ago, at the last tempo, beat_counter moved on. At rest it
        stays below 1."""
        beat_period = self.beat_period
        if beat_period <= 0:
            return 0.0
        beats = (time.time() - self.beat_timestamp) / beat_period
        return min(beats, _END_OF_BEAT) if getattr(self, "_beat_rests", False) else beats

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
        but in time with each beat. Without a beat it rests: see has_beat().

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
            self._beat_rests = False
            self.beat_counter = (self.beat_counter + 1) % 4
            self.beat_period = self._tempo.get_period_s()
            # print("beat at:", self._tempo.get_delay_s())
            self.beat_timestamp = time.time()
            oscillator = self.beat_counter
        else:
            if self.beat_period <= 0:
                return self.beat_counter
            oscillator = self._beats_since_counted() + self.beat_counter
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
                if (
                    getattr(self, "_beat_rests", False)
                    and self._beats_since_counted() - phase > 0.5
                ):
                    # From the end of a beat it goes on with the next, not back.
                    self._phase_count = (self._phase_count + 1) % 4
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
            self._beat_rests = False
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
