"""pydantic models for LedFx configuration."""

import logging
from dataclasses import dataclass
from typing import Annotated, Literal, NamedTuple, TypeVar

from pydantic import (
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    JsonValue,
    ValidationInfo,
    field_validator,
    model_validator,
)
from pydantic.fields import ComputedFieldInfo, FieldInfo
from pydantic.json_schema import JsonDict
from pydantic_core import PydanticCustomError
from typing_extensions import override

from ledfx.color import validate_color
from ledfx.configuration.fields import (
    RUNTIME_CONTEXT,
    X_LEGACY,
    X_LEGACY_SOURCE,
    X_OMIT_DEFAULT,
    X_READONLY,
    X_REQUIRED,
    X_RESTART,
    AudioDeviceIndex,
    CoercedFloat,
    CoercedInt,
    DeviceId,
    IPv4,
    JsonExtra,
    OneOf,
    PlaylistId,
    PlaylistIdStr,
    SceneId,
    SceneIdStr,
    VirtualId,
    coerce,
)
from ledfx.configuration.lenient import MALFORMED_ENTRY
from ledfx.errors import Invalid
from ledfx.utils import generate_title

_LOGGER = logging.getLogger(__name__)

# JSON Schema readOnly: the UI shows the value but must not edit it. What the API
# accepts is ledfx.api.utils.PERMITTED_KEYS, per /api/config section.
_RO: JsonDict = {X_READONLY: True}


def _field_title(name: str, _info: FieldInfo | ComputedFieldInfo) -> str:
    return generate_title(name)


def _is_none(value: object) -> bool:
    return value is None


def omits_default(info: FieldInfo) -> bool:
    """True for fields that were voluptuous Optional keys without a default."""
    extra = info.json_schema_extra
    return isinstance(extra, dict) and bool(extra.get(X_OMIT_DEFAULT))


class LedFxModel(BaseModel):
    """Base for every config model. Subclasses may override ``extra``."""

    model_config = ConfigDict(
        extra="forbid",
        validate_assignment=True,
        validate_default=True,
        field_title_generator=_field_title,
    )

    @classmethod
    @override
    def __pydantic_init_subclass__(cls, **kwargs: object) -> None:
        # Fields marked X_OMIT_DEFAULT are left out of every dump while None,
        # unless the field sets its own exclude_if.
        # exclude_if, unlike a wrap model_serializer, keeps the
        # serialization-mode JSON Schema real instead of {}.
        super().__pydantic_init_subclass__(**kwargs)
        marked = [
            info
            for info in cls.__pydantic_fields__.values()
            if omits_default(info) and info.exclude_if is None
        ]
        for info in marked:
            info.exclude_if = _is_none
        # An incomplete class (deferred, or a forward reference still to
        # resolve) picks the new exclude_if up on its first real build.
        if marked and cls.__pydantic_complete__:
            cls.model_rebuild(force=True)


# No return annotation on purpose: pydantic's model_dump() type is kept, so the
# legacy dict sites (audio_devices.py, config.py, playlists.py) read values as
# untyped, as they did voluptuous output. Typing it needs those sites to read
# typed models instead.
def validate_dict(model: type[BaseModel], data: object, *, runtime: bool = False):
    """Validate data (any mapping; anything else is a ValidationError) and
    return a plain dict shaped like voluptuous output."""
    context = RUNTIME_CONTEXT if runtime else None
    return model.model_validate(data, context=context).model_dump()


M = TypeVar("M", bound=BaseModel)


def replace_model(model: M, **changes: object) -> M:
    """A validated copy of model with changes applied: how a frozen model
    changes. Callers swap the copy in whole, so readers never see half of it."""
    return model.model_validate({**model.model_dump(), **changes})


def _transition_modes() -> list[str]:
    from ledfx.transitions import Transitions

    return list(Transitions)


class AudioInputConfig(LedFxModel):
    model_config = ConfigDict(extra="allow")

    sample_rate: int = Field(60, json_schema_extra=_RO)
    mic_rate: int = Field(44100, json_schema_extra=_RO)
    fft_size: int = Field(4096, ge=512, le=16384)

    @model_validator(mode="after")
    def _validate_fft_size(self) -> "AudioInputConfig":
        n = int(self.fft_size)
        if n < 512 or n > 16384 or (n & (n - 1)) != 0:
            raise ValueError(
                "fft_size must be a power of two between 512 and 16384"
            )
        hop_size = max(1, 30000 // max(1, int(self.sample_rate)))
        if n < hop_size:
            raise ValueError(
                f"fft_size ({n}) must be >= hop size ({hop_size})"
            )
        return self
    min_volume: CoercedFloat = Field(0.2, ge=0.0, le=1.0)
    audio_device: AudioDeviceIndex = None
    audio_device_name: str = Field("", json_schema_extra=_RO)
    # Stable input id (ledfx/audio_inputs.py) so replugged USB/ALSA cards and
    # duplicate names stay matched across restarts and hotplug events.
    audio_device_id: str | None = Field(
        None,
        description="Stable audio input id (ledfx/audio_inputs.py), or null for the default one",
        json_schema_extra=_RO,
    )
    delay_ms: CoercedInt = Field(
        0,
        ge=0,
        le=5000,
        description="Add a delay to LedFx's output to sync with your audio. Useful for Bluetooth devices which typically have a short audio lag.",
    )
    eq_enabled: bool = Field(
        False, description="Enable zero-latency 5-band incoming audio equalizer"
    )
    eq_low: CoercedFloat = Field(
        0.0, ge=-24.0, le=24.0, description="Low band gain in dB (60 Hz)"
    )
    eq_low_mid: CoercedFloat = Field(
        0.0, ge=-24.0, le=24.0, description="Low-mid band gain in dB (250 Hz)"
    )
    eq_mid: CoercedFloat = Field(
        0.0, ge=-24.0, le=24.0, description="Mid band gain in dB (1 kHz)"
    )
    eq_high_mid: CoercedFloat = Field(
        0.0, ge=-24.0, le=24.0, description="High-mid band gain in dB (4 kHz)"
    )
    eq_high: CoercedFloat = Field(
        0.0, ge=-24.0, le=24.0, description="High band gain in dB (12 kHz)"
    )
    input_gain: CoercedFloat = Field(
        1.0, ge=0.1, le=5.0, description="Manual input gain multiplier"
    )
    autogain: bool = Field(
        False, description="Automatically normalize incoming audio level"
    )
    autogain_target: CoercedFloat = Field(
        0.5,
        ge=0.1,
        le=1.0,
        description="Target normalized level when autogain is enabled",
    )
    autogain_speed: CoercedFloat = Field(
        0.5,
        ge=0.05,
        le=1.0,
        description="Autogain response speed (0.05 = slow/smooth, 1.0 = fast)",
    )
    input_profile: Literal["booth", "room_mic", "laptop_mic"] = Field(
        "booth",
        description=(
            "Audio input conditioning profile: booth (line-in/mixer), "
            "room_mic (external mic with PCEN), or laptop_mic (built-in laptop "
            "microphone with 45 Hz rumble HPF, EQ-aware kick lift, and "
            "reverb-tolerant breakdown gate)"
        ),
    )


# Pitch methods LedFx no longer offers. Measured on 2026-12-17 (aubio-ledfx at
# LedFx's 30 kHz, 4096/500), schmitt and specacf found the right pitch on 53%
# and 48% of voiced frames of solo instruments (yinfft 89%), and on 13% and 3%
# of a trumpet over drums and bass. Saved configs that use them load as yinfft.
_RETIRED_PITCH_METHODS = frozenset({"schmitt", "specacf"})


def _retire_pitch_method(value: object) -> object:
    if isinstance(value, str) and value in _RETIRED_PITCH_METHODS:
        _LOGGER.warning(
            "Pitch method %r is no longer offered: using yinfft instead.", value
        )
        return "yinfft"
    return value


class AudioAnalysisConfig(LedFxModel):
    model_config = ConfigDict(extra="allow")

    # aubio's mcomb and fcomb are not offered either. They do not crash (they
    # ran clean under ASan, 2026-12-17), but they are untested for LedFx.
    pitch_method: Annotated[
        Literal["yinfft", "yin", "yinfast", "pyinfft"],
        BeforeValidator(_retire_pitch_method),
    ] = Field("yinfft", description="Method to detect pitch")
    # The settings page offers the methods the installed aubio-ledfx has (the
    # "tempo_methods" source in ledfx/effects/audio.py). The type stays str: a
    # saved config may name any other aubio method, or one this aubio-ledfx does
    # not have. aubio raises RuntimeError for a method it does not know;
    # AudioAnalysisSource logs it and falls back to aubio's default method.
    tempo_method: Annotated[
        str,
        Field(examples=["default", "beatnn"]),
        JsonExtra({X_LEGACY_SOURCE: "tempo_methods"}),
    ] = Field(
        "default",
        description=(
            "How beats are found. default: aubio's beat tracker. beatnn: the "
            "same tracker led by a small neural network, better on most music "
            "but worse on some songs. It needs an aubio-ledfx that has it; "
            "LedFx uses default otherwise."
        ),
    )
    onset_method: Literal[
        "energy",
        "hfc",
        "complex",
        "phase",
        "wphase",
        "specdiff",
        "kl",
        "mkl",
        "specflux",
        "superflux",
    ] = Field(
        "hfc",
        description=(
            "Method used to detect onsets. superflux reports onsets sooner "
            "than hfc but misses more of them in full mixes; for faster onsets "
            "on most music, use hfc (with onset_low_latency on or auto)."
        ),
    )
    # A choice, not a bool: "auto" follows the method (off for energy and
    # wphase, on for the rest), which a switch in the settings UI could not show.
    onset_low_latency: Literal["auto", "on", "off"] = Field(
        "auto",
        description=(
            "Report each onset on the frame of its peak instead of waiting to "
            "confirm it: 40-60 ms sooner. auto: on for every method but energy "
            "and wphase, which gain nothing from it."
        ),
    )
    pitch_tolerance: CoercedFloat = Field(
        0.8, ge=0.0, le=2, description="Pitch detection tolerance"
    )
    # aubio's tempo tracker prefers tempos near a centre (120 bpm by default)
    # and can read music far from it at double or half speed. TEMPO_RANGE_BPM
    # in ledfx/effects/audio.py maps each choice to the centre it sets.
    tempo_range: Literal["auto", "slow", "house", "fast", "custom"] = Field(
        "auto",
        description=(
            "Tempo range of the music, so the beat is found at the right speed "
            "rather than at double or half speed. auto: aubio's default "
            "preference, centred on 120 bpm. slow: 90 bpm (hip-hop, R&B, "
            "downtempo). house: 128 bpm (house, techno). fast: 170 bpm (drum "
            "and bass; pick it if drum and bass flashes at half speed on "
            "auto). custom: centred on tempo_bpm."
        ),
    )
    tempo_bpm: CoercedInt = Field(
        120,
        ge=50,
        le=220,
        description="Centre of the tempo range, in bpm, when tempo_range is custom.",
    )
    # A choice, not a bool: more sources may follow, and the settings card
    # can label each one.
    beat_oscillator_source: Literal["beats", "phase"] = Field(
        "beats",
        description=(
            "What moves the beat and bar oscillators that beat effects follow. "
            "beats: counts each beat the tempo tracker reports and runs on at "
            "the last tempo between them. phase: aubio's beat phase, updated "
            "every audio frame, which follows the music more closely between "
            "beats, but no longer starts each beat exactly when the tracker "
            "reports it, and after a drum fill can sit half a beat off for a "
            "few beats."
        ),
    )
    beat_advance_ms: CoercedInt = Field(
        0,
        ge=0,
        le=200,
        description=(
            "Show beats this many milliseconds early, to make up for the time "
            "LedFx and your LEDs take to light them. 0: off, beats show when "
            "they are found. LedFx and a 16x16 WLED matrix were measured at "
            "about 26 ms on a test rig without a camera. The time your audio "
            "takes to reach LedFx was not measured, so tune it by eye: raise "
            "it while beat effects light late."
        ),
    )
    beat_min_freq: CoercedInt = Field(
        20, ge=20, le=5000, description="Minimum frequency (Hz) for volume-based beat detection"
    )
    beat_max_freq: CoercedInt = Field(
        100, ge=30, le=10000, description="Maximum frequency (Hz) for volume-based beat detection"
    )
    beat_threshold: CoercedFloat = Field(
        0.5,
        ge=0.05,
        le=1.0,
        description="Minimum beat amplitude/contrast threshold to trigger a beat (higher = stricter)",
    )
    beat_bass_gate: bool = Field(
        True,
        description="Gate beat triggers and bass/lows power when no real bass is present (quiet parts & breakdowns)",
    )
    beat_gate_threshold: CoercedFloat = Field(
        0.35,
        ge=0.05,
        le=0.95,
        description="Minimum Bass Share (0.05–0.95) to keep the Groove / Breakdown Gate open",
    )
    beat_gate_delay: CoercedFloat = Field(
        5.0,
        ge=0.0,
        le=30.0,
        description="Seconds without a detected beat before the bass gate kicks in",
    )
    beat_gate_dampen: CoercedFloat = Field(
        0.2,
        ge=0.0,
        le=1.0,
        description="Remaining bass/beat power multiplier when the bass gate is active (0 = mute, 1 = no damping)",
    )
    beat_gate_target: Literal["off", "bass_only", "beat_only", "beat_and_bass"] = Field(
        "beat_and_bass",
        description="Which power channels the bass gate dampens (off disables the gate)",
    )
    beat_gate_mode: Literal["hybrid", "energy", "beat_timer"] = Field(
        "hybrid",
        description="How the bass gate decides when bass is absent (hybrid: groove punch + bass share, energy: bass share only, beat_timer: seconds since last beat)",
    )
    beat_gate_inhibit_sputter: bool = Field(
        True,
        description="Inhibit fluorescent dying-ballast sputter & double-strikes when the Breakdown Gate is active",
    )
    beat_gate_inhibit_sparks: bool = Field(
        False,
        description="Inhibit static sparks & sparkle overlays (e.g. monolith/piston) when the Breakdown Gate is active",
    )
    active_bpm: CoercedFloat = Field(
        0.0,
        ge=0.0,
        le=300.0,
        description="Active BPM synced from controller (0 = fall back to auto-detected BPM)",
    )
    beat_lockout_pct: CoercedFloat = Field(
        65.0,
        ge=0.0,
        le=85.0,
        description="Minimum refractory cooldown after a beat trigger as a percentage of one beat (0 = off)",
    )
    band_power_mode: Literal["mean", "rms", "punch"] = Field(
        "mean",
        description="How energy across melbank bars in each zone is combined (mean: smooth average, rms: punchy narrow hits, punch: 50/50 RMS + peak)",
    )

    @model_validator(mode="after")
    def _validate_beat_freq_range(self) -> "AudioAnalysisConfig":
        if self.beat_min_freq >= self.beat_max_freq:
            raise ValueError(
                f"beat_min_freq ({self.beat_min_freq}) must be less than beat_max_freq ({self.beat_max_freq})"
            )
        return self


# Frozen: LedFxConfig and the live audio/melbank objects share these instances,
# so a change must replace the model (replace_model), never write into it.
class AudioConfig(AudioInputConfig, AudioAnalysisConfig):
    """Persisted audio section: input and analysis settings together."""

    model_config = ConfigDict(extra="allow", frozen=True)


class SilenceSceneConfig(LedFxModel):
    """Settings for temporarily activating a scene while audio is silent."""

    enabled: bool = Field(False, description="Enable automatic silence scene handling")
    scene_id: str | None = Field(
        None, description="Scene to activate after the configured silence timeout"
    )
    timeout_seconds: CoercedFloat = Field(
        5.0,
        ge=0.0,
        allow_inf_nan=False,
        description="Continuous silence duration before activating the scene",
    )


# "gain": one shared gain for all bands; "pcen": aubio.pcen per band (melbank.py).
MelbankNormalization = Literal["gain", "pcen"]


class MelbankConfig(LedFxModel):
    model_config = ConfigDict(extra="allow", frozen=True)

    name: str | None = Field(None, json_schema_extra={X_OMIT_DEFAULT: True})
    # Below the highest maximum, so that a bad max_frequency can always go back
    # to its default.
    min_frequency: CoercedInt = Field(20, ge=20, le=14999)
    max_frequency: CoercedInt = Field(15000, ge=20, le=15000)

    @field_validator("max_frequency")
    @classmethod
    def _above_min_frequency(cls, value: int, info: ValidationInfo) -> int:
        # No filterbank can be built without a range.
        lowest = info.data.get("min_frequency")
        if lowest is not None and value <= lowest:
            raise ValueError(f"max_frequency must be above min_frequency ({lowest})")
        return value


class MelbanksConfig(LedFxModel):
    model_config = ConfigDict(extra="allow", frozen=True)

    samples: CoercedInt = Field(24, ge=1, le=100)
    # 1 is infinite power (melbank.py), below 0 the response inverts.
    peak_isolation: CoercedFloat = Field(0.4, ge=0.0, le=0.99)
    coeffs_type: Literal[
        "matt_mel", "log_bass", "triangle", "bark", "mel", "htk", "scott", "scott_mel"
    ] = "matt_mel"
    # A tuple, so the frozen, shared model can't be changed in place either.
    # 4-band split: Bass, Low-Mid, High-Mid, High upper frequency bounds (Hz).
    max_frequencies: tuple[Annotated[int, Field(ge=21, le=15000), coerce(int)], ...] = (
        Field((250, 1000, 3500, 15000), min_length=3)
    )
    min_frequency: CoercedInt = Field(20, ge=0, le=15000)
    normalization: MelbankNormalization = Field(
        "gain",
        description=(
            "How each melbank's bands are scaled for effects. gain: one slowly "
            "adapting gain shared by all bands (the default). pcen "
            "(experimental): per-channel energy normalisation, where each band "
            "adapts to its own level, so quiet passages and high bands stay "
            "visible."
        ),
    )
    pcen_time_constant: CoercedFloat = Field(
        0.4,
        ge=0.05,
        le=10.0,
        allow_inf_nan=False,
        description=(
            "pcen only: seconds over which each band's level is averaged. "
            "Shorter recovers faster after the music gets quieter; longer "
            "keeps sustained notes brighter."
        ),
    )


class _WledSetting(LedFxModel):
    """Either key may be omitted, but not sent as null (voluptuous rejected it)."""

    @model_validator(mode="before")
    @classmethod
    def _reject_null(cls, data: object) -> object:
        if isinstance(data, dict) and None in data.values():
            raise ValueError("setting and user_enabled may be omitted, not null")
        return data


class WledStrSetting(_WledSetting):
    setting: str | None = Field(None, json_schema_extra={X_OMIT_DEFAULT: True})
    user_enabled: bool | None = Field(None, json_schema_extra={X_OMIT_DEFAULT: True})


class WledBoolSetting(_WledSetting):
    setting: bool | None = Field(None, json_schema_extra={X_OMIT_DEFAULT: True})
    user_enabled: bool | None = Field(None, json_schema_extra={X_OMIT_DEFAULT: True})


class WledIntSetting(_WledSetting):
    setting: int | None = Field(None, json_schema_extra={X_OMIT_DEFAULT: True})
    user_enabled: bool | None = Field(None, json_schema_extra={X_OMIT_DEFAULT: True})


class WledPreferences(LedFxModel):
    wled_preferred_mode: WledStrSetting = WledStrSetting(
        setting="UDP", user_enabled=False
    )
    realtime_gamma_enabled: WledBoolSetting = WledBoolSetting(
        setting=False, user_enabled=False
    )
    force_max_brightness: WledBoolSetting = WledBoolSetting(
        setting=False, user_enabled=False
    )
    realtime_dmx_mode: WledStrSetting = WledStrSetting(
        setting="MultiRGB", user_enabled=False
    )
    start_universe_setting: WledIntSetting = WledIntSetting(
        setting=1, user_enabled=False
    )
    dmx_address_start: WledIntSetting = WledIntSetting(setting=1, user_enabled=False)
    inactivity_timeout: WledIntSetting = WledIntSetting(setting=1, user_enabled=False)


# Frozen: Virtual.config and the virtual's config entry share one instance, so
# a change replaces the model (Virtual.update_config), never writes into it.
class VirtualConfig(LedFxModel):
    model_config = ConfigDict(frozen=True)

    name: str = Field(description="Friendly name for the device")
    mapping: Literal["span", "copy"] = Field(
        "span",
        description="Span: Effect spans all segments. Copy: Effect copied on each segment",
        json_schema_extra={X_REQUIRED: True},
    )
    complex_segments: bool = Field(
        False, description="Use complex segment mapping mode for performance"
    )
    grouping: int = Field(
        1,
        ge=0,
        description="Number of physical pixels to combine into larger virtual pixel groups",
        json_schema_extra={X_REQUIRED: True},
    )
    icon_name: str = Field("mdi:led-strip-variant", description="Icon for the device*")
    max_brightness: CoercedFloat = Field(
        1.0, ge=0, le=1, description="Max brightness for the device"
    )
    center_offset: int = Field(
        0, description="Number of pixels from the perceived center of the device"
    )
    preview_only: bool = Field(
        False, description="Preview the pixels without updating the devices"
    )
    transition_time: CoercedFloat = Field(
        0.4, ge=0, le=5, description="Length of transition between effects"
    )
    transition_mode: Annotated[str, OneOf(_transition_modes)] = Field(
        "Add", description="Type of transition between effects"
    )
    frequency_min: CoercedInt = Field(
        20,
        ge=20,
        le=15000,
        description="Lowest frequency for this virtual's audio reactive effects",
    )
    frequency_max: CoercedInt = Field(
        15000,
        ge=20,
        le=15000,
        description="Highest frequency for this virtual's audio reactive effects",
    )
    rows: int = Field(
        1, ge=1, description="Amount of rows. > 1 if this virtual is a matrix"
    )
    rotate: CoercedInt = Field(0, ge=0, le=3, description="90 Degree rotations")


# Optional-without-default: absent from config.json when None (never "null").
_UNSET: JsonDict = {X_OMIT_DEFAULT: True}


def _legacy_type(legacy_type: str, default: JsonValue) -> JsonDict:
    """Collections were untyped list/dict in the pre-overhaul core schema."""
    return {X_LEGACY: {"type": legacy_type, "default": default}}


def _empty_to_none(value: object) -> object:
    return None if value == {} else value


class EffectEntry(LedFxModel):
    type: str
    config: dict[str, object] = {}


class DeviceEntry(LedFxModel):
    id: str
    type: str
    config: dict[str, object]


def segment_format_problem(segment: object) -> str | None:
    """What to say when segment is not [device_id, start, end, invert], as
    config.json and v1 hold one; None when it is."""
    if (
        isinstance(segment, (list, tuple))
        and len(segment) == 4
        and isinstance(segment[0], str)
        and isinstance(segment[1], int)
        and isinstance(segment[2], int)
    ):
        return None
    return (
        f"Invalid segment format: {segment}, should be [device_id, start, end, invert]"
    )


def _well_formed_segment(segment: object) -> object:
    problem = segment_format_problem(segment)
    if problem is not None:
        raise PydanticCustomError(MALFORMED_ENTRY, "{problem}", {"problem": problem})
    return segment


class VirtualEntry(LedFxModel):
    id: str
    config: VirtualConfig
    segments: list[Annotated[list[object], BeforeValidator(_well_formed_segment)]] = []
    is_device: DeviceId | Literal[False] = False
    auto_generated: bool = False
    # None (never toggled) is not written, so a save never pauses virtuals.
    active: bool | None = Field(None, json_schema_extra=_UNSET)
    effect: Annotated[EffectEntry | None, BeforeValidator(_empty_to_none)] = Field(
        None, json_schema_extra=_UNSET
    )
    effects: dict[str, EffectEntry] = {}
    last_effect: str | None = Field(None, json_schema_extra=_UNSET)


# ---- manager arguments (plain data; ledfx.virtuals.Virtuals takes them) ----


class Segment(NamedTuple):
    """One run of a device's pixels in a virtual (end inclusive)."""

    device_id: str
    start: int
    end: int
    invert: bool


class SetEffectAllResult(NamedTuple):
    """How Virtuals.set_effect_all went, per virtual."""

    applied: int
    blocked: int
    failed: int


class ApplyConfigResult(NamedTuple):
    """How Virtuals.apply_global_config went, per running effect: updated,
    skipped (it has none of the settings) or failed (it refused them)."""

    updated: int
    skipped: int
    failed: int


@dataclass(frozen=True)
class GlobalEffectUpdate:
    """Settings Virtuals.apply_global_config writes into running effects
    (None: leave as is). The fractions are 0..1 and background_color a colour
    string (Invalid at body.<field> otherwise); a gradient is resolved when
    it is applied."""

    gradient: str | None = None
    background_color: str | None = None
    background_brightness: float | None = None
    brightness: float | None = None
    flip: bool | None = None
    mirror: bool | None = None

    def __post_init__(self) -> None:
        for field in ("background_brightness", "brightness"):
            value = getattr(self, field)
            if value is not None and not 0.0 <= value <= 1.0:
                raise Invalid(f"{field} must be between 0 and 1", loc=("body", field))
        if self.background_color is not None:
            try:
                validate_color(self.background_color)
            except ValueError as err:
                raise Invalid(str(err), loc=("body", "background_color")) from err


@dataclass(frozen=True)
class OneshotParams:
    """A flash: a colour, an envelope in milliseconds and a brightness
    (0..1; Invalid otherwise)."""

    color: str = "white"
    ramp_ms: float = 0
    hold_ms: float = 0
    fade_ms: float = 0
    brightness: float = 1.0

    def __post_init__(self) -> None:
        if not 0.0 <= self.brightness <= 1.0:
            raise Invalid(
                "brightness must be between 0 and 1", loc=("body", "brightness")
            )


class LayoutVirtualMapping(LedFxModel):
    """Segment, row, and grouping mapping for a single virtual in a layout profile."""

    rows: CoercedInt = Field(1, ge=1)
    grouping: CoercedInt = Field(1, ge=1)
    segments: list[list[object]] = Field(default_factory=list)


class LayoutProfile(LedFxModel):
    """Named physical arrangement profile remapping logical virtuals."""

    name: str
    scene_tag: str = ""
    enabled: bool = True
    is_template: bool = False
    devices: list[str] = Field(default_factory=list)
    grid_cols: int = Field(5, ge=1, le=12)
    grid_rows: int = Field(2, ge=1, le=12)
    grid_cells: dict[str, dict[str, str]] = Field(default_factory=dict)
    virtuals: dict[str, LayoutVirtualMapping] = Field(default_factory=dict)
    virtual_sets: dict[str, list[str]] = Field(default_factory=dict)
    parent_layout_id: str = ""
    role_map: dict[str, str] = Field(default_factory=dict)
    semantic_roles: dict[str, str] = Field(default_factory=dict)
    orientation: Literal["", "vertical", "horizontal"] = ""


class EnergyRange(LedFxModel):
    """Min/mid/max curve points (0.0-1.0) mapped by the Master Energy slider (0%, 50%, 100%)."""

    speed_min: float = Field(0.18, ge=0.0, le=1.0)
    speed_mid: float | None = Field(None, ge=0.0, le=1.0)
    speed_max: float = Field(0.92, ge=0.0, le=1.0)
    sens_min: float = Field(0.28, ge=0.0, le=1.0)
    sens_mid: float | None = Field(None, ge=0.0, le=1.0)
    sens_max: float = Field(0.88, ge=0.0, le=1.0)
    decay_min: float = Field(0.0, ge=0.0, le=1.0)
    decay_mid: float | None = Field(None, ge=0.0, le=1.0)
    decay_max: float = Field(1.0, ge=0.0, le=1.0)
    elements_min: float = Field(0.0, ge=0.0, le=1.0)
    elements_mid: float | None = Field(None, ge=0.0, le=1.0)
    elements_max: float = Field(1.0, ge=0.0, le=1.0)
    bri_min: float = Field(0.38, ge=0.0, le=1.0)
    bri_mid: float | None = Field(None, ge=0.0, le=1.0)
    bri_max: float = Field(1.0, ge=0.0, le=1.0)

    @model_validator(mode="after")
    def _validate_bounds(self) -> "EnergyRange":
        for prefix in ("speed", "sens", "decay", "elements", "bri"):
            lo = getattr(self, f"{prefix}_min")
            mid = getattr(self, f"{prefix}_mid")
            hi = getattr(self, f"{prefix}_max")
            if lo > hi:
                raise ValueError(f"{prefix}_min ({lo}) must be <= {prefix}_max ({hi})")
            if mid is not None and not (lo <= mid <= hi):
                raise ValueError(
                    f"{prefix}_mid ({mid}) must be between {prefix}_min ({lo}) and {prefix}_max ({hi})"
                )
        return self


GENRE_AUDIO_TUNING_KEYS: tuple[str, ...] = (
    "tempo_range",
    "tempo_bpm",
    "onset_method",
    "beat_min_freq",
    "beat_max_freq",
)


class GenrePack(LedFxModel):
    """Unified genre/mood pack defining energy curve range, mood palettes, effect feel, and optional audio tuning."""

    name: str
    color: str = "#7c3aed"
    builtin: bool = False
    energy_range: EnergyRange = Field(default_factory=EnergyRange)
    palettes: list[str] = Field(default_factory=list)
    effect_feel: dict[str, dict[str, object]] = Field(default_factory=dict)
    audio_tuning: dict[str, object] = Field(default_factory=dict)

    @field_validator("audio_tuning")
    @classmethod
    def _validate_audio_tuning(
        cls, value: dict[str, object]
    ) -> dict[str, object]:
        if not value:
            return {}
        unknown = [k for k in value if k not in GENRE_AUDIO_TUNING_KEYS]
        if unknown:
            raise ValueError(
                f"Unsupported audio_tuning keys: {', '.join(sorted(unknown))}"
            )
        # Validate values against AudioAnalysisConfig field constraints
        validated = AudioAnalysisConfig.model_validate(value)
        return {k: getattr(validated, k) for k in value}


class ParametricSlot(LedFxModel):
    """Relative color rule for one slot of a parametric palette."""

    mode: Literal["hue", "neutral", "fixed"] = "hue"
    dh: float = Field(default=0.0, ge=-180.0, le=180.0, allow_inf_nan=False)
    s: float = Field(default=100.0, ge=0.0, le=100.0, allow_inf_nan=False)
    l: float = Field(default=50.0, ge=0.0, le=100.0, allow_inf_nan=False)
    hex: str = ""


class ColorPalette(LedFxModel):
    """Semantic 4-band + background color palette (static color or parametric recipe)."""

    name: str
    kind: Literal["color", "parametric"] = "color"
    bg: str = "#090b10"
    low: str = "#c2410c"
    low_mid: str = "#ea580c"
    high_mid: str = "#f0a336"
    high: str = "#ffe08a"
    alt: dict[str, str] = Field(default_factory=dict)
    group: str = ""
    variant_label: str = ""
    role_map: str = "normal"
    roll: float | None = Field(default=None, allow_inf_nan=False)
    builtin: bool = False
    default_hue: float = Field(
        default=210.0, ge=0.0, le=360.0, allow_inf_nan=False
    )
    slots: dict[str, ParametricSlot] = Field(default_factory=dict)


@dataclass(frozen=True)
class Highlight:
    """A device's pixel range (inclusive) to light on a calibrating virtual."""

    device_id: str
    start: int
    end: int
    flip: bool = False


class IntegrationEntry(LedFxModel):
    id: str
    type: str
    active: bool = False
    # qlc/mqtt/mqtt_hass keep a list here; other integrations a dict.
    data: list[object] | dict[str, object] = {}
    config: dict[str, object] = {}


class SceneVirtual(LedFxModel):
    type: str | None = Field(None, json_schema_extra=_UNSET)
    # None (absent) differs from {}: a legacy entry without config is skipped.
    config: dict[str, object] | None = Field(None, json_schema_extra=_UNSET)
    action: str | None = Field(None, json_schema_extra=_UNSET)
    preset: str | None = Field(None, json_schema_extra=_UNSET)
    virtual_config: dict[str, object] | None = Field(None, json_schema_extra=_UNSET)


class Scene(LedFxModel):
    name: str
    scene_image: str = "Wallpaper"
    scene_tags: str | None = Field(None, json_schema_extra=_UNSET)
    scene_notes: str | None = Field(None, json_schema_extra=_UNSET)
    scene_puturl: str | None = Field(None, json_schema_extra=_UNSET)
    scene_payload: str | None = Field(None, json_schema_extra=_UNSET)
    scene_midiactivate: str | None = Field(None, json_schema_extra=_UNSET)
    virtuals: dict[VirtualId, SceneVirtual] = {}
    roles: dict[str, SceneVirtual] | None = Field(None, json_schema_extra=_UNSET)


class PlaylistItem(LedFxModel):
    scene_id: SceneId
    duration_ms: int | None = Field(None, ge=500, json_schema_extra=_UNSET)


class Jitter(LedFxModel):
    model_config = ConfigDict(extra="allow")

    enabled: bool = False
    # inf would overflow the int() of the sampled duration.
    factor_min: CoercedFloat = Field(1.0, ge=0.0, allow_inf_nan=False)
    factor_max: CoercedFloat = Field(1.0, ge=0.0, allow_inf_nan=False)

    @model_validator(mode="after")
    def _bounds(self) -> "Jitter":
        if self.factor_max < self.factor_min:
            raise ValueError("jitter.factor_max must be >= factor_min")
        return self


class PlaylistTiming(LedFxModel):
    model_config = ConfigDict(extra="allow")

    jitter: Jitter = Jitter()


class Playlist(LedFxModel):
    model_config = ConfigDict(extra="allow")

    id: str
    name: str
    items: list[PlaylistItem]
    default_duration_ms: int = Field(500, ge=500)
    mode: Literal["sequence", "shuffle"] = "sequence"
    timing: PlaylistTiming = PlaylistTiming()
    tags: list[object] = []
    image: str | None = "Wallpaper"


class Preset(LedFxModel):
    name: str
    config: dict[str, object] = {}


class MelbankCollectionEntry(LedFxModel):
    id: str
    config: MelbankConfig


class SendspinServerConfig(LedFxModel):
    # Literals (not imported): ledfx.sendspin pulls optional deps. Pinned by a test.
    server_url: str = "ws://192.168.1.12:8927/sendspin"
    client_name: str = "LedFx"


class NowPlayingGradient(LedFxModel):
    enabled: bool = False
    variant: Literal["led_safe", "led_punchy", "led_max"] = "led_punchy"
    virtual_ids: list[VirtualId] = []


class NowPlayingTrackText(LedFxModel):
    enabled: bool = True
    duration: CoercedInt = Field(60, ge=0, le=60)
    virtual_ids: list[VirtualId] = []
    preset: str = ""


class NowPlayingAlbumArt(LedFxModel):
    enabled: bool = True
    duration: CoercedInt = Field(10, ge=0, le=60)
    virtual_ids: list[VirtualId] = []


class NowPlayingConfig(LedFxModel):
    enabled: bool = False
    gradient: NowPlayingGradient = NowPlayingGradient()
    track_text: NowPlayingTrackText = NowPlayingTrackText()
    album_art: NowPlayingAlbumArt = NowPlayingAlbumArt()


class ImageCacheConfig(LedFxModel):
    model_config = ConfigDict(extra="allow")

    max_size_mb: int = 500
    max_items: int = 500


class DmxFixtureTemplate(LedFxModel):
    """Parent DMX fixture template defining channel layout & defaults."""

    name: str
    kind: Literal["color", "strobe", "smoke", "generic"] = "color"
    channels: list[str] = Field(default_factory=lambda: ["r", "g", "b"])
    pixel_count: CoercedInt = Field(1, ge=1, le=170)


class DmxFixtureInstance(LedFxModel):
    """Cloned DMX fixture instance referencing a parent template at a DMX start address."""

    name: str
    template_id: str
    start_address: CoercedInt = Field(1, ge=1, le=512)
    device_id: str | None = None


def _default_dmx_templates() -> dict[str, DmxFixtureTemplate]:
    return {
        "rgb-par-3ch": DmxFixtureTemplate(
            name="RGB PAR (3ch)",
            kind="color",
            channels=["r", "g", "b"],
            pixel_count=1,
        ),
        "washer-drgbw-5ch": DmxFixtureTemplate(
            name="Washer DRGBW (5ch)",
            kind="color",
            channels=["dimmer", "r", "g", "b", "w"],
            pixel_count=1,
        ),
        "strobe-2ch": DmxFixtureTemplate(
            name="DMX Strobe (2ch)",
            kind="strobe",
            channels=["dimmer", "strobe"],
            pixel_count=1,
        ),
        "smoke-1ch": DmxFixtureTemplate(
            name="Smoke Machine (1ch)",
            kind="smoke",
            channels=["smoke"],
            pixel_count=1,
        ),
    }


class DmxConfig(LedFxModel):
    """USB-to-DMX512 universe configuration and fixture patch."""

    transport: Literal["sim", "enttec_pro", "open_dmx"] = "sim"
    com_port: str = ""
    refresh_rate: CoercedInt = Field(40, ge=10, le=44)
    templates: dict[str, DmxFixtureTemplate] = Field(
        default_factory=_default_dmx_templates
    )
    fixtures: dict[str, DmxFixtureInstance] = Field(default_factory=dict)


class SceneTriggerEntry(LedFxModel):
    """Per-layout Break, Drop, and Hit scene mappings."""

    breakScene: str = ""
    dropScene: str = ""
    hitScene: str = ""


class LiveSettingsConfig(LedFxModel):
    """Persisted DJ Live Settings (Smoke, Strobe, Break/Drop/Hit scenes, Energy & Palette prefs)."""

    smokeInterval: CoercedFloat = Field(90.0, ge=5.0, le=600.0)
    smokeDuration: CoercedFloat = Field(3.0, ge=0.5, le=30.0)
    smokePower: CoercedInt = Field(100, ge=10, le=100)
    strobeDmx: bool = True
    strobeTubes: bool = False
    strobeRate: CoercedInt = Field(220, ge=1, le=255)
    strobeDimmer: CoercedInt = Field(100, ge=10, le=100)
    autoBreak: bool = False
    autoDrop: bool = False
    packDriveEnergy: bool = True
    packDrivePalettes: bool = True
    sceneTriggers: dict[str, SceneTriggerEntry] = Field(default_factory=dict)
    hitSettings: dict[str, dict[str, object]] = Field(default_factory=dict)
    hitSync: dict[str, bool] = Field(default_factory=dict)
    # Master Energy & Palette live preferences (migrated from browser localStorage)
    hype: CoercedInt = Field(55, ge=0, le=100)
    scaleSpeed: bool = True
    scaleSens: bool = True
    scaleDecay: bool = True
    scaleBri: bool = False
    scaleElements: bool = True
    scaleBeatSkip: bool = True
    scaleAmbience: bool = True
    ambBaseline: CoercedInt = Field(0, ge=-50, le=80)
    ambChillLift: CoercedInt = Field(65, ge=0, le=100)
    ambPeakDarken: CoercedInt = Field(70, ge=0, le=100)
    ambZeroThresh: CoercedInt = Field(30, ge=10, le=45)
    breakLatch: bool = False
    filterCycler: bool = False
    cueOnDrop: bool = False
    autoDropFlash: bool = False
    applyBg: bool = True
    keepPalette: dict[str, bool] = Field(default_factory=dict)
    paletteCyclePool: list[str] = Field(default_factory=list)


ZoneRole = Literal[
    "main", "front", "back", "left", "right", "booth", "dmx", "accent"
]
SyncMode = Literal["independent", "scene_link", "frame_mirror"]
MirrorTransform = Literal["copy", "reverse_tubes", "flip_lr", "reverse_pixels"]


class SetupZone(LedFxModel):
    """One layout zone belonging to a named RigSetup."""

    layout_id: str
    zone_role: ZoneRole = "main"
    order: int = 0
    sync_mode: SyncMode = "independent"
    sync_leader: str = ""
    mirror_transform: MirrorTransform = "copy"
    invert_flip: bool = False
    invert_mirror_sides: bool = False
    phase_offset: float = Field(0.0, ge=0.0, le=1.0)


class WholeRigConfig(LedFxModel):
    """Whole-rig stitched spatial virtuals configuration for a RigSetup."""

    enabled: bool = False
    include_dmx: bool = False


class RigSetup(LedFxModel):
    """Named multi-zone rig setup combining layouts, sync links, and optional whole-rig virtuals."""

    name: str
    description: str = ""
    zones: list[SetupZone] = Field(default_factory=list)
    whole_rig: WholeRigConfig = Field(default_factory=WholeRigConfig)


class SetupCue(LedFxModel):
    """Atomic multi-zone rig cue firing scenes, optional palette/hue, and sync overrides."""

    name: str
    setup_id: str = ""
    tags: str = ""
    notes: str = ""
    zone_scenes: dict[str, str] = Field(default_factory=dict)
    palette: str = ""
    hue_shift: int | None = Field(None, ge=-180, le=180)
    sync_overrides: dict[str, SyncMode] = Field(default_factory=dict)


class LedFxConfig(LedFxModel):
    """The persisted config.json (minus schema_version/configuration_version)."""

    host: str = Field("0.0.0.0", json_schema_extra={X_RESTART: True})
    port: int = Field(8888, json_schema_extra={X_RESTART: True})
    port_s: int = Field(8443, json_schema_extra={X_RESTART: True})
    dev_mode: bool = Field(False, json_schema_extra={X_RESTART: True})
    devices: list[DeviceEntry] = Field(
        list[DeviceEntry](), json_schema_extra=_legacy_type("array", [])
    )
    virtuals: list[VirtualEntry] = Field(
        list[VirtualEntry](), json_schema_extra=_legacy_type("array", [])
    )
    audio: AudioConfig = Field(
        AudioConfig(), json_schema_extra=_legacy_type("dict", {})
    )
    silence_scene: SilenceSceneConfig = Field(
        SilenceSceneConfig(),
        json_schema_extra={
            **_legacy_type("dict", {}),
            X_LEGACY: {"omit": True},
        },
    )
    melbank_collection: list[MelbankCollectionEntry] = Field(
        list[MelbankCollectionEntry](),
        json_schema_extra={X_RESTART: True, **_legacy_type("array", [])},
    )

    @field_validator("melbank_collection")
    @classmethod
    def _none_or_enough_melbanks(
        cls, value: list[MelbankCollectionEntry]
    ) -> list[MelbankCollectionEntry]:
        # The same three as in MelbanksConfig.max_frequencies.
        if 0 < len(value) < 3:
            raise ValueError(
                "melbank_collection needs 3 or more melbanks, for the bass, the mids"
                " and the highs, or none, to build them from melbanks.max_frequencies"
            )
        return value
    melbanks: MelbanksConfig = Field(
        MelbanksConfig(), json_schema_extra=_legacy_type("dict", {})
    )
    user_presets: dict[str, dict[str, Preset]] = Field(
        dict[str, dict[str, Preset]](),
        json_schema_extra=_legacy_type("dict", {}),
    )
    scenes: dict[str, Scene] = Field(
        dict[str, Scene](), json_schema_extra=_legacy_type("dict", {})
    )
    playlists: dict[str, Playlist] = Field(
        dict[str, Playlist](), json_schema_extra=_legacy_type("dict", {})
    )
    integrations: list[IntegrationEntry] = Field(
        list[IntegrationEntry](), json_schema_extra=_legacy_type("array", [])
    )
    transmission_mode: Literal["compressed", "uncompressed"] = Field(
        "compressed", json_schema_extra={X_RESTART: True}
    )
    visualisation_fps: int = Field(30, ge=1, le=60)
    visualisation_maxlen: int = Field(81, ge=5, le=65536)
    global_transitions: bool = Field(
        True,
        description="Changes to any virtual's transitions apply to all other virtuals",
        json_schema_extra={X_RESTART: True},
    )
    user_colors: dict[str, str] = Field(
        dict[str, str](), json_schema_extra=_legacy_type("dict", {})
    )
    user_gradients: dict[str, str] = Field(
        dict[str, str](), json_schema_extra=_legacy_type("dict", {})
    )
    scan_on_startup: bool = False
    create_segments: bool = False
    flush_on_deactivate: bool = False
    wled_preferences: WledPreferences = Field(
        WledPreferences(), json_schema_extra=_legacy_type("dict", {})
    )
    global_brightness: CoercedFloat = Field(1.0, ge=0, le=1.0)
    ui_brightness_boost: CoercedFloat = Field(0.0, ge=0, le=1.0)
    startup_scene_id: SceneId = SceneIdStr("")
    startup_playlist_id: PlaylistId = PlaylistIdStr("")
    lifx_broadcast_address: IPv4 = "255.255.255.255"
    lifx_discovery_timeout: int = Field(30, ge=1, le=120)
    instance_id: str = Field("", json_schema_extra=_RO)
    sendspin_servers: dict[str, SendspinServerConfig] = Field(
        dict[str, SendspinServerConfig](),
        json_schema_extra=_legacy_type("dict", {}),
    )
    sendspin_always_on: bool = True
    now_playing: NowPlayingConfig = Field(
        NowPlayingConfig(), json_schema_extra=_legacy_type("dict", {})
    )
    allowed_origins: list[str] = Field(
        list[str](),
        description='Extra web origins (e.g. "https://ledfx.example.com") allowed to use the API from a browser. "*" allows every origin',
    )
    allowed_hosts: list[str] = Field(
        list[str](),
        description='Extra host names (e.g. "ledfx.example.com") that browsers may use to reach LedFx. "*" allows every name',
    )
    allow_null_origin: bool = Field(
        False, description='Accept browser requests whose Origin is "null"'
    )
    auto_reconnect_devices: bool = Field(
        True,
        description="Automatically retry connecting to offline devices",
    )
    layout_profiles: dict[str, LayoutProfile] = Field(
        dict[str, LayoutProfile](),
        json_schema_extra=_legacy_type("dict", {}),
    )
    active_layout_id: str = ""
    genre_packs: dict[str, GenrePack] = Field(
        default_factory=dict,
        json_schema_extra={X_LEGACY: {"omit": True}},
    )
    active_genre_pack_id: str = Field(
        "",
        json_schema_extra={X_LEGACY: {"omit": True}},
    )
    palettes: list[ColorPalette] = Field(
        default_factory=list,
        json_schema_extra={X_LEGACY: {"omit": True}},
    )
    dmx: DmxConfig = Field(
        default_factory=DmxConfig,
        json_schema_extra={X_LEGACY: {"omit": True}},
    )
    live_settings: LiveSettingsConfig = Field(
        default_factory=LiveSettingsConfig,
        json_schema_extra={X_LEGACY: {"omit": True}},
    )
    setups: dict[str, RigSetup] = Field(
        default_factory=dict,
        json_schema_extra={X_LEGACY: {"omit": True}},
    )
    active_setup_id: str = Field(
        "",
        json_schema_extra={X_LEGACY: {"omit": True}},
    )
    setup_cues: dict[str, SetupCue] = Field(
        default_factory=dict,
        json_schema_extra={X_LEGACY: {"omit": True}},
    )
    # Keys older builds only tolerated via ALLOW_EXTRA; not in the legacy schema.
    debug_asyncio: bool = Field(
        False, json_schema_extra={**_RO, X_LEGACY: {"omit": True}}
    )
    image_cache: ImageCacheConfig = Field(
        ImageCacheConfig(), json_schema_extra={X_LEGACY: {"omit": True}}
    )


def _marked(key: str) -> frozenset[str]:
    return frozenset(
        name
        for name, info in LedFxConfig.model_fields.items()
        if isinstance(info.json_schema_extra, dict) and info.json_schema_extra.get(key)
    )


RESTART_FIELDS = _marked(X_RESTART)
