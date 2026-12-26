"""Output-stage signal conditioning: black-crush, gamma, RGBW extraction, and dithering.

All transforms operate in float64 without mutating the input frame so upstream
virtuals and UI previews remain untouched.
"""

from __future__ import annotations

import numpy as np
from numpy.typing import NDArray

DDP_WHITE_MODES: tuple[str, ...] = ("None", "Zero", "Accurate", "Brighter", "Dual")
WHITE_TINTS: tuple[str, ...] = ("neutral", "warm_3000k", "cool_6000k")

# RGB subtraction multipliers per white LED color temperature.
# Warm 3000K SK6812 leaves residual G/B in RGB so pure white stays crisp neutral
# while warm amber/candle hues map naturally onto the dedicated W emitter.
WHITE_TINT_WEIGHTS: dict[str, tuple[float, float, float]] = {
    "neutral": (1.0, 1.0, 1.0),
    "warm_3000k": (1.0, 0.85, 0.65),
    "cool_6000k": (0.75, 0.90, 1.0),
}

DUAL_SUBTRACT_RATIO: float = 0.65

# 4-phase Bayer-ordered temporal dither offsets in (0, 1).
# Over 4 frames: exact mean for fractional values, zero ripple on exact integers >= 1,
# and true 0.0 is masked out so dark pixels never flicker.
_DITHER_ORDER: NDArray[np.float64] = np.array(
    [0.125, 0.625, 0.375, 0.875], dtype=np.float64
)


def has_conditioning_active(
    *,
    output_gamma: float = 1.0,
    black_crush: float = 0.0,
    temporal_dither: bool = False,
    white_mode: str = "None",
) -> bool:
    """Return True when any output conditioning or RGBW conversion is enabled."""
    return (
        abs(float(output_gamma) - 1.0) > 1e-6
        or float(black_crush) > 1e-6
        or bool(temporal_dither)
        or str(white_mode) != "None"
    )


def extract_rgbw_float(
    rgb: NDArray[np.float64],
    *,
    white_mode: str = "None",
    white_gain: float = 1.0,
    white_tint: str = "neutral",
    dual_subtract_ratio: float = DUAL_SUBTRACT_RATIO,
) -> NDArray[np.float64]:
    """Convert an (N, 3) float64 [0..255] RGB frame into RGB or RGBW float64.

    Never mutates ``rgb`` in-place.
    """
    mode = str(white_mode or "None")
    if mode == "None":
        return rgb

    n_pixels = rgb.shape[0]
    if mode == "Zero":
        w = np.zeros((n_pixels, 1), dtype=np.float64)
        return np.concatenate((rgb, w), axis=1)

    gain = min(max(float(white_gain), 0.0), 1.0)
    w_raw = np.min(rgb, axis=1, keepdims=True)
    w = w_raw * gain

    if mode == "Brighter":
        return np.concatenate((rgb, w), axis=1)

    tint = WHITE_TINT_WEIGHTS.get(str(white_tint), WHITE_TINT_WEIGHTS["neutral"])
    weights = np.array(tint, dtype=np.float64).reshape(1, 3)

    if mode == "Accurate":
        rgb_out = np.maximum(rgb - (w * weights), 0.0)
        return np.concatenate((rgb_out, w), axis=1)

    if mode == "Dual":
        sub_ratio = min(max(float(dual_subtract_ratio), 0.0), 1.0)
        rgb_out = np.maximum(rgb - (w * (sub_ratio * weights)), 0.0)
        return np.concatenate((rgb_out, w), axis=1)

    raise ValueError(f"Unsupported white_mode: {white_mode!r}")


def apply_temporal_dither(
    values: NDArray[np.float64],
    *,
    frame_index: int = 0,
) -> NDArray[np.float64]:
    """Apply deterministic 4-phase ordered temporal dithering to non-zero channels.

    Channels that are strictly <= 0.0 stay 0.0 so black pixels never flicker.
    """
    if values.ndim != 2 or values.shape[0] == 0:
        return values
    n_pixels, n_channels = values.shape
    pixel_idx = np.arange(n_pixels, dtype=np.int64)[:, None]
    chan_idx = np.arange(n_channels, dtype=np.int64)[None, :]
    phase = (int(frame_index) + pixel_idx + chan_idx) & 3
    bias = _DITHER_ORDER[phase]
    return np.where(values > 0.0, values + bias, 0.0)


def condition_output_frame(
    frame: NDArray[np.generic],
    *,
    output_gamma: float = 1.0,
    black_crush: float = 0.0,
    temporal_dither: bool = False,
    frame_index: int = 0,
    white_mode: str = "None",
    white_gain: float = 1.0,
    white_tint: str = "neutral",
) -> NDArray[np.uint8]:
    """Run the full output conditioning pipeline and return a fresh uint8 array.

    Input ``frame`` is never mutated in-place.
    Returns shape ``(N, 3)`` when ``white_mode == "None"`` and ``(N, 4)`` otherwise.
    """
    arr = np.asarray(frame, dtype=np.float64)
    squeeze_1d = False
    if arr.ndim == 1:
        arr = arr.reshape(1, -1)
        squeeze_1d = True

    out = np.clip(
        np.nan_to_num(arr, copy=True, nan=0.0, posinf=255.0, neginf=0.0),
        0.0,
        255.0,
    )

    bc = min(max(float(black_crush), 0.0), 0.25)
    if bc > 1e-6:
        threshold = bc * 255.0
        scale = 255.0 / (255.0 - threshold)
        out = np.where(out <= threshold, 0.0, (out - threshold) * scale)

    gamma = min(max(float(output_gamma), 0.5), 3.5)
    if abs(gamma - 1.0) > 1e-6:
        out = 255.0 * np.power(out / 255.0, gamma)

    if str(white_mode or "None") != "None":
        out = extract_rgbw_float(
            out,
            white_mode=white_mode,
            white_gain=white_gain,
            white_tint=white_tint,
        )

    if temporal_dither:
        out = apply_temporal_dither(out, frame_index=frame_index)

    result = np.ascontiguousarray(np.clip(out, 0.0, 255.0), dtype=np.uint8)
    if squeeze_1d:
        return result[0]
    return result
