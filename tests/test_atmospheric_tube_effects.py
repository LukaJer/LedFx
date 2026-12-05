from pathlib import Path
from types import SimpleNamespace
from typing import Protocol, TypeVar

import numpy as np

from ledfx.configuration.plugin import PluginConfig
from ledfx.effects import Effects
from ledfx.effects.tube_echo import TubeEchoEffect
from ledfx.effects.tube_fluorescent import TubeFluorescentEffect
from ledfx.effects.tube_halo import TubeHaloEffect
from ledfx.effects.tube_tide import TubeTideEffect
from ledfx.virtuals import restarts_effect


class _RenderEffect(Protocol):
    pixels: np.ndarray | None

    def __init__(self, ledfx: object, config: dict[str, object]) -> None: ...
    def on_activate(self, pixel_count: int) -> None: ...


_T = TypeVar("_T", bound=_RenderEffect)


def _make_audio_stub(
    *, low: float = 0.0, mid: float = 0.0, high: float = 0.0, onset: bool = False
) -> SimpleNamespace:
    return SimpleNamespace(
        lows_power=lambda filtered=False: np.array([low]),
        mids_power=lambda filtered=False: np.array([mid]),
        high_power=lambda filtered=False: np.array([high]),
        onset=lambda: onset,
        volume_beat_now=lambda: onset,
        energy_state=lambda: "normal",
    )


def _bind_effect(
    eff_cls: type[_T], pixel_count: int, cfg: dict[str, object]
) -> _T:
    fake_ledfx = SimpleNamespace(config_dir=Path("/tmp"))
    eff = eff_cls(fake_ledfx, cfg)
    eff.pixels = np.zeros((pixel_count, 3), dtype=np.float64)
    eff.on_activate(pixel_count)
    return eff


def test_atmospheric_effects_registered_and_no_unused_gradient_fields() -> None:
    fake_ledfx = SimpleNamespace(config_dir=Path("/tmp"), audio=None)
    effects = Effects(fake_ledfx)
    classes = effects.classes()
    assert classes.get("tube_tide") is TubeTideEffect
    assert classes.get("tube_echo") is TubeEchoEffect
    assert classes.get("tube_halo") is TubeHaloEffect

    for eff_cls in (TubeTideEffect, TubeEchoEffect, TubeHaloEffect):
        fields = eff_cls.Config.model_fields
        for unused in ("gradient", "gradient_roll", "color_by_intensity"):
            assert unused not in fields


def test_tube_tide_modes_elements_sizes_and_ring_uniformity() -> None:
    for mode in (
        "breathing_tide",
        "horizon_tilt",
        "slow_pendulum",
        "center_breathe",
    ):
        for elem in ("ring", "bar", "tube"):
            for px in (216, 72, 50):
                eff = _bind_effect(
                    TubeTideEffect,
                    px,
                    {
                        "tide_mode": mode,
                        "accent_enabled": True,
                        "accent_element": elem,
                        "accent_band": "beat",
                        "audio_band": "bass",
                    },
                )
                eff._last_acc_hit = 0.0
                eff.audio_data_updated(
                    _make_audio_stub(low=0.7, mid=0.5, high=0.8, onset=True)
                )
                eff._last_time -= 0.05
                eff.render()
                assert eff.pixels is not None
                assert eff.pixels.shape == (px, 3)
                assert np.all(np.isfinite(eff.pixels))
                assert float(np.min(eff.pixels)) >= 0.0
                assert float(np.max(eff.pixels)) <= 255.0

    # Without accent shimmers, every 4-side ring must be strictly uniform across all 4 sides
    for mode in (
        "breathing_tide",
        "horizon_tilt",
        "slow_pendulum",
        "center_breathe",
    ):
        eff = _bind_effect(
            TubeTideEffect,
            216,
            {
                "tide_mode": mode,
                "accent_enabled": False,
                "base_brightness": 0.25,
                "tide_brightness": 0.9,
            },
        )
        eff.audio_data_updated(_make_audio_stub(low=0.6, mid=0.4, high=0.3))
        eff._last_time -= 0.1
        eff.render()
        assert eff.pixels is not None
        grid = eff.pixels.reshape(6, 4, 9, 3)
        for side in range(1, 4):
            assert np.allclose(grid[:, side, :, :], grid[:, 0, :, :])


def test_tube_echo_modes_elements_sizes_and_granularity() -> None:
    for mode in ("head_to_tip", "tip_to_head", "center_out", "tube_cascade"):
        for elem in ("bar", "ring", "tube"):
            for px in (216, 72, 50):
                eff = _bind_effect(
                    TubeEchoEffect,
                    px,
                    {
                        "ripple_mode": mode,
                        "ripple_scope": "all_tubes",
                        "ripple_trigger": "auto_slow",
                        "bloom_enabled": True,
                        "bloom_element": elem,
                        "bloom_trigger": "beat",
                    },
                )
                eff._last_ripple_time = 0.0
                eff._last_bloom_time = 0.0
                eff.audio_data_updated(
                    _make_audio_stub(low=0.8, mid=0.7, high=0.5, onset=True)
                )
                eff._last_time -= 0.05
                eff.render()
                assert eff.pixels is not None
                assert eff.pixels.shape == (px, 3)
                assert np.all(np.isfinite(eff.pixels))
                assert float(np.min(eff.pixels)) >= 0.0
                assert float(np.max(eff.pixels)) <= 255.0

    # With bloom disabled, traveling ripples remain uniform across all 4 sides of every ring
    for mode in ("head_to_tip", "tip_to_head", "center_out", "tube_cascade"):
        eff_r = _bind_effect(
            TubeEchoEffect,
            216,
            {
                "ripple_mode": mode,
                "ripple_trigger": "auto_slow",
                "bloom_enabled": False,
                "ripple_brightness": 1.0,
            },
        )
        eff_r._last_ripple_time = 0.0
        eff_r.render()
        eff_r._last_time -= 0.1
        eff_r.render()
        assert eff_r.pixels is not None
        grid_r = eff_r.pixels.reshape(6, 4, 9, 3)
        for side in range(1, 4):
            assert np.allclose(grid_r[:, side, :, :], grid_r[:, 0, :, :])

    # With bloom_element="bar" and ripples suppressed, each 9-segment bar is uniform along all 9 segments
    eff_b = _bind_effect(
        TubeEchoEffect,
        216,
        {
            "base_brightness": 0.0,
            "base_pulse": 0.0,
            "ripple_brightness": 0.0,
            "ripple_trigger": "highs",
            "bloom_enabled": True,
            "bloom_element": "bar",
            "bloom_trigger": "beat",
            "bloom_count": 2,
        },
    )
    eff_b._last_bloom_time = 0.0
    eff_b.audio_data_updated(_make_audio_stub(low=0.8, mid=0.8, onset=True))
    eff_b._last_time -= 0.1
    eff_b.render()
    assert eff_b.pixels is not None
    assert float(np.max(eff_b.pixels)) > 10.0
    grid_b = eff_b.pixels.reshape(6, 4, 9, 3)
    for seg in range(1, 9):
        assert np.allclose(grid_b[:, :, seg, :], grid_b[:, :, 0, :])


def test_tube_halo_modes_elements_sizes_and_bar_uniformity() -> None:
    for h_mode in ("orbit", "breathe_orbit", "opposing_bars", "aurora_curtain"):
        for c_mode in ("vertical_fade", "center_glow", "slow_drift", "band_lift"):
            for elem in ("ring", "bar", "tube"):
                for px in (216, 72, 50):
                    eff = _bind_effect(
                        TubeHaloEffect,
                        px,
                        {
                            "halo_mode": h_mode,
                            "curtain_enabled": True,
                            "curtain_mode": c_mode,
                            "shimmer_enabled": True,
                            "shimmer_element": elem,
                            "shimmer_band": "beat",
                        },
                    )
                    eff._last_shim_time = 0.0
                    eff.audio_data_updated(
                        _make_audio_stub(low=0.7, mid=0.8, high=0.9, onset=True)
                    )
                    eff._last_time -= 0.05
                    eff.render()
                    assert eff.pixels is not None
                    assert eff.pixels.shape == (px, 3)
                    assert np.all(np.isfinite(eff.pixels))
                    assert float(np.min(eff.pixels)) >= 0.0
                    assert float(np.max(eff.pixels)) <= 255.0

    # With curtain and shimmer disabled, every 9-segment bar must be uniform along its length
    for h_mode in ("orbit", "breathe_orbit", "opposing_bars", "aurora_curtain"):
        eff = _bind_effect(
            TubeHaloEffect,
            216,
            {
                "halo_mode": h_mode,
                "curtain_enabled": False,
                "shimmer_enabled": False,
            },
        )
        eff.audio_data_updated(_make_audio_stub(low=0.5, mid=0.7, high=0.4))
        eff._last_time -= 0.1
        eff.render()
        assert eff.pixels is not None
        grid = eff.pixels.reshape(6, 4, 9, 3)
        for seg in range(1, 9):
            assert np.allclose(grid[:, :, seg, :], grid[:, :, 0, :])


def test_atmospheric_in_place_color_updates() -> None:
    # Tube Tide
    eff_tide = _bind_effect(
        TubeTideEffect,
        216,
        {
            "base_color": "#000000",
            "base_brightness": 1.0,
            "tide_color": "#000000",
            "tide_brightness": 1.0,
            "accent_enabled": False,
        },
    )
    for key in ("base_color", "tide_color", "accent_color"):
        assert (
            restarts_effect(eff_tide, PluginConfig.model_validate({key: "#123456"}))
            is False
        )
    eff_tide.update_config({"base_color": "#00ff80", "tide_color": "#00ff80"})
    eff_tide.render()
    assert eff_tide.pixels is not None
    assert np.allclose(eff_tide.pixels[0], [0.0, 255.0, 128.0], atol=1.0)

    # Tube Echo
    eff_echo = _bind_effect(
        TubeEchoEffect,
        216,
        {
            "base_color": "#000000",
            "base_brightness": 1.0,
            "base_pulse": 0.0,
            "ripple_brightness": 0.0,
            "bloom_enabled": False,
        },
    )
    for key in (
        "base_color",
        "ripple_color",
        "ripple_alt_color",
        "bloom_color",
    ):
        assert (
            restarts_effect(eff_echo, PluginConfig.model_validate({key: "#123456"}))
            is False
        )
    eff_echo.update_config({"base_color": "#ff4010"})
    eff_echo.render()
    assert eff_echo.pixels is not None
    assert np.allclose(eff_echo.pixels[0], [255.0, 64.0, 16.0], atol=1.0)

    # Tube Halo
    eff_halo = _bind_effect(
        TubeHaloEffect,
        216,
        {
            "base_color": "#000000",
            "halo_mid_color": "#000000",
            "halo_color": "#000000",
            "shadow_floor": 0.8,
            "halo_brightness": 0.8,
            "curtain_enabled": False,
            "shimmer_enabled": False,
        },
    )
    for key in ("base_color", "halo_color", "halo_mid_color", "shimmer_color"):
        assert (
            restarts_effect(eff_halo, PluginConfig.model_validate({key: "#123456"}))
            is False
        )
    eff_halo.update_config(
        {
            "base_color": "#3366ff",
            "halo_mid_color": "#3366ff",
            "halo_color": "#3366ff",
        }
    )
    eff_halo.render()
    assert eff_halo.pixels is not None
    assert np.allclose(eff_halo.pixels[0], [51.0 * 0.8, 102.0 * 0.8, 255.0 * 0.8], atol=1.0)


def test_atmospheric_zero_brightness_overlays_preserve_lit_base() -> None:
    expected_base = np.array([255.0 * 0.8, 128.0 * 0.8, 64.0 * 0.8])

    # TubeTideEffect: accent_brightness=0.0 must not darken lit base/tide layer
    eff_tide = _bind_effect(
        TubeTideEffect,
        216,
        {
            "base_color": "#ff8040",
            "base_brightness": 0.8,
            "tide_color": "#ff8040",
            "tide_brightness": 0.8,
            "accent_enabled": True,
            "accent_color": "#00ff00",
            "accent_brightness": 0.0,
            "accent_band": "beat",
            "accent_attack": 0.02,
        },
    )
    eff_tide._last_acc_hit = 0.0
    eff_tide.audio_data_updated(_make_audio_stub(low=0.9, high=0.9, onset=True))
    eff_tide._last_time -= 0.05
    eff_tide.render()
    assert np.any(eff_tide._acc_cur > 0.0)
    assert eff_tide.pixels is not None
    assert np.allclose(eff_tide.pixels, expected_base[None, :], atol=1e-6)

    # TubeEchoEffect: ripple_brightness=0.0 must not darken lit base layer when ripples spawn
    eff_echo_rip = _bind_effect(
        TubeEchoEffect,
        216,
        {
            "base_color": "#ff8040",
            "base_brightness": 0.8,
            "base_pulse": 0.0,
            "ripple_trigger": "auto_slow",
            "ripple_brightness": 0.0,
            "bloom_enabled": False,
        },
    )
    eff_echo_rip._last_ripple_time = 0.0
    eff_echo_rip.render()
    eff_echo_rip._last_time -= 0.1
    eff_echo_rip.render()
    assert len(eff_echo_rip._ripples) > 0
    assert eff_echo_rip.pixels is not None
    assert np.allclose(eff_echo_rip.pixels, expected_base[None, :], atol=1e-6)

    # TubeEchoEffect: bloom_brightness=0.0 must not darken lit base layer when blooms trigger
    eff_echo_bloom = _bind_effect(
        TubeEchoEffect,
        216,
        {
            "base_color": "#ff8040",
            "base_brightness": 0.8,
            "base_pulse": 0.0,
            "ripple_trigger": "highs",
            "ripple_brightness": 0.0,
            "bloom_enabled": True,
            "bloom_trigger": "beat",
            "bloom_brightness": 0.0,
            "bloom_attack": 0.05,
        },
    )
    eff_echo_bloom._last_bloom_time = 0.0
    eff_echo_bloom.audio_data_updated(_make_audio_stub(low=0.9, mid=0.9, onset=True))
    eff_echo_bloom._last_time -= 0.05
    eff_echo_bloom.render()
    assert np.any(eff_echo_bloom._bloom_cur > 0.0)
    assert eff_echo_bloom.pixels is not None
    assert np.allclose(eff_echo_bloom.pixels, expected_base[None, :], atol=1e-6)


def test_tube_fluorescent_modes_sag_and_registration() -> None:
    fake_ledfx = SimpleNamespace(config_dir=Path("/tmp"), audio=None)
    effects = Effects(fake_ledfx)
    assert effects.classes().get("tube_fluorescent") is TubeFluorescentEffect
    assert TubeFluorescentEffect.RESTART_ON_COLOR_CHANGE is False

    for mode in ("ignition_sputter", "single_tube", "all_tubes", "bar_arc"):
        for px in (216, 72, 50):
            eff = _bind_effect(
                TubeFluorescentEffect,
                px,
                {
                    "flicker_mode": mode,
                    "trigger_source": "highs",
                    "sag_amount": 0.8,
                },
            )
            eff._last_hit_time = 0.0
            eff.audio_data_updated(_make_audio_stub(low=0.85, high=0.9, onset=True))
            eff._last_time -= 0.02
            eff.render()
            assert eff.pixels is not None
            assert eff.pixels.shape == (px, 3)
            assert np.all(np.isfinite(eff.pixels))
            assert eff._sag_env > 0.0
            assert np.any(eff._strike_env > 0.0)
