"""Envelope-driven Drop & Breakdown Detector and anti-jitter Groove Gate."""

from __future__ import annotations

import math
import time

import numpy as np


class BreakdownGateMixin:
    """Mixin providing energy-envelope drop/breakdown detection and Bass/Beat Gate."""

    def _update_energy_envelope(self, now: float | None = None) -> None:
        with self._get_energy_lock():
            cur_now = time.monotonic() if now is None else now
            dt = min(0.2, max(0.001, cur_now - self._energy_last_ts))
            self._energy_last_ts = cur_now

            vol = self.volume(filtered=True)
            mels = self.melbanks.melbanks
            beat_mb_idx = (
                min(int(getattr(self, "beat_melbank_index", 0)), len(mels) - 1)
                if mels
                else 0
            )
            # Undo MelbankProcessor's per-frame mel_gain normalization so quiet
            # breakdowns aren't scaled back up to 1.0 when mel_gain decays.
            # Under PCEN, read the un-PCEN gain_only_bands buffer so per-bin
            # PCEN lifting cannot distort bass_share or bass_ratio.
            procs = getattr(self.melbanks, "melbank_processors", None)
            beat_proc = (
                procs[min(beat_mb_idx, len(procs) - 1)] if procs else None
            )
            beat_gain_bands = getattr(beat_proc, "gain_only_bands", None)
            beat_src = (
                beat_gain_bands
                if isinstance(beat_gain_bands, np.ndarray)
                and len(beat_gain_bands) >= self.beat_max_mel_index
                else (mels[beat_mb_idx] if mels else np.empty(0))
            )
            melbank = (
                beat_src[self.beat_min_mel_index : self.beat_max_mel_index]
                if len(beat_src) > 0
                else np.empty(0)
            )
            mel_gain = 1.0
            if beat_proc is not None:
                mg = getattr(getattr(beat_proc, "mel_gain", None), "value", None)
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
                full_proc = procs[-1] if procs else None
                full_gain_bands = getattr(full_proc, "gain_only_bands", None)
                full_mb = (
                    full_gain_bands
                    if isinstance(full_gain_bands, np.ndarray)
                    and len(full_gain_bands) >= self.freq_mel_indexes[3]
                    else mels[-1]
                )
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
            is_laptop_mic = (
                str(getattr(self._config, "input_profile", "booth"))
                == "laptop_mic"
            )
            env_floor = 0.002 if is_laptop_mic else 0.004
            mel_floor = 0.002 if is_laptop_mic else 0.003
            bass_env_fast = float(getattr(self, "_bass_env_fast", 0.0))
            has_raw_bass = (
                bass_env_fast >= env_floor
                or bass >= mel_floor
                or full_bass_raw >= mel_floor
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
            groove_punch_min = 0.14 if is_laptop_mic else 0.25
            groove_present = (
                has_raw_bass
                and self._bass_share >= gate_thresh
                and bass_punch >= groove_punch_min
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
        is_laptop_mic = (
            str(getattr(self._config, "input_profile", "booth"))
            == "laptop_mic"
        )
        env_floor = 0.002 if is_laptop_mic else 0.004
        mel_floor = 0.002 if is_laptop_mic else 0.003
        gate_punch_min = 0.12 if is_laptop_mic else 0.20
        bass_punch = float(getattr(self, "_bass_punch", 0.5))
        bass_env_fast = float(getattr(self, "_bass_env_fast", 0.0))
        bass_full_raw = float(getattr(self, "_bass_energy_full_raw", 0.0))
        has_bass_signal = (
            bass_env_fast >= env_floor
            or self._bass_energy_raw >= mel_floor
            or bass_full_raw >= mel_floor
        )
        has_groove = beat_recent or bass_punch >= gate_punch_min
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
