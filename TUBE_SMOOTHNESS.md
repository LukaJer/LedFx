# WLED Tube Smoothness Findings

Investigation into why effects look smooth in `/control` Live/Sim View while appearing less smooth or slightly choppy on the physical WLED tubes (`wledbb00`–`wledbb09`).

## Confirmed Primary Cause: Network & WLED Output Pacing

Because Live/Sim View looks smoother than the physical tubes — and lowering `refresh_rate` improved smoothness — LedFx's frame rendering is healthy and the bottleneck is between DDP packet flush and LED output on the WLED tubes.

### 1. WLED Settings (Per Tube Web UI)
- **`Config → WiFi Setup → Disable WiFi sleep` = ON**: Highest-impact setting. When off, the ESP puts the Wi-Fi radio to sleep between UDP packets and wakes late, causing visible micro-stutters.
- **`Config → LED Preferences → Target FPS`**: WLED defaults to **42 FPS**. Sending 62 FPS (or 50 FPS) from LedFx into a 42 FPS WLED output causes frame-rate beat judder (frames constantly dropped or doubled).
  - Set WLED **`Target FPS` to `60`** (higher than LedFx).
  - Set LedFx device **`refresh_rate` to `40–45` FPS** so every incoming DDP packet is rendered immediately without contention.
- **Avoid double-dimming**: Keep WLED's own master brightness at **255** and dim from LedFx (or vice versa). Dimming in both places crushes 8-bit DDP values into `0–15`, causing visible stepping on slow fades and dark colors.
- **Gamma correction**: WLED's default gamma (`2.8`) compresses low RGB values heavily into `0, 1, 2`. If dim fades look stepped on physical LEDs, check WLED's gamma / dithering settings (or add optional LedFx-side temporal dithering before `uint8` DDP quantization).

### 2. Wi-Fi Airtime & Host Connection (6–10 Tubes on 2.4 GHz)
- **Packet load**: All 10 tubes in `config/devices.json` were configured at `refresh_rate: 62` over unicast DDP (`10 × 62 = 620` Wi-Fi packets/sec). Dropping to `40–45` FPS significantly reduces 2.4 GHz airtime contention and retry jitter.
- **Wire the LedFx host via Ethernet**: If the LedFx machine is also on Wi-Fi, every DDP packet traverses 2.4 GHz twice (`Host → AP → Tube`), doubling airtime contention and jitter.
- **2.4 GHz AP tuning**: Use **20 MHz channel width** on channel `1`, `6`, or `11` (40 MHz on 2.4 GHz increases retries on ESP devices), ideally on a dedicated/quiet SSID.

## Secondary Effect-Side Factors

If specific effects still feel stepped even after WLED/Wi-Fi tuning:

1. **`TemporalEffect` (`fade`, `gradient`, etc.) 10 FPS base rate**: `ledfx/effects/temporal.py` uses `DEFAULT_RATE = 1/10s` (`10 FPS` at `speed = 1.0`, or `2–5 FPS` at `speed < 1.0`), even though the virtual flushes at 45–62 FPS.
2. **Coarse vertical resolution (9 rings per tube)**: Each tube is `4 × 9` segments (`grouping=4` = 9 rings). Narrow pulses without sufficient `blur` or width jump 1/9th of the tube height per step.
3. **Audio-hop wakeup & `fft_size: 1024` smoothing**: `Virtual.thread_function()` (`ledfx/virtuals.py`) phase-locks audio-reactive virtuals to `wait_for_audio_hop()`, and `fft_size: 1024` tightens melbank smoothing (`alpha_decay = 0.45`), which can make audio-driven motion feel twitchier if ALSA/PipeWire callbacks jitter.

## Quick Verification Checklist

- [ ] Verify `Disable WiFi sleep` is enabled on all WLED tubes (`wledbb00`–`wledbb09`).
- [ ] Set WLED `Target FPS` to `60` and WLED master brightness to `255` on all tubes.
- [ ] Set LedFx `refresh_rate` to `40–45` FPS in `config/devices.json` for all WLED tubes.
- [ ] Connect the LedFx host over Ethernet when running 6+ tubes.
