# Plan A1 — RGBW White-Channel Extraction & Output Gamma / Black-Crush Curve

> **Status:** Implemented (code + offline unit/wire tests complete; physical tube hardware verification checklist in Section 8 pending)
> **Scope:** Output-layer RGB→RGBW extraction (`DDP` `0x1B` 4-byte wire protocol), float-domain output gamma + black-crush curve (+ optional temporal dithering), `/control` Physical Tubes UI, and hardware verification checklist for `wledbb00`–`wledbb09`.
> **Related docs:** [EFFECT_DESIGN.md](../EFFECT_DESIGN.md), [TUBE_SMOOTHNESS.md](../TUBE_SMOOTHNESS.md), [ROADMAP.md](../ROADMAP.md)

---

## 1. Goals & Design Principles

1. **Zero Effect/Virtual Disruption (Level 1 Output-Layer Architecture)**
   - Effects, `Virtual` frames, `scenes.json`, `palettes.json`, and Sim previews remain standard `(N, 3)` RGB `float64` in `[0.0, 255.0]`.
   - All contrast shaping (`black_crush`, `output_gamma`), optional temporal dithering, and `RGB → RGBW` extraction live cleanly at the **device output stage** (`Device` / `DDPDevice` / `WLEDDevice`).
2. **Real-World Tube Visual Quality**
   - **Saturated colors stay pure RGB**: no WLED auto-white desaturating vivid reds/cyans/ambers inside frosted polycarbonate diffusers.
   - **Intentional whites, blinders, strobes & warm ambient fills use the dedicated `W` LED**: punchier, cleaner, lower current/heat, and tunable for warm-white vs. neutral-white SK6812 chips.
   - **Deep blacks & high contrast**: LedFx-side float-domain `output_gamma` + `black_crush` eliminates milky `1–15%` diffuser wash without double-quantization banding.
3. **100% Backwards Compatibility**
   - Default values (`white_mode="None"`, `output_gamma=1.0`, `black_crush=0.0`, `temporal_dither=False`) leave existing RGB DDP packet output (`ledfx_senders.DDPSender`, header `0x40 0x02 0x0B 0x01`) bit-for-bit identical so all existing unit tests (`tests/test_native_packet_senders.py`, `tests/test_wled_native_destination.py`) pass unchanged.

---

## 2. Verified Codebase Findings & Constraints

| Component | Current Behavior | Implication for A1 |
| --- | --- | --- |
| `config/devices.json` | All 10 tubes (`wledbb00`–`wledbb09`, note `wled-bb03` & `wled-bb05`) already have `"type": "wled"`, `"pixel_count": 36`, `"refresh_rate": 45`, `"sync_mode": "DDP"`, **`"rgbw_led": true`**. | No hardware re-discovery needed to know tubes are RGBW; `WLEDDevice.async_initialize()` already populates `rgbw_led` from WLED `/json`. |
| `ledfx/devices/wled.py` | `WLEDDevice` delegates to `self.subdevice` (`DDPDevice` / `UDPRealtimeDevice` / `E131Device`). `rgbw_led` is stored as an untyped `extra="allow"` key and never read. `setup_subdevice()` (`wled.py:120-143`) only forwards `name`, `ip_address`, `pixel_count`, `refresh_rate`. | Declare `rgbw_led` and output fields explicitly on `WLEDDevice.Config` and forward them into `setup_subdevice()`. |
| `ledfx/devices/ddp.py` & `ledfx_senders` (`0.4.0`) | `DDPSender` wraps compiled `_native.PacketEngine("ddp", ...)` and **hardcodes DDP `data_type = 0x0B`** (3-byte RGB) even if `channel_count = pixel_count * 4`. Also, `_native.PacketEngine.send()` **does not clamp floats** (`-5.0 → 251`, `260.0 → 4`!). | True 4-byte RGBW DDP (`data_type = 0x1B`) requires a dedicated `DDPRgbwSender` class; **all** output transforms must clamp to `[0, 255]` (`np.uint8`) before passing to either sender. |
| `tests/test_native_packet_senders.py` | Asserts `isinstance(d.subdevice, DDPDevice)`, `not hasattr(d.subdevice, "_sock")`, header `bytes([0x40, 2, 11, 1])`, and `sender.closed` on deactivate. | Keep `ledfx_senders.DDPSender` when `white_mode == "None"`; encapsulate UDP socket inside `DDPRgbwSender` (never `DDPDevice._sock`). |
| `ledfx/devices/__init__.py` (`Device.update_pixels`, `L254-269`) | `preview_sampler` snapshots `frame.copy()` *before* `flush(frame)`, then `DeviceUpdateEvent(self.id, frame)` fires *after* `flush(frame)` with the **same `frame` reference**. | Output transforms in `flush()` must **never mutate `frame` in-place** (produce a new buffer) so `Real` / `Optics` UI previews stay clean and un-corrupted. |
| `ledfx/devices/utils/rgbw_conversion.py` | Already implements vectorized NumPy `WHITE_FUNCS_MAPPING`: `"None"`, `"Zero"`, `"Brighter"`, `"Accurate"` (used by `ArtNetDevice` and `RPI_WS281X`). | Reuse and extend this module cleanly rather than inventing a second disconnected converter. |
| `ledfx/virtuals.py` (`assemble_frame`, `L1028-1032`) | Applies `max_brightness * global_brightness` in `float64` `[0..255]`, with no gamma or quantization. | Running gamma + black-crush + optional dither in `Device.flush()` on `float64` *after* brightness scaling avoids double-quantization banding at low brightness. |

---

## 3. Signal Processing Pipeline (Float64 → Hardware Bytes)

Inside a shared helper `ledfx/devices/utils/output_conditioning.py` (fast vectorized NumPy, zero in-place mutation of `frame`):

```
Virtual float64 (N, 3) [0..255]  (already brightness-scaled)
  │
  ├─ 1. Clip to [0.0, 255.0]  (guard against out-of-range effect/filter floats)
  │
  ├─ 2. Black-Crush Floor (if black_crush > 0.0)
  │     - Parameter: `black_crush` in [0.0, 0.25] (fraction of 255, e.g. 0.03 = ~7.6/255)
  │     - Hard-or-knee crush on pixel luminance (or per-channel):
  │       Recommended **per-channel soft-remapped floor**:
  │         t = black_crush * 255.0
  │         out = np.where(x <= t, 0.0, (x - t) * (255.0 / (255.0 - t)))
  │       Why per-channel? Also strips faint secondary-channel bleed (e.g. R=255, G=6, B=4
  │       becomes pure R=255, G=0, B=0) which keeps diffused hues deeply saturated!
  │
  ├─ 3. Output Gamma Curve (if output_gamma != 1.0)
  │     - Parameter: `output_gamma` in [0.5, 3.5], default `1.0` (typical physical target: `1.8–2.4`
  │       when WLED realtime gamma is OFF)
  │     - Formula: `out = 255.0 * np.power(out / 255.0, output_gamma)`
  │     - Performance note: for `(36, 3)` floats (`108` elements), `np.power` takes ~3 µs;
  │       for larger strips (`>256` px), an optional 4096-entry LUT can be cached in `config_updated()`.
  │
  ├─ 4. RGB → RGBW Extraction (DDP/WLED when white_mode != "None", producing float64 (N, 4))
  │     - Modes (extending `rgbw_conversion.py`):
  │       * `"None"`     — 3-channel RGB (`0x0B`), lets WLED run its own Auto-White setting.
  │       * `"Zero"`     — 4-channel RGBW (`0x1B`) with `W = 0` (forces WLED W channel dark;
  │                        guarantees 100% pure RGB saturation even if WLED auto-white is on).
  │       * `"Accurate"` — `w = min(R, G, B)`; `[R - w, G - w, B - w, w]`. Cleanest hue/brightness
  │                        preservation; desaturated neutrals shift purely onto W.
  │       * `"Brighter"` — `w = min(R, G, B)`; `[R, G, B, w]`. Adds W on top of RGB for maximum
  │                        blinder/strobe punch.
  │       * `"Dual"`     — Weighted split (`white_balance_ratio`, default `0.65`):
  │                        `w = min(R, G, B) * white_gain`; subtracts `w * sub_ratio` from RGB.
  │                        Useful when W LED is noticeably warmer/cooler or dimmer than RGB white.
  │     - Optional **White Temperature Compensation** (`white_tint`: `"neutral"` | `"warm_3000k"` | `"cool_6000k"`,
  │       or `white_gain: 0.0..1.0` default `1.0`):
  │       For warm-white SK6812 (`~3000K`), subtracting full equal `(w, w, w)` makes pure white look
  │       slightly amber. Subtracting `(w, 0.85*w, 0.65*w)` (or leaving residual blue in RGB) yields
  │       crisp neutral strobe whites while warm amber/candle scenes route naturally into W!
  │       *(Phase 1 can ship `white_mode` + `white_gain`; temperature matrix can be toggled as `white_tint`.)*
  │
  ├─ 5. Optional Temporal Error-Diffusion / Triangular Dithering (`temporal_dither: bool = False`)
  │     - Directly solves `TUBE_SMOOTHNESS.md` low-end `0, 1, 2` stepping when `output_gamma >= 2.0`:
  │     - Adds deterministic per-frame low-discrepancy bias `(frame_idx % 4) / 4.0` (or per-pixel
  │       ordered Bayer/R2 residual `[-0.5, +0.5)` LSB) **only on non-zero channels (`out > 0.0`)**
  │       so true `0.0` black NEVER flickers to `1`!
  │     - At 45 FPS, 4-phase ordered dither gives effective 10-bit resolution in dark fades
  │       without visible flicker.
  │
  └─ 6. Clamp & Cast: `np.clip(out, 0.0, 255.0).astype(np.uint8)`
```

---

## 4. DDP RGBW Wire Protocol (`DDPRgbwSender`)

### Header Format (10 bytes, big-endian, DDP v1)
Matches WLED's `udp.cpp` DDP parser and `ledfx_senders.DDPSender` chunking:

| Byte(s) | Field | Value |
| --- | --- | --- |
| `0` | Flags | `0x40` (`VER1`) on intermediate packets; `0x41` (`VER1 \| PUSH`) on final packet of frame |
| `1` | Sequence | Rotating `1..15` (`seq = (seq % 15) + 1`, skipping `0` per DDP spec) |
| `2` | Data Type | **`0x1B`** (`27` = `00_011_011`: `TTT=3` RGBW, `SSS=3` 8-bit) |
| `3` | Destination ID | `self.config.destination_id` (default `1`) |
| `4..7` | Byte Offset | `uint32` big-endian byte offset (`0`, `1440`, `2880`, ...) |
| `8..9` | Payload Length | `uint16` big-endian payload byte count (`<= 1440`, multiple of 4 = max 360 RGBW pixels/packet) |

- For our **36-pixel tubes**: `36 × 4 = 144` payload bytes → **154-byte single UDP datagram** (zero fragmentation).
- **Class Interface (`ledfx/devices/ddp.py` or `ledfx/devices/utils/ddp_rgbw_sender.py`)**:
  - `class DDPRgbwSender`:
    - `__init__(self, pixel_count: int, *, destination: str, port: int = 4048, destination_id: int = 1)`
    - `send(self, frame: np.ndarray) -> None` — expects `(N, 4)` `uint8` (flattens & chunks at `1440` bytes, sets `PUSH` on last chunk, sends via `self._sock.sendto(...)`).
    - `close(self) -> None` — closes `self._sock`, sets `self._closed = True`.
    - `@property def closed(self) -> bool`
  - **Pyrefly strict typing (`ledfx/devices/native_packet.py`)**:
    - Add `DDPRgbwSender` to the `self._sender` type union (or define a small `PacketSender(Protocol)` with `send`, `close`, `closed`).
  - **Socket ownership**: `self._sock` lives strictly inside `DDPRgbwSender`, preserving `assert not hasattr(d.subdevice, "_sock")` in `tests/test_native_packet_senders.py`.

---

## 5. Config Schema & Live Update Strategy

### Fields to Add

1. **On `Device.Config` (`ledfx/devices/__init__.py`)** *(shared across WLED, DDP, DMX, ArtNet, etc.)*:
   - `output_gamma: Annotated[float, Field(ge=0.5, le=3.5)] = 1.0`
   - `black_crush: Annotated[float, Field(ge=0.0, le=0.25)] = 0.0`
   - `temporal_dither: bool = False`
   - **NOT in `OUTPUT_KEYS`!** Changing gamma, black-crush, or dithering updates `self.config` immediately on the next `flush()` with **zero UDP socket teardown or black frame glitch**.

2. **On `DDPDevice.Config` (`ledfx/devices/ddp.py`) & `WLEDDevice.Config` (`ledfx/devices/wled.py`)**:
   - `rgbw_led: bool = False` (formally typed on `WLEDDevice.Config`, matching the existing key already persisted in `config/devices.json`!)
   - `white_mode: Literal["None", "Zero", "Accurate", "Brighter", "Dual"] = "None"`
   - `white_gain: Annotated[float, Field(ge=0.0, le=1.0)] = 1.0` *(scales extracted `W` channel)*
   - `white_tint: Literal["neutral", "warm_3000k", "cool_6000k"] = "neutral"` *(optional RGB-subtraction balance for warm-white SK6812 tubes)*
   - **`OUTPUT_KEYS` rule**:
     - Put `"white_mode"` in `DDPDevice.OUTPUT_KEYS` (or more narrowly, only rebuild sender when `(white_mode != "None")` boolean changes — i.e., switching `None ↔ Accurate` rebuilds `DDPSender ↔ DDPRgbwSender`, while switching `Accurate ↔ Brighter ↔ Zero ↔ Dual` or dragging `white_gain`/`white_tint` happens **live with zero socket restart**!).
     - On `WLEDDevice`: forward `output_gamma`, `black_crush`, `temporal_dither`, `white_mode`, `white_gain`, `white_tint` to `DDPDevice` in `setup_subdevice()` (and update live on `WLEDDevice.config_updated()` without tearing down the subdevice when only live conditioning params change).

3. **DMX USB Consistency (`ledfx/devices/dmx_usb.py` / `ledfx/dmx_universe.py`)**:
   - `DmxUsbDevice` inherits `Device.Config`, so `output_gamma` and `black_crush` work on DMX PARs/washers too (opt-in, default bypass). Optionally allow `DmxUniverseManager.write_fixture_pixels()` to use `white_mode` (`Brighter` default to preserve current DMX behavior, or `Accurate`) in a follow-up.

---

## 6. WLED Interaction & Double-Processing Guardrails

Physical WLED firmware has two settings that directly interact with A1 — **never double-apply either**:

| WLED Web UI Setting | When LedFx A1 is OFF (`default`) | When LedFx A1 is ON |
| --- | --- | --- |
| `LED Preferences → Gamma correction` (default `2.8`) + `Sync Interfaces → Disable realtime gamma` (`no-gc`) | WLED handles gamma (check whether WLED applies it to realtime DDP — varies by WLED build/setting `no-gc`) | **Verify on hardware first!** If WLED applies realtime gamma `2.8`, set LedFx `output_gamma = 1.0` (use `black_crush` only) **OR** disable WLED realtime gamma (`no-gc: true`) and let LedFx own `output_gamma` (`2.0–2.4`) + `temporal_dither = True` so LedFx controls dithering in float64 before 8-bit DDP quantization! |
| `LED Preferences → Auto-calculate white channel from RGB` | WLED computes W from 3-byte `0x0B` RGB DDP packets (`Accurate` / `Brighter` / `Dual` / `None`) | **Automatically bypassed by WLED** when DDP sends `data_type = 0x1B` (4-byte RGBW)! LedFx has 100% deterministic control over `R, G, B, W`. |

> **Recommendation:** Add an optional one-click **"Check WLED Gamma/RGBW Settings"** diagnostic fetch (reading `http://<ip>/json/cfg` from `WLEDDevice`) or status pill in **Tubes → Physical Tubes** showing each tube's `rgbw_led` flag and WLED firmware realtime-gamma state, without silently mutating WLED flash config unless requested.

---

## 7. Frontend `/control` UI Plan (`ledfx_control/scenes-virtuals.js`)

In **Tubes → Physical Tubes** (`renderPhysicalTubes()`, `scenes-virtuals.js:3552-3671`):
1. **Per-Tube Card Additions** (compact collapsible "Output & RGBW" row on each card, showing an `RGBW` badge when `cfg.rgbw_led === true`):
   - `White Mode`: `WLED Auto (RGB)` (`None`) | `Pure RGB (W=0)` (`Zero`) | `Accurate` | `Brighter` | `Dual`
   - `White Gain` (`0%–100%`) & `White Tint` (`Neutral` | `Warm 3000K` | `Cool 6000K`) — visible only when `white_mode !== "None"`
   - `Output Gamma` (`1.0`–`3.0`, step `0.1`, default `1.0`)
   - `Black Crush` (`0%`–`20%`, step `0.5%`, default `0%`)
   - `Dither` toggle (`OFF`/`ON`)
2. **Bulk Action Bar ("Apply Output Calibration to All WLED Tubes")**:
   - At the top of `#physicalTubesGrid`, add a single shared calibration strip that sets `white_mode`, `white_gain`, `white_tint`, `output_gamma`, `black_crush`, `temporal_dither` across all 10 `wledbb00`–`wledbb09` devices in one click (via parallel `PUT /api/devices/{id}`) so you never have to hand-edit 10 cards during a soundcheck!

---

## 8. Verification Plan

### Offline Automated Tests (Can Run Immediately Before Hardware)
1. **Unit tests (`tests/test_rgbw_and_output_conditioning.py`)**:
   - Bypass test: `gamma=1.0, black_crush=0.0, dither=False` returns identical clamped `uint8` values without mutating input `frame`.
   - Black-crush test: values `<= black_crush * 255` become `0`; full `255` stays `255`; faint secondary channels stripped cleanly.
   - Gamma test: `gamma=2.2` maps `128 → ~55` (`255 * (128/255)^2.2`), strictly monotonic, clipped `[0, 255]`.
   - Temporal dither test: true `0.0` pixels stay strictly `0` across all dither phases; fractional `0.5` alternates `0/1` with mean `0.5`.
   - RGBW extraction tests: `Zero`, `Accurate` (`[255,255,255] → [0,0,0,255]`, `[255,0,0] → [255,0,0,0]`), `Brighter` (`[255,255,255] → [255,255,255,255]`), `Dual`, and `warm_3000k` tint subtraction.
   - `DDPRgbwSender` wire-format capture test (loopback UDP socket): verifies 10-byte header (`flags=0x41`, `seq=1..15`, `data_type=0x1B`, `dest_id=1`, `offset=0`, `len=144` for 36 px), multi-packet chunking for `>360` px (`0x40` then `0x41`, offset `1440`), and `.close()` / `.closed`.
   - Regression test: existing `tests/test_native_packet_senders.py` and `tests/test_wled_native_destination.py` pass untouched.

### Physical Tube Hardware Verification (Once Back with `wledbb00`–`wledbb09`)
- [ ] Confirm SK6812 white LED color temperature on `wledbb00` (`Warm 3000K` vs `Neutral 4000K` vs `Cool 6000K`) by sending `[0, 0, 0, 255]` (`Accurate` with `#ffffff`).
- [ ] Confirm WLED `no-gc` / realtime gamma behavior on a slow `0 → 255` ramp with `output_gamma = 1.0` vs `2.2` and `temporal_dither = True`.
- [ ] Compare `White Mode`: `None` (WLED Auto) vs `Zero` (pure RGB) vs `Accurate` vs `Brighter` on:
  1. Pure saturated red/blue/cyan scenes (`Sandwell`, `Monolith`) — verify zero diffuser pastel wash.
  2. White strobe / `Hold Blinder` — verify punch & neutral tint.
  3. Warm ambient / `Xmas` / `Candle Shimmer` — verify smooth dim fades with `temporal_dither = True` and `black_crush = 0.02–0.04`.
- [ ] Verify packet latency / smoothness at 45 FPS across all 10 tubes (144 B vs 108 B UDP payload — negligible 36 B delta per packet).

---

## 9. Open Decisions to Confirm Before Coding

1. **Default `white_mode` for existing `wledbb00`–`wledbb09`**: Keep `"None"` as default in code (safe zero-surprise rollout) and apply `"Accurate"` or `"Dual"` via the bulk Physical Tubes calibration bar once verified on hardware? *(Recommended: Yes)*
2. **`output_gamma` + `black_crush` scope**: Put on `Device.Config` (applies to WLED, DDP, and optionally DMX) or WLED/DDP only? *(Recommended: `Device.Config` with defaults `1.0` / `0.0` so all output devices share one clean path.)*
3. **Preview parity**: Should `Real` / `Optics` preview continue showing pre-gamma RGB (so `Optics` doesn't double-apply contrast), or show a subtle badge when `black_crush > 0` / `white_mode != "None"`? *(Recommended: Keep `frame` unmutated so `Optics` preview stays accurate, and show an `RGBW` / `γ` status chip on the Physical Tubes tab.)*
