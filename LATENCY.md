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

### 1. Zero-Window-Delay Time-Domain Kick / Bass Detector *(saves ~30–40 ms on kicks)*
- Run a lightweight 2nd-order Butterworth IIR bandpass (`beat_min_freq..beat_max_freq`, e.g. `80–142 Hz`) directly on the raw PCM chunk inside `AudioInputSource._audio_sample_callback` (reusing the biquad helper already in `audio.py`).
- Compute instantaneous RMS/envelope onset on the bandpass-filtered PCM chunk so `volume_beat_now()` triggers in **~5–8 ms** instead of waiting `~46 ms` for the 4096-sample Hann FFT window.
- Keep the full FFT (`2048` or `4096`) for the spectrum visualizer, EQ curve, and mids/highs melbanks.

### 2. Audio-Synced Virtual Render Wakeup *(saves ~8–16 ms)*
- Replace pure `time.sleep(sleep_time)` in `Virtual.thread_function()` with a `threading.Event.wait(timeout=sleep_time)` that is pulsed whenever a fresh audio hop (or beat hit) completes, while keeping a minimum frame interval cap (`max_refresh_rate`).
- Optionally raise WLED DDP `refresh_rate` from `62` → `90 FPS` (for 36-LED tubes, each DDP packet is only ~144 bytes and physical wire time is ~1.2 ms).

### 3. Dual-Resolution FFT (Fast Band FFT + High-Res Spectrum FFT)
- Optional alternative/complement to #1: run a `1024`-sample FFT (`~11.6 ms` center delay) for real-time melbank band powers and keep `4096` only for the UI spectrum graph.

### 4. Predictive Beat Grid (Long Term)
- Once the onset-envelope autocorrelation / comb-filter BPM + phase tracker is built, optionally fire beat-locked effects slightly ahead of the predicted beat (`~20–30 ms` lead) to cancel remaining hardware/Wi-Fi latency completely.
