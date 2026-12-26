import timeit
from abc import ABC, abstractmethod

import numpy as np


class Oneshot(ABC):
    """
    Base class for all oneshot and persistent overlay types.

    Oneshot is an effect that is triggered manually (through, for example, REST API).
    """

    overlay_id: str | None = None
    z_order: int = 50
    persistent: bool = False

    def __init__(self):
        self._active: bool = True
        self._pixel_count: int = 0

    @abstractmethod
    def init(self):
        raise NotImplementedError("Please implement this method")

    @abstractmethod
    def update(self, dt: float = 0.0, audio: object = None):
        raise NotImplementedError("Please implement this method")

    @abstractmethod
    def apply(self, seg, start, stop):
        raise NotImplementedError("Please implement this method")

    def release(self, fade_ms: float | None = None) -> None:
        """Stop this oneshot/overlay (subclasses override for smooth fade-out)."""
        self._active = False

    @property
    def active(self):
        return self._active

    @active.setter
    def active(self, active):
        self._active = active

    @property
    def pixel_count(self):
        return self._pixel_count

    @pixel_count.setter
    def pixel_count(self, pixel_count):
        self._pixel_count = pixel_count


class Flash(Oneshot):
    def __init__(self, color, ramp, hold, fade, brightness):
        """
        Force all pixels in virtual to color over a time envelope defined in ms.

        Parameters:
            color of the flash
            ramp time from in ms
            hold time in ms
            fade time in ms
            brightness of the flash
        Returns:
            True if oneshot was activated, False if not
        """
        super().__init__()
        self._color = np.array(color, dtype=float) * brightness
        self._ramp = ramp / 1000.0
        self._hold = hold / 1000.0
        self._fade = fade / 1000.0
        self._start = timeit.default_timer()
        self._hold_end = self._ramp + self._hold
        self._fade_end = self._ramp + self._hold + self._fade
        self._weight = 0.0
        self._total_time = self._fade_end
        self._releasing = False
        self._release_start = 0.0
        self._release_fade = 0.0
        self._release_weight = 0.0

    def init(self):
        return

    def release(self, fade_ms: float | None = None) -> None:
        fade_s = self._fade if fade_ms is None else max(0.0, float(fade_ms) / 1000.0)
        if fade_s <= 0.0 or self._weight <= 0.0:
            self._active = False
            self._weight = 0.0
            return
        self._releasing = True
        self._release_start = timeit.default_timer()
        self._release_fade = fade_s
        self._release_weight = self._weight

    def update(self, dt: float = 0.0, audio: object = None):
        now = timeit.default_timer()
        if self._releasing:
            elapsed = now - self._release_start
            if elapsed >= self._release_fade:
                self._active = False
                self._weight = 0.0
            else:
                self._weight = self._release_weight * (
                    1.0 - elapsed / self._release_fade
                )
            return
        passed = now - self._start
        if self._ramp > 0 and passed <= self._ramp:
            self._weight = passed / self._ramp
        elif passed <= self._hold_end:
            self._weight = 1.0
        elif self._fade > 0 and passed <= self._fade_end:
            self._weight = (self._fade_end - passed) / self._fade
        else:
            self._active = False
            self._weight = 0.0

    def apply(self, seg, start, stop):
        blend = np.multiply(self._color, self._weight)
        if np.issubdtype(seg.dtype, np.floating):
            np.multiply(seg, 1 - self._weight, seg)
            np.add(seg, blend, seg)
        else:
            out = seg.astype(np.float64) * (1.0 - self._weight) + blend
            info = np.iinfo(seg.dtype)
            seg[:] = np.clip(out, info.min, info.max).astype(seg.dtype)
