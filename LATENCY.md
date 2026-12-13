# Sound-to-LED Latency Analysis & Optimization Plan

End-to-end latency audit of the LedFx audio → analysis → render → WLED/DDP pipeline based on `config/config.json`, `ledfx/effects/audio.py`, `ledfx/effects/melbank.py`, and `ledfx/virtuals.py`.

## Current Pipeline Breakdown (~80–130 ms total)

| Stage | Current Config / Implementation | Estimated Latency | Notes |
|---|---|---:|---|
| **1. Audio capture & OS buffer** | `ALSA: default` @ `sample_rate: 60` (`blocksize = 44100 / 60 = 735` samples) | **~20–35 ms** | `16.7 ms` per capture block + PipeWire/PulseAudio default quantum (~1024 samples = 23 ms) when routing through `ALSA: default`. |
| **2. FFT window (largest contributor)** | `fft_size: 4096` @ internal `MIC_RATE = 30000 Hz` (`aubio.pvoc`) | **~68 ms** | A 4096-sample Hann window at `30 kHz` spans `136.5 ms`; a transient peaks at the window center (`~68.3 ms` group delay). |
| **3. Band/melbank smoothing** | `mel_smoothing` (`alpha_rise=0.99`), `freq_power_filter` (`alpha_rise=0.97`), `delay_ms: 0` | **~0–5 ms** | Attack smoothing is already near-instant; not a bottleneck. |
| **4. Unsynced virtual render loop** | `Virtual.thread_function()` sleeps `1/62s` (`16.1 ms`) independently of audio callbacks | **~8–25 ms** | Average ~half audio hop + half render frame; worst-case ~33 ms when audio arrives right after a render tick. |
| **5. Network + WLED + LED wire time** | `sync_mode: "DDP"`, Wi-Fi, 36-LED SK6812/WS2812B tubes | **~5–25 ms** | DDP UDP is minimal overhead and 36 LEDs take only `~1.2 ms` on the wire, but ESP32 Wi-Fi modem sleep can add `10–30 ms` jitter spikes. |

---

## Quick Wins (Config / OS / WLED — ~34–51 ms savings, zero code)

1. **[Done]** **Lower `audio.fft_size` from `4096` → `2048`** *(saves ~34 ms!)*
   - At LedFx's internal `MIC_RATE = 30000 Hz`, this halves the STFT window (`136.5 ms → 68.3 ms`, center delay `68.3 ms → 34.1 ms`) while keeping `14.6 Hz` bin resolution.
   - `fft_size: 1024` drops center delay to `~17.1 ms` (`29.3 Hz` bins — snappiest, saves ~51 ms!).
2. **[Reverted — stalled `ALSA: default`]** **Raise `audio.sample_rate` from `60` → `120` Hz / `PIPEWIRE_LATENCY=256/44100`**
   - Forcing `PIPEWIRE_LATENCY=256/44100` with `sample_rate: 120` (`blocksize=400 > 256`) stalled `pipewire-alsa` (`ALSA: default`) after the first frame. Kept `sample_rate: 60` and removed `PIPEWIRE_LATENCY` override for stability.
3. **[Done]** **Disable Wi-Fi Sleep on WLED tubes** *(eliminates 10–30 ms jitter)*
   - Already disabled on the tubes.

---

## Code Upgrades (Target: ~25–45 ms end-to-end)

### 1. **[Done]** Zero-Window-Delay Time-Domain Kick / Bass Detector *(saves ~30–40 ms on kicks)*
- Implemented in `ledfx/effects/audio.py` (`_make_highpass_biquad`, `_ensure_iir_kick_filters`, `_update_iir_kick_and_bass`): runs a C-speed 2nd-order Butterworth `aubio.digital_filter` HPF→LPF bandpass (`beat_min_freq..beat_max_freq`) directly on the raw `MIC_RATE` PCM chunk before melbanks.
- `volume_beat_now()` triggers immediately on the time-domain IIR kick onset (with melbank confirmation as fallback), firing in **~5–8 ms** instead of waiting on the FFT Hann window center, and also computes rhythmic `bass_punch()` modulation for the Breakdown Gate.

### 2. **[Done]** Audio-Synced Virtual Render Wakeup *(saves ~8–16 ms)*
- Implemented via `AudioInputSource.wait_for_audio_hop()` (`threading.Condition` notified at the end of `_invoke_callbacks()`) and `Virtual.thread_function()` in `ledfx/virtuals.py`: audio-reactive virtuals phase-lock right behind fresh audio hops while respecting a minimum frame interval cap (`0.78 × target_interval`) so slow/serial transports aren't overdriven.
- Optionally raise WLED DDP `refresh_rate` from `62` → `90 FPS` (for 36-LED tubes, each DDP packet is only ~144 bytes and physical wire time is ~1.2 ms).

### 3. Dual-Resolution FFT (Fast Band FFT + High-Res Spectrum FFT)
- Optional alternative/complement to #1: run a `1024`-sample FFT (`~11.6 ms` center delay) for real-time melbank band powers and keep `4096` only for the UI spectrum graph.

### 4. Predictive Beat Grid (Long Term)
- Once the onset-envelope autocorrelation / comb-filter BPM + phase tracker is built, optionally fire beat-locked effects slightly ahead of the predicted beat (`~20–30 ms` lead) to cancel remaining hardware/Wi-Fi latency completely.
