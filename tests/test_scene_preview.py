import base64
from types import SimpleNamespace
from unittest.mock import MagicMock

import numpy as np

from ledfx.api.scene_preview import _render_scene_preview_sync
from ledfx.configuration.models import Scene, SceneVirtual
from ledfx.effects import Effects


def _make_mock_ledfx(scenes: dict[str, Scene], pixel_count: int = 72) -> SimpleNamespace:
    ledfx = SimpleNamespace()
    ledfx.events = MagicMock()
    ledfx.audio = None
    ledfx.config = SimpleNamespace(
        scenes=scenes,
        virtuals=[],
        user_colors={},
        user_gradients={},
        user_presets={},
    )
    virt = SimpleNamespace(
        id="pair-main",
        pixel_count=pixel_count,
        is_device=None,
        config={
            "rows": 1,
            "grouping": 1,
            "mapping": "span",
            "rotate": 0,
            "center_offset": 0,
            "frequency_min": 20,
            "frequency_max": 15000,
            "max_brightness": 1.0,
        },
    )
    ledfx.virtuals = {"pair-main": virt}
    ledfx.effects = Effects(ledfx)
    return ledfx


def test_render_scene_preview_tube_effects_and_overrides() -> None:
    scene = Scene(
        name="Preview Test",
        virtuals={
            "pair-main": SceneVirtual(
                type="tube_beat_flash",
                config={
                    "base_color": "#000000",
                    "flash_color": "#ff0000",
                    "flash_brightness": 1.0,
                    "brightness": 1.0,
                },
            )
        },
    )
    ledfx = _make_mock_ledfx({"preview-test": scene}, pixel_count=72)

    res = _render_scene_preview_sync(
        ledfx=ledfx,
        scene_id="preview-test",
        frames=16,
        fps=15.0,
        bpm=128.0,
        config_overrides={},
    )
    assert res["status"] == "success"
    assert res["frames"] == 16
    virtuals_out = res["virtuals"]
    assert isinstance(virtuals_out, dict)
    assert "pair-main" in virtuals_out
    v_data = virtuals_out["pair-main"]
    assert v_data["pixel_count"] == 72

    raw = base64.b64decode(v_data["frames_b64"])
    arr = np.frombuffer(raw, dtype=np.uint8).reshape(16, 72, 3)
    # Red channel should light up on synthetic kicks while blue stays near zero
    assert int(arr[:, :, 0].max()) > 60
    assert int(arr[:, :, 2].max()) < 20
    # Live audio was never created or subscribed
    assert ledfx.audio is None

    # Keep Palette override: swap flash_color to pure blue
    res_blue = _render_scene_preview_sync(
        ledfx=ledfx,
        scene_id="preview-test",
        frames=16,
        fps=15.0,
        bpm=128.0,
        config_overrides={"pair-main": {"flash_color": "#0000ff"}},
    )
    raw_blue = base64.b64decode(res_blue["virtuals"]["pair-main"]["frames_b64"])
    arr_blue = np.frombuffer(raw_blue, dtype=np.uint8).reshape(16, 72, 3)
    assert int(arr_blue[:, :, 2].max()) > 60
    assert int(arr_blue[:, :, 0].max()) < 20


def test_render_scene_preview_skips_stopped_and_handles_missing() -> None:
    scene = Scene(
        name="Mixed",
        virtuals={
            "pair-main": SceneVirtual(action="stop"),
            "other": SceneVirtual(type="singleColor", config={"color": "#00ff00"}),
        },
    )
    ledfx = _make_mock_ledfx({"mixed": scene}, pixel_count=36)

    res = _render_scene_preview_sync(
        ledfx=ledfx,
        scene_id="mixed",
        frames=8,
        fps=12.0,
        bpm=120.0,
        config_overrides={},
    )
    assert res["status"] == "success"
    assert "pair-main" not in res["virtuals"]
    assert "other" in res["virtuals"]
    raw = base64.b64decode(res["virtuals"]["other"]["frames_b64"])
    arr = np.frombuffer(raw, dtype=np.uint8).reshape(8, 36, 3)
    assert int(arr[:, :, 1].mean()) > 200

    missing = _render_scene_preview_sync(
        ledfx=ledfx,
        scene_id="does-not-exist",
        frames=8,
        fps=12.0,
        bpm=120.0,
        config_overrides={},
    )
    assert missing["status"] == "failed"
