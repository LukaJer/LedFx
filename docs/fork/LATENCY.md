# Sound-to-LED Latency Analysis & Optimization Plan

End-to-end latency audit of the LedFx audio → analysis → render → WLED/DDP pipeline based on `config/config.json`, `ledfx/effects/audio.py`, `ledfx/effects/melbank.py`, and `ledfx/virtuals.py`.

## Updated Pipeline Breakdown (After Optimizations)

| Stage | Current Config / Implementation | Before | Now (Kick / Beat) | Now (FFT Bands) | Notes |
|---|---|---:|---:|---:|---|
| **1. Audio capture & OS buffer** | `ALSA: default` @ `sample_rate: 60` (`blocksize ≈ 735` samples) | ~20–35 ms | **~20–35 ms** | **~20–35 ms** | `16.7 ms` capture block + PipeWire default quantum. Biggest remaining bottleneck. |
| **2. Audio analysis** | IIR HPF→LPF kick detector on raw PCM + live `fft_size: 1024` / `2048` @ `30 kHz` | ~68 ms | **~5–8 ms** | **~17 ms** *(1024)* / **~34 ms** *(2048)* | Kicks bypass the Hann FFT window completely; live `1024/2048` FFT toggle in EQ & Spectrum with auto-tuned `1024` smoothing. |
| **3. Smoothing** | `mel_smoothing` (`alpha_rise=0.99`), `freq_power_filter` (`0.97`), `delay_ms: 0` | ~0–5 ms | **~0–2 ms** | **~0–3 ms** | Near-instant attack. |
| **4. Virtual render loop** | `wait_for_audio_hop()` phase-locked wakeup in `Virtual.thread_function()` | ~8–25 ms | **~1–4 ms** | **~1–4 ms** | Renders immediately behind each audio hop (eliminates ~33 ms worst-case frame miss). |
| **5. Network + WLED + wire** | `DDP` UDP, Wi-Fi sleep disabled, 36-LED tubes (`~1.2 ms` wire) | ~5–25 ms | **~3–10 ms** | **~3–10 ms** | No ESP32 modem-sleep jitter spikes. |
| **Total End-to-End** | | **~80–130 ms** | **~30–55 ms** *(typ. ~38–45 ms)* | **~41–68 ms** *(typ. ~48–55 ms @ 1024)* / **~58–85 ms** *(@ 2048)* | **~55–65% faster on kicks**; **~55–60 ms faster** on continuous bands @ `1024`. |

---

## Quick Wins (Config / OS / WLED — ~34–51 ms savings, zero code)

1. **[Done]** **Live `fft_size` toggle (`4096` → `2048` / `1024`)** *(saves ~34–51 ms!)*
   - At LedFx's internal `MIC_RATE = 30000 Hz`, `2048` halves the STFT window (`136.5 ms → 68.3 ms`, center delay `68.3 ms → 34.1 ms`, `14.6 Hz` bins), and `1024` drops center delay to `~17.1 ms` (`29.3 Hz` bins, ~51% Hann overlap at `hop = 500`) with auto-tuned `Melbank` decay/AGC smoothing and sub-bass bin interpolation/equalization so `1024` stays smooth without jitter or low-end gaps.
   - Live-switchable in **EQ & Spectrum** (`FFT: 1024 (Fast) | 2048 (Sharp)`) without restarting LedFx.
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
