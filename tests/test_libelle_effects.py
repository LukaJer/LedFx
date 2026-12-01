from pathlib import Path
from types import SimpleNamespace
from typing import Protocol, TypeVar

import numpy as np
import pytest

from ledfx.configuration.models import Scene, VirtualConfig
from ledfx.configuration.plugin import PluginConfig
from ledfx.effects.tube_band_play import TubeBandPlayEffect
from ledfx.effects.tube_beat_flash import TubeBeatFlashEffect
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


def test_tube_beat_flash_schema_and_single_tube_flash() -> None:
    fields = TubeBeatFlashEffect.Config.model_fields
    for unused in ("gradient", "gradient_roll", "color_by_intensity", "speed", "reactivity", "beat_flash"):
        assert unused not in fields

    eff = _bind_effect(
        TubeBeatFlashEffect,
        216,
        {
            "base_color": "#0000ff",
            "flash_color": "#ffffff",
            "base_brightness": 0.5,
            "decay": 0.5,
            "pick_mode": "sequential",
            "min_beat_gap": 0.05,
        },
    )
    assert eff.config.mirror is False
    eff.render()
    assert eff.pixels is not None
    # Resting uniform color across all 6 tubes
    assert eff.pixels.shape == (216, 3)
    assert np.allclose(eff.pixels[:, 2], 127.5, atol=1.0)
    assert np.allclose(eff.pixels[:, 0], 0.0, atol=1.0)

    # Trigger beat -> only tube 0 (pixels 0..35) flashes white, tubes 1..5 stay at rest
    eff.audio_data_updated(_make_audio_stub(low=0.8, onset=True))
    eff.render()
    assert eff.pixels is not None
    assert np.all(eff.pixels[:36, 0] > 200.0)
    assert np.all(eff.pixels[36:, 0] < 5.0)

    # Random pick never repeats same tube twice in a row
    eff_rand = _bind_effect(TubeBeatFlashEffect, 216, {"pick_mode": "random"})
    seen: list[int] = []
    for _ in range(8):
        nxt = eff_rand._pick_tubes()[0]
        if seen:
            assert nxt != seen[-1]
        seen.append(nxt)


def test_tube_beat_flash_all_modes_styles_and_options() -> None:
    for mode in ("random", "sequential", "bounce", "pairs", "alternate_sides"):
        for style in ("full", "head_fade", "center_out", "tip_fade"):
            eff = _bind_effect(
                TubeBeatFlashEffect,
                216,
                {
                    "pick_mode": mode,
                    "flash_style": style,
                    "flash_count": 2,
                    "alt_flash_color": True,
                    "flash_color": "#ff0000",
                    "flash_alt_color": "#00ff00",
                    "flash_2_color": "#0000ff",
                    "flash_brightness": 0.9,
                    "attack_hold": 0.05,
                    "decay_curve": 1.4,
                    "base_pulse": 0.3,
                    "trigger_source": "beat",
                    "sensitivity": 1.2,
                    "beat_skip": 1,
                    "min_beat_gap": 0.04,
                },
            )
            eff._last_hit_time = 0.0
            eff.audio_data_updated(_make_audio_stub(low=0.9, mid=0.5, high=0.4, onset=True))
            eff.render()
            assert eff.pixels is not None
            assert eff.pixels.shape == (216, 3)
            assert np.all(np.isfinite(eff.pixels))
            assert float(np.min(eff.pixels)) >= 0.0
            assert float(np.max(eff.pixels)) <= 255.0

    # beat_skip=2 skips the 1st beat and flashes on the 2nd beat
    eff_skip = _bind_effect(
        TubeBeatFlashEffect,
        216,
        {"base_color": "#000000", "base_brightness": 0.0, "flash_color": "#ffffff", "beat_skip": 2, "min_beat_gap": 0.04},
    )
    eff_skip._last_hit_time = 0.0
    eff_skip.audio_data_updated(_make_audio_stub(low=0.9, onset=True))
    eff_skip.render()
    assert eff_skip.pixels is not None
    assert float(np.max(eff_skip.pixels)) < 1.0

    eff_skip._last_hit_time = 0.0
    eff_skip.audio_data_updated(_make_audio_stub(low=0.9, onset=True))
    eff_skip.render()
    assert eff_skip.pixels is not None
    assert float(np.max(eff_skip.pixels)) > 200.0


def test_tube_beat_flash_elements_and_dual_layer() -> None:
    # flash_element="bar": each flashed side has all 9 segments identical
    eff_bar = _bind_effect(
        TubeBeatFlashEffect,
        216,
        {
            "base_color": "#000000",
            "base_brightness": 0.0,
            "flash_color": "#ff0000",
            "flash_element": "bar",
            "pick_mode": "sequential",
            "min_beat_gap": 0.04,
        },
    )
    eff_bar._last_hit_time = 0.0
    eff_bar.audio_data_updated(_make_audio_stub(low=0.9, onset=True))
    eff_bar.render()
    assert eff_bar.pixels is not None
    bar_grid = eff_bar.pixels.reshape(6, 4, 9, 3)
    assert np.allclose(bar_grid[0, 0, :, 0], 255.0)
    assert np.allclose(bar_grid[0, 1, :, 0], 0.0)

    # flash_element="ring": each flashed ring has all 4 sides identical
    eff_ring = _bind_effect(
        TubeBeatFlashEffect,
        216,
        {
            "base_color": "#000000",
            "base_brightness": 0.0,
            "flash_color": "#00ff00",
            "flash_element": "ring",
            "pick_mode": "sequential",
            "min_beat_gap": 0.04,
        },
    )
    eff_ring._last_hit_time = 0.0
    eff_ring.audio_data_updated(_make_audio_stub(low=0.9, onset=True))
    eff_ring.render()
    assert eff_ring.pixels is not None
    ring_grid = eff_ring.pixels.reshape(6, 4, 9, 3)
    assert np.allclose(ring_grid[0, :, 0, 1], 255.0)
    assert np.allclose(ring_grid[0, :, 1, 1], 0.0)

    # Dual flash: Flash 1 (alt red/green on beat) + Flash 2 (blue ring on highs) work independently
    eff_dual = _bind_effect(
        TubeBeatFlashEffect,
        216,
        {
            "base_color": "#000000",
            "base_brightness": 0.0,
            "flash_color": "#ff0000",
            "alt_flash_color": True,
            "flash_alt_color": "#00ff00",
            "flash_2_color": "#0000ff",
            "flash_element": "tube",
            "trigger_source": "beat",
            "pick_mode": "sequential",
            "min_beat_gap": 0.04,
            "flash_2_enabled": True,
            "flash_2_element": "ring",
            "flash_2_trigger": "highs",
            "flash_2_count": 2,
            "flash_2_min_gap": 0.03,
        },
    )
    eff_dual._last_hit_time = 0.0
    eff_dual._f2_last_hit_time = 0.0
    eff_dual.audio_data_updated(_make_audio_stub(low=0.9, high=0.9, onset=True))
    eff_dual.render()
    assert eff_dual.pixels is not None
    # First alternating Flash 1 hit uses flash_alt_color (#00ff00), second uses flash_color (#ff0000), while Flash 2 uses flash_2_color (#0000ff)
    assert float(np.max(eff_dual.pixels[:, 1])) > 200.0
    assert float(np.max(eff_dual.pixels[:, 2])) > 200.0

    eff_dual._last_hit_time = 0.0
    eff_dual.audio_data_updated(_make_audio_stub(low=0.9, high=0.0, onset=True))
    eff_dual.render()
    assert eff_dual.pixels is not None
    assert float(np.max(eff_dual.pixels[:, 0])) > 200.0


def test_tube_band_play_all_bands_and_modes_ring_and_band_granularity() -> None:
    for band in ("beat", "bass", "mids", "highs"):
        for mode in (
            "pulse",
            "head_expand",
            "ring_sparkle",
            "band_sparkle",
            "ring_wave",
            "side_spin",
        ):
            eff = _bind_effect(
                TubeBandPlayEffect,
                72,
                {
                    "band": band,
                    "mode": mode,
                    "base_color": "#1b1054",
                    "base_brightness": 0.35,
                    "color": "#00e5ff",
                    "sensitivity": 1.4,
                },
            )
            assert eff.config.mirror is False
            eff.audio_data_updated(
                _make_audio_stub(low=0.8, mid=0.7, high=0.9, onset=(band == "beat"))
            )
            eff.render()
            assert eff.pixels is not None
            assert eff.pixels.shape == (72, 3)
            assert np.all(np.isfinite(eff.pixels))
            assert float(np.min(eff.pixels)) >= 0.0
            assert float(np.max(eff.pixels)) <= 255.0
            assert float(np.max(eff.pixels)) > 10.0

            grid = eff.pixels.reshape(2, 4, 9, 3)
            if mode in ("pulse", "head_expand", "ring_sparkle", "ring_wave"):
                # Every 4-side ring must be identical across all 4 sides
                for side in range(1, 4):
                    assert np.allclose(grid[:, side, :, :], grid[:, 0, :, :])
            elif mode in ("band_sparkle", "side_spin"):
                # Every 9-segment side band must be uniform along all 9 segments
                for seg in range(1, 9):
                    assert np.allclose(grid[:, :, seg, :], grid[:, :, 0, :])

    # Head-expand lights ring g=0 (tube head) brighter than g=8 (wing tip) at mid level
    eff_exp = _bind_effect(
        TubeBandPlayEffect,
        72,
        {
            "band": "mids",
            "mode": "head_expand",
            "base_color": "#000000",
            "base_brightness": 0.0,
            "color": "#00e5ff",
            "sensitivity": 1.0,
        },
    )
    eff_exp.audio_data_updated(_make_audio_stub(mid=0.45))
    eff_exp.render()
    assert eff_exp.pixels is not None
    exp_grid = eff_exp.pixels.reshape(2, 4, 9, 3)
    assert exp_grid[0, 0, 0, 2] > exp_grid[0, 0, 8, 2]


def test_libelle_virtual_and_scene_models_validate() -> None:
    for name in ("Libelle Bottom", "Libelle Mid", "Libelle Top"):
        vcfg = VirtualConfig.model_validate(
            {"name": name, "grouping": 1, "rows": 1, "mapping": "span"}
        )
        assert vcfg.name == name

    beat_flash_ii = Scene.model_validate(
        {
            "name": "Libelle Beat Flash II",
            "scene_tags": "house,dynamic",
            "virtuals": {
                "rotator3000": {
                    "action": "activate",
                    "type": "tube_beat_flash",
                    "config": {
                        "mirror": False,
                        "base_color": "#ff7b00",
                        "flash_color": "#f200ff",
                        "base_brightness": 0.6,
                        "decay": 0.54,
                        "pick_mode": "random",
                        "min_beat_gap": 0.04,
                    },
                }
            },
        }
    )
    assert beat_flash_ii.name == "Libelle Beat Flash II"

    three_band_scene = Scene.model_validate(
        {
            "name": "Libelle 3-Band",
            "scene_tags": "house,dynamic",
            "virtuals": {
                "libelle-bottom": {
                    "action": "activate",
                    "type": "tube_band_play",
                    "config": {
                        "mirror": False,
                        "band": "beat",
                        "mode": "pulse",
                        "base_color": "#2a0814",
                        "base_brightness": 0.25,
                        "color": "#ff2a55",
                    },
                },
                "libelle-mid": {
                    "action": "activate",
                    "type": "tube_band_play",
                    "config": {
                        "mirror": False,
                        "band": "mids",
                        "mode": "head_expand",
                        "base_color": "#1b1054",
                        "base_brightness": 0.45,
                        "color": "#00e5ff",
                    },
                },
                "libelle-top": {
                    "action": "activate",
                    "type": "tube_band_play",
                    "config": {
                        "mirror": False,
                        "band": "highs",
                        "mode": "ring_sparkle",
                        "base_color": "#2d1a00",
                        "base_brightness": 0.35,
                        "color": "#fff2a6",
                    },
                },
            },
        }
    )
    assert len(three_band_scene.virtuals) == 3


def test_tube_beat_flash_base_pulse_source() -> None:
    # base_pulse_source="mids": brightens only when mids is active, ignores lows
    eff_mid = _bind_effect(
        TubeBeatFlashEffect,
        216,
        {
            "base_color": "#ffffff",
            "base_brightness": 0.4,
            "base_pulse": 0.8,
            "base_pulse_source": "mids",
            "trigger_source": "highs",
            "flash_color": "#000000",
        },
    )
    eff_mid.audio_data_updated(_make_audio_stub(low=0.9, mid=0.0, high=0.0, onset=False))
    eff_mid.render()
    assert eff_mid.pixels is not None
    assert np.allclose(eff_mid.pixels[:, 0], 255.0 * 0.4, atol=1.0)

    eff_mid.audio_data_updated(_make_audio_stub(low=0.0, mid=0.8, high=0.0, onset=False))
    eff_mid.render()
    assert eff_mid.pixels is not None
    assert np.allclose(
        eff_mid.pixels[:, 0], 255.0 * min(1.0, 0.4 * (1.0 + 0.8 * 1.2 * 0.8)), atol=1.0
    )

    # base_pulse_source="highs": responds only to highs
    eff_high = _bind_effect(
        TubeBeatFlashEffect,
        216,
        {
            "base_color": "#ffffff",
            "base_brightness": 0.4,
            "base_pulse": 0.8,
            "base_pulse_source": "highs",
            "trigger_source": "bass",
            "flash_color": "#000000",
        },
    )
    eff_high.audio_data_updated(_make_audio_stub(low=0.0, mid=0.9, high=0.0, onset=False))
    eff_high.render()
    assert eff_high.pixels is not None
    assert np.allclose(eff_high.pixels[:, 0], 255.0 * 0.4, atol=1.0)

    eff_high.audio_data_updated(_make_audio_stub(low=0.0, mid=0.0, high=0.8, onset=False))
    eff_high.render()
    assert eff_high.pixels is not None
    assert float(np.mean(eff_high.pixels[:, 0])) > 255.0 * 0.65

    # base_pulse_source="beat": spikes on onset and decays over subsequent frames
    eff_beat = _bind_effect(
        TubeBeatFlashEffect,
        216,
        {
            "base_color": "#ffffff",
            "base_brightness": 0.4,
            "base_pulse": 0.8,
            "base_pulse_source": "beat",
            "trigger_source": "highs",
            "flash_color": "#000000",
        },
    )
    eff_beat.audio_data_updated(_make_audio_stub(low=0.0, mid=0.0, high=0.0, onset=True))
    eff_beat.render()
    assert eff_beat.pixels is not None
    peak_val = float(np.mean(eff_beat.pixels[:, 0]))
    assert peak_val > 255.0 * 0.7

    for _ in range(18):
        eff_beat._last_time -= 0.05
        eff_beat.audio_data_updated(_make_audio_stub(low=0.0, mid=0.0, high=0.0, onset=False))
        eff_beat.render()
    assert eff_beat.pixels is not None
    decayed_val = float(np.mean(eff_beat.pixels[:, 0]))
    assert decayed_val < peak_val - 20.0
    assert np.allclose(decayed_val, 255.0 * 0.4, atol=5.0)


def test_tube_in_place_color_updates_and_independent_flash_brightness() -> None:
    eff_tbf = _bind_effect(
        TubeBeatFlashEffect,
        216,
        {
            "base_color": "#000000",
            "base_brightness": 0.0,
            "flash_color": "#ff0000",
            "flash_alt_color": "#00ff00",
            "flash_2_color": "#0000ff",
            "flash_brightness": 0.25,
            "flash_2_brightness": 1.0,
            "flash_2_enabled": True,
            "flash_2_element": "ring",
            "flash_2_trigger": "highs",
            "flash_2_count": 2,
            "flash_2_min_gap": 0.03,
            "trigger_source": "beat",
            "min_beat_gap": 0.04,
        },
    )
    for k, v in (
        ("base_color", "#112233"),
        ("flash_color", "#445566"),
        ("flash_alt_color", "#778899"),
        ("flash_2_color", "#aabbcc"),
    ):
        assert restarts_effect(eff_tbf, PluginConfig.model_validate({k: v})) is False

    eff_tbf.update_config(
        {
            "base_color": "#102030",
            "flash_color": "#ff0000",
            "flash_2_color": "#0000ff",
        }
    )
    eff_tbf.render()
    assert eff_tbf.pixels is not None
    assert np.allclose(eff_tbf.pixels[0], [0.0, 0.0, 0.0], atol=1.0)
    eff_tbf.update_config({"base_brightness": 1.0})
    eff_tbf.render()
    assert np.allclose(eff_tbf.pixels[0], [16.0, 32.0, 48.0], atol=1.0)

    eff_tbf.update_config({"base_brightness": 0.0})
    eff_tbf._last_hit_time = 0.0
    eff_tbf._f2_last_hit_time = 0.0
    eff_tbf.audio_data_updated(_make_audio_stub(low=0.9, high=0.9, onset=True))
    eff_tbf.render()
    assert eff_tbf.pixels is not None
    red_peak = float(np.max(eff_tbf.pixels[:, 0]))
    blue_peak = float(np.max(eff_tbf.pixels[:, 2]))
    assert np.isclose(red_peak, 255.0 * 0.25, atol=15.0)
    assert np.isclose(blue_peak, 255.0 * 1.0, atol=15.0)

    eff_swap = _bind_effect(
        TubeBeatFlashEffect,
        216,
        {
            "base_color": "#000000",
            "base_brightness": 0.0,
            "flash_color": "#ff0000",
            "flash_2_color": "#0000ff",
            "flash_brightness": 1.0,
            "flash_2_brightness": 0.25,
            "flash_2_enabled": True,
            "flash_2_element": "ring",
            "flash_2_trigger": "highs",
            "flash_2_count": 2,
            "flash_2_min_gap": 0.03,
            "trigger_source": "beat",
            "min_beat_gap": 0.04,
        },
    )
    eff_swap._last_hit_time = 0.0
    eff_swap._f2_last_hit_time = 0.0
    eff_swap.audio_data_updated(_make_audio_stub(low=0.9, high=0.9, onset=True))
    eff_swap.render()
    assert eff_swap.pixels is not None
    assert float(np.max(eff_swap.pixels[:, 0])) > 200.0
    assert float(np.max(eff_swap.pixels[:, 2])) < 80.0

    eff_bp = _bind_effect(
        TubeBandPlayEffect,
        72,
        {"band": "mids", "mode": "pulse", "base_color": "#111111", "color": "#222222"},
    )
    assert restarts_effect(eff_bp, PluginConfig.model_validate({"base_color": "#abcdef"})) is False
    assert restarts_effect(eff_bp, PluginConfig.model_validate({"color": "#fedcba"})) is False
    eff_bp.update_config({"base_color": "#00ff00", "base_brightness": 1.0})
    eff_bp.render()
    assert eff_bp.pixels is not None
    assert np.allclose(eff_bp.pixels[0], [0.0, 255.0, 0.0], atol=1.0)


def test_tube_beat_flash_zero_brightness_overlays_preserve_lit_base() -> None:
    expected_base = np.array([51.0 * 0.8, 102.0 * 0.8, 255.0 * 0.8])
    eff = _bind_effect(
        TubeBeatFlashEffect,
        216,
        {
            "base_color": "#3366ff",
            "base_brightness": 0.8,
            "base_pulse": 0.0,
            "flash_color": "#ff0000",
            "alt_flash_color": True,
            "flash_alt_color": "#00ff00",
            "flash_brightness": 0.0,
            "trigger_source": "beat",
            "min_beat_gap": 0.04,
            "flash_2_enabled": True,
            "flash_2_color": "#ff00ff",
            "flash_2_brightness": 0.0,
            "flash_2_element": "ring",
            "flash_2_trigger": "highs",
            "flash_2_count": 2,
            "flash_2_min_gap": 0.03,
        },
    )

    for _ in range(2):
        eff._last_hit_time = 0.0
        eff._f2_last_hit_time = 0.0
        eff.audio_data_updated(_make_audio_stub(low=0.9, high=0.9, onset=True))
        eff.render()
        assert np.any(eff._f1_env > 0.0)
        assert np.any(eff._f2_env > 0.0)
        assert eff.pixels is not None
        assert np.allclose(eff.pixels, expected_base[None, :], atol=1e-6)

    # Partial flash_brightness blends toward unscaled white instead of punching dark holes
    eff_partial = _bind_effect(
        TubeBeatFlashEffect,
        216,
        {
            "base_color": "#3366ff",
            "base_brightness": 0.8,
            "base_pulse": 0.0,
            "flash_color": "#ffffff",
            "flash_brightness": 0.25,
            "trigger_source": "beat",
            "min_beat_gap": 0.04,
            "flash_2_enabled": False,
        },
    )
    eff_partial._last_hit_time = 0.0
    eff_partial.audio_data_updated(_make_audio_stub(low=0.9, high=0.0, onset=True))
    eff_partial.render()
    assert eff_partial.pixels is not None
    assert np.any(eff_partial._f1_env > 0.0)
    assert np.all(eff_partial.pixels >= expected_base[None, :] - 1e-6)
    assert float(np.max(eff_partial.pixels[:, 2])) > expected_base[2]


def test_tube_band_play_anti_flicker_gate_smoothing_and_sparkle_rate(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now_t = [100.0]
    monkeypatch.setattr("time.monotonic", lambda: now_t[0])

    # 1. Noise gate suppresses quiet band bleed below threshold
    eff_gate = _bind_effect(
        TubeBandPlayEffect,
        72,
        {
            "band": "mids",
            "mode": "pulse",
            "base_color": "#000000",
            "base_brightness": 0.0,
            "color": "#ffffff",
            "sensitivity": 1.0,
            "threshold": 0.15,
            "smoothing": 0.0,
        },
    )
    now_t[0] += 0.016
    eff_gate.audio_data_updated(_make_audio_stub(mid=0.10))
    eff_gate.render()
    assert eff_gate.pixels is not None
    assert np.allclose(eff_gate.pixels, 0.0)

    # 2. Envelope attack smoothing avoids 1-frame full jump when smoothing > 0
    eff_smooth = _bind_effect(
        TubeBandPlayEffect,
        72,
        {
            "band": "mids",
            "mode": "pulse",
            "base_color": "#000000",
            "base_brightness": 0.0,
            "color": "#ffffff",
            "sensitivity": 1.0,
            "threshold": 0.0,
            "smoothing": 0.6,
        },
    )
    eff_smooth.audio_data_updated(_make_audio_stub(mid=1.0))
    now_t[0] += 0.016
    eff_smooth.render()
    assert eff_smooth.pixels is not None
    first_val = float(np.mean(eff_smooth.pixels))
    assert 10.0 < first_val < 180.0
    for _ in range(25):
        now_t[0] += 0.016
        eff_smooth.audio_data_updated(_make_audio_stub(mid=1.0))
        eff_smooth.render()
    assert float(np.mean(eff_smooth.pixels)) > 235.0

    # 3. Sparkle rate-limiting + soft sparkle_attack
    eff_sp = _bind_effect(
        TubeBandPlayEffect,
        72,
        {
            "band": "highs",
            "mode": "ring_sparkle",
            "base_color": "#000000",
            "base_brightness": 0.0,
            "color": "#ffffff",
            "sensitivity": 1.5,
            "threshold": 0.05,
            "smoothing": 0.0,
            "sparkle_rate": 3.0,
            "sparkle_attack": 0.08,
        },
    )
    eff_sp.audio_data_updated(_make_audio_stub(high=0.9))
    now_t[0] += 0.016
    eff_sp.render()
    lit_after_one_frame = int(np.sum(eff_sp._ring_target > 0.0))
    # Should trigger at most 1 slot on a single frame (+rise boost < 1), not spam multiple slots per frame
    assert lit_after_one_frame <= 1
    assert float(np.max(eff_sp._ring_flash)) <= float(np.max(eff_sp._ring_target)) + 1e-6

    # Over ~0.5s at rate=3.0, additional slots trigger without flooding all 18 rings on every frame
    for _ in range(30):
        now_t[0] += 0.016
        eff_sp.audio_data_updated(_make_audio_stub(high=0.9))
        eff_sp.render()
    assert eff_sp.pixels is not None
    assert float(np.max(eff_sp.pixels)) > 20.0
    # Ring attack softens initial pop when sparkle_attack > 0
    assert 1 <= int(np.sum(eff_sp._ring_target > 0.0)) < 18
