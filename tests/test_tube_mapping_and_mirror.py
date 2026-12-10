from types import SimpleNamespace

import numpy as np

from ledfx.effects.tube_base import TubeEffectBase
from ledfx.effects.tube_beat_pulse import TubeBeatPulseEffect
from ledfx.effects.tube_split_vu import TubeSplitVUEffect
from ledfx.virtuals import Virtual


class _FakeDevice:
    def __init__(self, dev_id: str, pixel_count: int = 36) -> None:
        self.id = dev_id
        self.type = "wled"
        self.pixel_count = pixel_count
        self.updates: list[list[tuple[np.ndarray, int, int]]] = []

    def is_active(self) -> bool:
        return True

    def update_pixels(
        self, vid: str, data: list[tuple[np.ndarray, int, int]]
    ) -> None:
        self.updates.append(data)


def _make_copy_virtual(
    segments: list[list[object]],
    devices: dict[str, _FakeDevice],
    *,
    grouping: int = 1,
) -> Virtual:
    v = object.__new__(Virtual)
    v._id = "test-copy"
    v._config = SimpleNamespace(mapping="copy", grouping=grouping)  # type: ignore[assignment]
    v._calibration = False
    v._oneshots = []
    v._segments = segments  # type: ignore[assignment]
    v._ledfx = SimpleNamespace(devices=devices)  # type: ignore[assignment]
    return v


def test_split_device_copy_spans_reordered_tube_bars() -> None:
    d7 = _FakeDevice("wledbb07", 36)
    d6 = _FakeDevice("wledbb06", 36)
    v = _make_copy_virtual(
        [
            ["wledbb07", 0, 35, False],
            ["wledbb06", 27, 35, False],
            ["wledbb06", 18, 26, False],
            ["wledbb06", 9, 17, False],
            ["wledbb06", 0, 8, False],
        ],
        {"wledbb07": d7, "wledbb06": d6},
    )
    pixels = np.arange(36 * 3, dtype=np.float64).reshape(36, 3)
    v._flush_simple_segments(pixels)

    assert len(d7.updates[0]) == 1
    assert np.array_equal(d7.updates[0][0][0], pixels)
    assert len(d6.updates[0]) == 4
    assert d6.updates[0][0][1:] == (27, 35)
    assert np.array_equal(d6.updates[0][0][0], pixels[0:9])
    assert d6.updates[0][1][1:] == (18, 26)
    assert np.array_equal(d6.updates[0][1][0], pixels[9:18])
    assert d6.updates[0][2][1:] == (9, 17)
    assert np.array_equal(d6.updates[0][2][0], pixels[18:27])
    assert d6.updates[0][3][1:] == (0, 8)
    assert np.array_equal(d6.updates[0][3][0], pixels[27:36])


def test_split_device_copy_respects_per_segment_invert() -> None:
    d7 = _FakeDevice("wledbb07", 36)
    d6 = _FakeDevice("wledbb06", 36)
    v = _make_copy_virtual(
        [
            ["wledbb07", 0, 35, False],
            ["wledbb06", 27, 35, True],
            ["wledbb06", 18, 26, True],
            ["wledbb06", 9, 17, True],
            ["wledbb06", 0, 8, True],
        ],
        {"wledbb07": d7, "wledbb06": d6},
    )
    pixels = np.arange(36 * 3, dtype=np.float64).reshape(36, 3)
    v._flush_simple_segments(pixels)

    assert np.array_equal(d6.updates[0][0][0], pixels[0:9][::-1])
    assert np.array_equal(d6.updates[0][3][0], pixels[27:36][::-1])


def test_per_segment_copy_unchanged_for_uniform_bar_segments() -> None:
    d0 = _FakeDevice("wledbb00", 36)
    v = _make_copy_virtual(
        [
            ["wledbb00", 0, 8, False],
            ["wledbb00", 9, 17, False],
            ["wledbb00", 18, 26, False],
            ["wledbb00", 27, 35, False],
        ],
        {"wledbb00": d0},
    )
    p9 = np.arange(9 * 3, dtype=np.float64).reshape(9, 3)
    v._flush_simple_segments(p9)

    assert len(d0.updates[0]) == 4
    for seg, _s, _e in d0.updates[0]:
        assert np.array_equal(seg, p9)


def test_mirror_tube_sides_3d_and_4d_and_immutability() -> None:
    g3 = np.arange(2 * 4 * 9, dtype=np.float64).reshape(2, 4, 9)
    orig = g3.copy()
    m3 = TubeEffectBase.mirror_tube_sides(g3, enabled=True, n_tubes=2, sides=4)
    assert np.array_equal(g3, orig)
    assert np.array_equal(m3[0], g3[0])
    assert np.array_equal(m3[1], g3[1, ::-1, :])

    g4 = np.arange(6 * 4 * 9 * 3, dtype=np.float64).reshape(6, 4, 9, 3)
    m4 = TubeEffectBase.mirror_tube_sides(g4, enabled=True, n_tubes=6, sides=4)
    assert np.array_equal(m4[:3], g4[:3])
    assert np.array_equal(m4[3:], g4[3:, ::-1, :, :])

    off = TubeEffectBase.mirror_tube_sides(
        g3, enabled=False, n_tubes=2, sides=4
    )
    assert off is g3


def test_tube_split_vu_mirrors_sides_and_gradient_on_duo() -> None:
    eff = object.__new__(TubeSplitVUEffect)
    eff._n_tubes, eff._sides, eff._segs = 2, 4, 9
    eff._grid = np.zeros((2, 4, 9), dtype=np.float64)
    eff._low, eff._mid, eff._high, eff._flash = 0.85, 0.2, 0.15, 0.0
    eff._config = TubeSplitVUEffect.Config(mirror=True)
    eff.pixels = np.zeros((72, 3), dtype=np.float64)
    eff.roll_gradient = lambda: None  # type: ignore[method-assign]
    eff._assert_gradient = lambda: None  # type: ignore[method-assign]
    eff.get_gradient_color_vectorized1d = (  # type: ignore[method-assign]
        lambda pos: pos[:, None] * np.array([255.0, 128.0, 64.0])
    )
    eff.render()

    p = eff.pixels.reshape(2, 4, 9, 3)
    assert np.allclose(p[0], p[1, ::-1, :, :])
    assert not np.allclose(p[0], p[1])


def test_tube_beat_pulse_symmetry_modes() -> None:
    for mode, expected in [
        ("auto", [0.0, 1.0, 2.0, 0.0, 1.0, 2.0]),
        ("point", [0.0, 1.0, 2.0, 0.0, 1.0, 2.0]),
        ("mirror", [0.0, 1.0, 2.0, 2.0, 1.0, 0.0]),
        ("chase", [0.0, 1.0, 2.0, 3.0, 4.0, 5.0]),
        ("unison", [0.0, 0.0, 0.0, 0.0, 0.0, 0.0]),
    ]:
        eff = object.__new__(TubeBeatPulseEffect)
        eff._n_tubes, eff._sides, eff._segs = 6, 4, 9
        eff._config = TubeBeatPulseEffect.Config(symmetry_mode=mode)  # type: ignore[arg-type]
        assert eff._tube_phase_offsets().tolist() == expected
