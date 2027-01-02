import logging
import math
from json import JSONDecodeError

from aiohttp import web
from pydantic import ValidationError

from ledfx.api import RestEndpoint
from ledfx.configuration.models import (
    GENRE_AUDIO_TUNING_KEYS,
    AudioConfig,
    EnergyRange,
    GenrePack,
)
from ledfx.errors import ensure_writable
from ledfx.events import BaseConfigUpdateEvent
from ledfx.utils import generate_id

_LOGGER = logging.getLogger(__name__)


def default_genre_packs() -> dict[str, GenrePack]:
    """Return the 4 curated built-in Genre / Vibe Packs."""
    return {
        "house": GenrePack(
            name="House",
            color="#f59e0b",
            builtin=True,
            energy_range=EnergyRange(
                speed_min=0.12,
                speed_max=0.68,
                sens_min=0.22,
                sens_max=0.72,
                decay_min=0.10,
                decay_max=0.65,
                elements_min=0.10,
                elements_max=0.75,
                bri_min=0.42,
                bri_max=0.96,
            ),
            palettes=[
                "Warm Amber",
                "Sunset",
                "Gold Rush",
                "Disco",
                "Miami",
                "Emerald",
                "Campfire",
                "Molten Gold",
                "Sunset Ember",
                "Forest",
            ],
            effect_feel={
                "tube_beat_flash": {
                    "decay_curve": 0.9,
                    "base_decay": 0.84,
                    "min_beat_gap": 0.22,
                },
            },
            audio_tuning={"tempo_range": "house"},
        ),
        "dnb": GenrePack(
            name="DnB",
            color="#06b6d4",
            builtin=True,
            energy_range=EnergyRange(
                speed_min=0.34,
                speed_mid=0.55,
                speed_max=0.80,
                sens_min=0.38,
                sens_mid=0.60,
                sens_max=0.86,
                decay_min=0.30,
                decay_mid=0.55,
                decay_max=0.82,
                elements_min=0.30,
                elements_max=1.00,
                bri_min=0.48,
                bri_max=1.00,
            ),
            palettes=[
                "Aqua Acid",
                "Cyberpunk",
                "Ultraviolet",
                "Fire & Ice",
                "Laser Mint",
                "Solar Storm",
                "Toxic Voltage",
                "Acid 303",
                "Cold Laser",
                "Police",
            ],
            effect_feel={
                "tube_beat_flash": {
                    "decay_curve": 1.5,
                    "min_beat_gap": 0.08,
                },
            },
            audio_tuning={"tempo_range": "fast"},
        ),
        "techno": GenrePack(
            name="Techno",
            color="#ef4444",
            builtin=True,
            energy_range=EnergyRange(
                speed_min=0.30,
                speed_mid=0.54,
                speed_max=0.82,
                sens_min=0.36,
                sens_mid=0.62,
                sens_max=0.88,
                decay_min=0.35,
                decay_mid=0.60,
                decay_max=0.88,
                elements_min=0.25,
                elements_max=1.00,
                bri_min=0.40,
                bri_max=1.00,
            ),
            palettes=[
                "Crimson Club",
                "Techno White",
                "Berghain Strobe",
                "Industrial Steel",
                "Dark Warehouse",
                "Sodium Concrete",
                "Hardgroove",
                "Cold Steel",
            ],
            effect_feel={
                "tube_beat_flash": {
                    "decay_curve": 1.8,
                    "attack_hold": 0.02,
                    "min_beat_gap": 0.14,
                },
            },
            audio_tuning={"tempo_range": "house"},
        ),
        "warehouse": GenrePack(
            name="Warehouse",
            color="#8b5cf6",
            builtin=True,
            energy_range=EnergyRange(
                speed_min=0.18,
                speed_max=0.76,
                sens_min=0.28,
                sens_max=0.82,
                decay_min=0.20,
                decay_max=0.78,
                elements_min=0.15,
                elements_max=0.85,
                bri_min=0.32,
                bri_max=0.92,
            ),
            palettes=[
                "Dark Warehouse",
                "Nocturne Streetlamp",
                "Miss You Mist",
                "Vamp Noir",
                "Abyssal Echo",
                "Submerged Moss",
                "Midnight Surface",
                "Violet Haze",
                "Deep Ember",
                "Smoldering Coal",
            ],
            effect_feel={
                "tube_beat_flash": {
                    "decay_curve": 2.0,
                    "base_decay": 0.72,
                },
            },
        ),
    }


def _ensure_seeded(packs: dict[str, GenrePack]) -> bool:
    """Seed built-in packs if the config has none yet. Returns True if mutated."""
    if packs:
        return False
    packs.update(default_genre_packs())
    return True


def _serialize_packs(packs: dict[str, GenrePack]) -> dict[str, dict[str, object]]:
    return {
        pack_id: pack.model_dump(mode="json") for pack_id, pack in packs.items()
    }


def apply_genre_pack_audio_tuning(
    ledfx: object, pack: GenrePack | None
) -> dict[str, object]:
    """Non-destructively apply a GenrePack's ``audio_tuning`` to live audio config.

    Preserves ``active_bpm`` (manual BPM lock) and all unrelated audio settings.
    Returns the dict of actually-changed audio keys (empty if nothing changed).
    """
    cfg = getattr(ledfx, "config", None)
    cur_audio = getattr(cfg, "audio", None)
    if cfg is None or cur_audio is None:
        return {}

    patch: dict[str, object] = {}
    if pack is None:
        # Switching back to Off / Neutral restores tempo_range to default ("auto")
        # without clobbering user-calibrated beat frequency bounds.
        default_tempo = AudioConfig().tempo_range
        if getattr(cur_audio, "tempo_range", None) != default_tempo:
            patch["tempo_range"] = default_tempo
    else:
        if not pack.audio_tuning:
            return {}
        for key in GENRE_AUDIO_TUNING_KEYS:
            if key not in pack.audio_tuning:
                continue
            val = pack.audio_tuning[key]
            if getattr(cur_audio, key, None) != val:
                patch[key] = val
    if not patch:
        return {}

    try:
        candidate = AudioConfig.model_validate({**cur_audio.model_dump(), **patch})
    except (ValidationError, ValueError, TypeError) as exc:
        _LOGGER.warning(
            "Skipped incompatible genre pack audio_tuning %s: %s", patch, exc
        )
        return {}
    cfg.audio = candidate
    audio = getattr(ledfx, "audio", None)
    if audio is not None and hasattr(audio, "update_config"):
        try:
            audio.update_config(candidate.model_dump())
        except (ValueError, TypeError, RuntimeError, ValidationError) as exc:
            cfg.audio = cur_audio
            _LOGGER.warning(
                "Failed to apply genre pack audio_tuning %s: %s", patch, exc
            )
            return {}
    events = getattr(ledfx, "events", None)
    if events is not None and hasattr(events, "fire_event"):
        events.fire_event(BaseConfigUpdateEvent({"audio": patch}))
    return patch


class GenrePacksEndpoint(RestEndpoint):
    """REST endpoint for managing unified Genre / Vibe Packs."""

    ENDPOINT_PATH = "/api/genre_packs"

    async def get(self) -> web.Response:
        """Return all saved genre packs and the active pack ID."""
        seeded = _ensure_seeded(self._ledfx.config.genre_packs)
        active_id = self._ledfx.config.active_genre_pack_id
        if active_id and active_id not in self._ledfx.config.genre_packs:
            self._ledfx.config.active_genre_pack_id = ""
            active_id = ""
            seeded = True
        if seeded and not self._ledfx.config_store.read_only:
            self._ledfx.config_store.request_save()
        return await self.bare_request_success(
            {
                "status": "success",
                "active_genre_pack_id": active_id,
                "packs": _serialize_packs(self._ledfx.config.genre_packs),
            }
        )

    async def post(self, request: web.Request) -> web.Response:
        """Create or update a genre pack and persist to config.json."""
        ensure_writable(self._ledfx)
        try:
            data = await request.json()
        except JSONDecodeError:
            return await self.json_decode_error()
        if not isinstance(data, dict):
            return await self.invalid_request("Request body must be a JSON object")

        _ensure_seeded(self._ledfx.config.genre_packs)

        raw_name = data.get("name")
        if not isinstance(raw_name, str) or not raw_name.strip():
            return await self.invalid_request(
                'Required attribute "name" was not provided'
            )
        name = raw_name.strip()

        raw_id = data.get("id")
        if isinstance(raw_id, str) and raw_id.strip():
            pack_id = generate_id(raw_id.strip())
        else:
            base_id = generate_id(name) or "pack"
            pack_id = base_id
            suffix = 2
            while pack_id in self._ledfx.config.genre_packs:
                pack_id = f"{base_id}-{suffix}"
                suffix += 1

        existing = self._ledfx.config.genre_packs.get(pack_id)
        payload: dict[str, object] = (
            existing.model_dump(mode="json") if existing is not None else {}
        )
        payload["name"] = name
        if "color" in data and isinstance(data["color"], str) and data["color"].strip():
            payload["color"] = data["color"].strip()
        if "builtin" in data and isinstance(data["builtin"], bool):
            payload["builtin"] = data["builtin"]
        elif existing is None:
            payload["builtin"] = False
        if "energy_range" in data and isinstance(data["energy_range"], dict):
            payload["energy_range"] = data["energy_range"]
        if "palettes" in data and isinstance(data["palettes"], list):
            payload["palettes"] = [
                str(p) for p in data["palettes"] if isinstance(p, str) and p.strip()
            ]
        if "effect_feel" in data and isinstance(data["effect_feel"], dict):
            cleaned_feel: dict[str, dict[str, object]] = {}
            for eff_k, eff_map in data["effect_feel"].items():
                if not isinstance(eff_k, str) or not isinstance(eff_map, dict):
                    return await self.invalid_request(
                        '"effect_feel" entries must map effect IDs to objects'
                    )
                cleaned_inner: dict[str, object] = {}
                for pk, pv in eff_map.items():
                    if not isinstance(pk, str):
                        continue
                    if (
                        isinstance(pv, (int, float))
                        and not isinstance(pv, bool)
                        and not math.isfinite(float(pv))
                    ):
                        return await self.invalid_request(
                            f'"effect_feel.{eff_k}.{pk}" must be finite'
                        )
                    cleaned_inner[pk] = pv
                cleaned_feel[eff_k] = cleaned_inner
            payload["effect_feel"] = cleaned_feel
        if "audio_tuning" in data and isinstance(data["audio_tuning"], dict):
            payload["audio_tuning"] = dict(data["audio_tuning"])

        try:
            pack = GenrePack.model_validate(payload)
        except ValidationError as exc:
            return await self.invalid_request(f"Invalid genre pack: {exc}")

        self._ledfx.config.genre_packs[pack_id] = pack
        applied_audio: dict[str, object] = {}
        if data.get("activate") is True:
            self._ledfx.config.active_genre_pack_id = pack_id
            applied_audio = apply_genre_pack_audio_tuning(self._ledfx, pack)
        self._ledfx.config_store.request_save()
        live_state = getattr(self._ledfx, "live_state", None)
        if live_state is not None:
            live_state.recompose()
            live_state.broadcast()
        _LOGGER.info("Saved genre pack %s (%s)", pack_id, pack.name)
        return await self.bare_request_success(
            {
                "status": "success",
                "id": pack_id,
                "active_genre_pack_id": self._ledfx.config.active_genre_pack_id,
                "applied_audio_tuning": applied_audio,
                "pack": pack.model_dump(mode="json"),
                "packs": _serialize_packs(self._ledfx.config.genre_packs),
            }
        )

    async def put(self, request: web.Request) -> web.Response:
        """Select the active genre pack (or empty string for Off/Neutral), or reset defaults."""
        ensure_writable(self._ledfx)
        try:
            data = await request.json()
        except JSONDecodeError:
            return await self.json_decode_error()
        if not isinstance(data, dict):
            return await self.invalid_request("Request body must be a JSON object")

        _ensure_seeded(self._ledfx.config.genre_packs)

        if data.get("action") == "reset_defaults":
            for pid, pdef in default_genre_packs().items():
                self._ledfx.config.genre_packs[pid] = pdef
            self._ledfx.config_store.request_save()
            live_state = getattr(self._ledfx, "live_state", None)
            if live_state is not None:
                live_state.recompose()
            _LOGGER.info("Reset built-in genre packs to defaults")
            return await self.bare_request_success(
                {
                    "status": "success",
                    "active_genre_pack_id": self._ledfx.config.active_genre_pack_id,
                    "packs": _serialize_packs(self._ledfx.config.genre_packs),
                }
            )

        raw_id = data.get("id", "")
        if not isinstance(raw_id, str):
            return await self.invalid_request('"id" must be a string')
        pack_id = raw_id.strip()
        if pack_id:
            norm_id = generate_id(pack_id)
            if norm_id not in self._ledfx.config.genre_packs:
                return await self.invalid_request(f"Genre pack '{pack_id}' not found")
            pack_id = norm_id

        self._ledfx.config.active_genre_pack_id = pack_id
        selected_pack = (
            self._ledfx.config.genre_packs.get(pack_id) if pack_id else None
        )
        applied_audio = apply_genre_pack_audio_tuning(
            self._ledfx, selected_pack
        )
        self._ledfx.config_store.request_save()
        live_state = getattr(self._ledfx, "live_state", None)
        if live_state is not None:
            live_state.recompose()
            live_state.broadcast()
        _LOGGER.info("Active genre pack set to %s", pack_id or "neutral")
        return await self.bare_request_success(
            {
                "status": "success",
                "active_genre_pack_id": pack_id,
                "applied_audio_tuning": applied_audio,
            }
        )

    async def delete(self, request: web.Request) -> web.Response:
        """Delete a genre pack by ID."""
        ensure_writable(self._ledfx)
        try:
            data = await request.json()
        except JSONDecodeError:
            return await self.json_decode_error()
        if not isinstance(data, dict):
            return await self.invalid_request("Request body must be a JSON object")

        raw_id = data.get("id")
        if not isinstance(raw_id, str) or not raw_id.strip():
            return await self.invalid_request(
                'Required attribute "id" was not provided'
            )

        pack_id = generate_id(raw_id.strip())
        if pack_id not in self._ledfx.config.genre_packs:
            return await self.invalid_request(f"Genre pack '{raw_id}' not found")

        del self._ledfx.config.genre_packs[pack_id]
        if self._ledfx.config.active_genre_pack_id == pack_id:
            self._ledfx.config.active_genre_pack_id = ""
        self._ledfx.config_store.request_save()
        live_state = getattr(self._ledfx, "live_state", None)
        if live_state is not None:
            live_state.recompose()
            live_state.broadcast()
        _LOGGER.info("Deleted genre pack %s", pack_id)
        return await self.bare_request_success(
            {
                "status": "success",
                "active_genre_pack_id": self._ledfx.config.active_genre_pack_id,
                "packs": _serialize_packs(self._ledfx.config.genre_packs),
            }
        )
