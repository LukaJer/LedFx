"""Shared lightweight fakes for offline LedFx fork unit tests.

Use these in ``tests/test_*.py`` instead of duplicating ``_FakeVirtual`` /
``_FakeEffect`` / ``Events`` boilerplate across test modules.
"""

from __future__ import annotations

from types import SimpleNamespace

from ledfx.events import Events


def make_events() -> Events:
    """Create a standalone ``Events`` dispatcher for unit tests."""
    return Events(SimpleNamespace())


class FakeEffect:
    """Minimal stand-in for an active LedFx ``Effect``."""

    def __init__(
        self,
        effect_type: str = "tube_beat_flash",
        config: dict[str, object] | None = None,
    ) -> None:
        self.type = effect_type
        self.config: dict[str, object] = dict(config or {})
        self.update_calls: list[dict[str, object]] = []

    def update_config(self, config: dict[str, object]) -> None:
        self.config.update(config)
        self.update_calls.append(dict(config))


class FakeVirtual:
    """Minimal stand-in for a LedFx ``Virtual`` with base/runtime config split."""

    def __init__(
        self,
        vid: str,
        effect: FakeEffect | None = None,
        *,
        active: bool = True,
        pixel_count: int = 36,
    ) -> None:
        self.id = vid
        self.active = active
        self.pixel_count = pixel_count
        self.active_effect = effect
        self._base_effect_config: dict[str, object] = (
            dict(effect.config) if effect is not None else {}
        )
        self.runtime_configs: list[dict[str, object]] = []
        self.overlays: dict[str, object] = {}

    def apply_runtime_effect_config(self, config: dict[str, object]) -> None:
        if self.active_effect is not None:
            self.active_effect.update_config(config)
        self.runtime_configs.append(dict(config))

    def set_overlay(self, overlay_id: str, overlay: object) -> None:
        self.overlays[overlay_id] = overlay

    def remove_overlay(self, overlay_id: str) -> None:
        self.overlays.pop(overlay_id, None)


class FakeAudio:
    """Minimal stand-in for ``AudioAnalysisSource`` in offline tests."""

    def __init__(
        self,
        *,
        bpm: float = 128.0,
        beat: bool = False,
        lows: float = 0.5,
        low_mids: float = 0.4,
        high_mids: float = 0.3,
        high: float = 0.2,
    ) -> None:
        self._bpm = bpm
        self._beat = beat
        self._lows = lows
        self._low_mids = low_mids
        self._high_mids = high_mids
        self._high = high

    def detected_bpm(self) -> float:
        return self._bpm

    def volume_beat_now(self) -> bool:
        return self._beat

    def beat_power(self) -> float:
        return self._lows

    def bass_power(self) -> float:
        return self._lows

    def lows_power(self) -> float:
        return self._lows

    def low_mids_power(self) -> float:
        return self._low_mids

    def high_mids_power(self) -> float:
        return self._high_mids

    def mids_power(self) -> float:
        return 0.5 * (self._low_mids + self._high_mids)

    def high_power(self) -> float:
        return self._high
