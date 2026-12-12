import logging
import os
import re
import shutil
import time
from json import JSONDecodeError
from pathlib import Path

from aiohttp import web
from pydantic import ValidationError

from ledfx.api import RestEndpoint
from ledfx.api.utils import PERMITTED_KEYS
from ledfx.configuration.lenient import lenient_validate
from ledfx.configuration.migrations import (
    CURRENT_SCHEMA_VERSION,
    run_migrations,
    schema_version_of,
)
from ledfx.configuration.migrations.v2 import strip_envelope
from ledfx.configuration.models import (
    RESTART_FIELDS,
    AudioConfig,
    LedFxConfig,
    MelbanksConfig,
    SilenceSceneConfig,
    WledPreferences,
    validate_dict,
)
from ledfx.consts import LEGACY_CONFIGURATION_VERSION
from ledfx.effects.audio import AudioInputSource
from ledfx.events import BaseConfigUpdateEvent
from ledfx.presets import ledfx_presets

_LOGGER = logging.getLogger(__name__)

RUNTIME_KEYS = ("hosts", "ledfx_presets", "configuration_version")
CONFIG_KEYS = frozenset(LedFxConfig.model_fields) | frozenset(RUNTIME_KEYS)
BACKUP_FAILED = "Could not back up config.json; nothing was changed."
WRITE_FAILED = "Could not write config.json; nothing was changed."


def _object(value: object, node: str) -> dict[str, object]:
    if not isinstance(value, dict):
        raise KeyError(f"{node} must be a JSON object")
    return value


def _check_keys(section: dict[str, object], node: str) -> None:
    for key in section:
        if key not in PERMITTED_KEYS[node]:
            raise KeyError(f"Unknown/forbidden {node} config key: '{key}'")


class ConfigEndpoint(RestEndpoint):
    ENDPOINT_PATH = "/api/config"
    # POST (import) explains a non-object file itself.
    OBJECT_BODY_METHODS = ("PUT", "DELETE")

    def _runtime_value(self, key: str) -> object:
        if key == "hosts":
            return self._ledfx.hosts
        if key == "ledfx_presets":
            return ledfx_presets
        return LEGACY_CONFIGURATION_VERSION

    async def get(self, request: web.Request) -> web.Response:
        """Get the config; the body may name a key or a list of keys."""
        keys: set[str] = set()
        if request.can_read_body:
            try:
                wanted = await request.json()
            except JSONDecodeError:
                return await self.json_decode_error()
            if isinstance(wanted, list):
                keys.update(wanted)
            elif isinstance(wanted, str):
                keys.add(wanted)
            keys &= CONFIG_KEYS
        if not keys:
            keys = set(CONFIG_KEYS)
        dumped = self._ledfx.config.model_dump(mode="json")
        # GET has always shown the resolved audio device (the old schema resolved it).
        dumped["audio"] = validate_dict(AudioConfig, dumped["audio"], runtime=True)
        response = {
            key: (self._runtime_value(key) if key in RUNTIME_KEYS else dumped[key])
            for key in keys
        }
        return await self.bare_request_success(response)

    async def delete(self) -> web.Response:
        """Reset config to defaults and restart LedFx."""
        store = self._ledfx.config_store
        # An unreadable config.json can't be copied (load already tried); reset
        # and import are how safe mode recovers from it, so go ahead.
        if (
            os.path.exists(store.path)
            and store.backup("DELETE") is None
            and not store.unreadable
        ):
            return await self.internal_error(BACKUP_FAILED)
        if not await store.replace(LedFxConfig()):
            return await self.internal_error(WRITE_FAILED)
        self._ledfx.loop.call_soon_threadsafe(self._ledfx.stop, 4)
        return await self.request_success(
            "success", "Config reset to default values, LedFx restarting."
        )

    def _backups_dir(self) -> Path:
        return Path(self._ledfx.config_store.config_dir) / "backups"

    def _resolve_backup(self, filename: str) -> Path | None:
        if (
            not filename
            or os.path.basename(filename) != filename
            or not filename.endswith(".json")
            or "/" in filename
            or "\\" in filename
        ):
            return None
        return self._backups_dir() / filename

    def _list_backups(self) -> list[dict[str, object]]:
        bdir = self._backups_dir()
        if not bdir.is_dir():
            return []
        entries: list[dict[str, object]] = []
        for p in sorted(
            bdir.glob("*.json"),
            key=lambda x: x.stat().st_mtime,
            reverse=True,
        ):
            st = p.stat()
            entries.append(
                {
                    "filename": p.name,
                    "size": st.st_size,
                    "mtime": int(st.st_mtime),
                }
            )
        return entries

    def _hot_reload_from_disk(self) -> tuple[str | None, str]:
        store = self._ledfx.config_store
        reloaded = type(store).load(store.config_dir)
        if reloaded.unreadable:
            return ("Failed to reload config.json from disk.", "")
        store.data.scenes = reloaded.data.scenes
        store.data.layout_profiles = reloaded.data.layout_profiles
        store.data.active_layout_id = reloaded.data.active_layout_id
        store.data.dmx = reloaded.data.dmx
        store.data.genre_packs = reloaded.data.genre_packs
        store.data.active_genre_pack_id = reloaded.data.active_genre_pack_id
        store.data.palettes = reloaded.data.palettes
        reloaded_virts = {v.id: v for v in reloaded.data.virtuals}
        for v_entry in store.data.virtuals:
            rv = reloaded_virts.get(v_entry.id)
            if rv is not None and rv.segments != v_entry.segments:
                v_entry.segments = rv.segments
                live_v = self._ledfx.virtuals.get(v_entry.id)
                if live_v is not None:
                    try:
                        live_v.update_segments(rv.segments)
                    except ValueError:
                        _LOGGER.warning(
                            "Skipped invalid reloaded segments for virtual %s",
                            v_entry.id,
                        )
        return (
            None,
            f"Reloaded {len(store.data.scenes)} scenes, {len(store.data.layout_profiles)} layouts, and virtual segments from disk.",
        )

    async def post(self, request: web.Request) -> web.Response:
        """Import a complete config (leniently) and restart LedFx, or hot-reload from disk."""
        try:
            raw = await request.json()
        except JSONDecodeError:
            return await self.json_decode_error()
        if not isinstance(raw, dict):
            return await self.invalid_request("Imported config is not a LedFx config.")
        action = raw.get("action")
        if action == "reload":
            err, msg = self._hot_reload_from_disk()
            if err:
                return await self.internal_error(err)
            return await self.request_success("success", msg)
        if action == "backup_list":
            return await self.bare_request_success(
                {"status": "success", "backups": self._list_backups()}
            )
        if action == "backup_create":
            label = str(raw.get("label") or "").strip()
            safe_lbl = re.sub(r"[^a-zA-Z0-9_-]+", "_", label).strip("_")[:32]
            store = self._ledfx.config_store
            store.save_now()
            src = Path(store.config_dir) / "config.json"
            if not src.is_file():
                return await self.internal_error("config.json not found on disk.")
            bdir = self._backups_dir()
            bdir.mkdir(parents=True, exist_ok=True)
            ts = time.strftime("%Y%m%d-%H%M%S")
            fname = f"config_{ts}_{safe_lbl}.json" if safe_lbl else f"config_{ts}.json"
            dst = bdir / fname
            shutil.copy2(src, dst)
            return await self.bare_request_success(
                {
                    "status": "success",
                    "filename": fname,
                    "backups": self._list_backups(),
                }
            )
        if action == "backup_restore":
            fname = str(raw.get("filename") or "")
            target = self._resolve_backup(fname)
            if target is None or not target.is_file():
                return await self.invalid_request("Backup file not found.")
            store = self._ledfx.config_store
            dst = Path(store.config_dir) / "config.json"
            tmp = dst.with_suffix(".json.restore_tmp")
            shutil.copy2(target, tmp)
            os.replace(tmp, dst)
            err, msg = self._hot_reload_from_disk()
            if err:
                return await self.internal_error(err)
            return await self.request_success(
                "success", f"Restored {fname}. {msg}"
            )
        if action == "backup_delete":
            fname = str(raw.get("filename") or "")
            target = self._resolve_backup(fname)
            if target is None or not target.is_file():
                return await self.invalid_request("Backup file not found.")
            target.unlink()
            return await self.bare_request_success(
                {"status": "success", "backups": self._list_backups()}
            )
        # Lenient validation would drop a newer release's fields yet report success.
        if schema_version_of(raw) > CURRENT_SCHEMA_VERSION:
            return await self.invalid_request(
                "This config is from a newer version of LedFx; update LedFx to import it."
            )
        try:
            raw = run_migrations(raw)
        except Exception as e:
            msg = f"Failed to migrate import config to the new standard: {e}"
            _LOGGER.exception(msg)
            return await self.internal_error(msg, "error")
        strip_envelope(raw)
        store = self._ledfx.config_store
        config = lenient_validate(LedFxConfig, raw, "import", store.quarantine)
        if config is None:
            return await self.invalid_request("Imported config is not a LedFx config.")
        if (
            os.path.exists(store.path)
            and store.backup("IMPORT") is None
            and not store.unreadable
        ):
            return await self.internal_error(BACKUP_FAILED)
        if not await store.replace(config):
            return await self.internal_error(WRITE_FAILED)
        self._ledfx.loop.call_soon_threadsafe(self._ledfx.stop, 4)
        return await self.request_success()

    async def put(self, request: web.Request) -> web.Response:
        """Update the config; restarts only if a restart field changed."""
        try:
            patch = await request.json()
        except JSONDecodeError:
            return await self.json_decode_error()
        except Exception as e:  # noqa: BLE001 - body read failures are a 500, as before
            return await self.internal_error(str(e))
        try:
            changed = self.apply_patch(patch)
        except KeyError as e:
            return await self.invalid_request(f"Error updating config: {e}")
        except ValidationError as err:
            return await self.validation_error(err)
        except Exception as e:  # noqa: BLE001 - as before: never a bare traceback
            return await self.internal_error(str(e))
        self._ledfx.config_store.request_save()
        if changed & RESTART_FIELDS:
            try:
                return await self.request_success(
                    type="success",
                    message="LedFx is restarting to apply the new configuration",
                )
            finally:
                self._ledfx.loop.call_soon_threadsafe(self._ledfx.stop, 4)
        return await self.request_success(
            type="success", message="Configuration Updated"
        )

    def apply_patch(self, patch: dict[str, object]) -> set[str]:
        """Validate the whole patch first, then apply it. Returns changed fields."""
        cfg = self._ledfx.config
        audio = _object(patch.pop("audio", {}), "audio")
        silence_scene = _object(patch.pop("silence_scene", {}), "silence_scene")
        wled = _object(patch.pop("wled_preferences", {}), "wled_preferences")
        melbanks = _object(patch.pop("melbanks", {}), "melbanks")
        _check_keys(audio, "audio")
        _check_keys(silence_scene, "silence_scene")
        _check_keys(wled, "wled_preferences")
        _check_keys(melbanks, "melbanks")
        for key in patch:
            if key not in PERMITTED_KEYS["core"] and key != "user_presets":
                raise KeyError(f"Unknown/forbidden core config key: '{key}'")

        candidate = cfg.model_copy(deep=True)
        for key, value in patch.items():
            setattr(candidate, key, value)
        if audio:
            if "audio_device" in audio:
                device = audio["audio_device"]
                names = AudioInputSource.input_devices()
                audio["audio_device_name"] = (
                    names.get(device, "") if isinstance(device, int) else ""
                )
            candidate.audio = AudioConfig.model_validate(
                {**cfg.audio.model_dump(), **audio}
            )
        if silence_scene:
            candidate.silence_scene = SilenceSceneConfig.model_validate(
                {**cfg.silence_scene.model_dump(), **silence_scene}
            )
        if wled:
            current = cfg.wled_preferences.model_dump()
            candidate.wled_preferences = WledPreferences.model_validate(
                {
                    **current,
                    **{
                        k: {**current.get(k, {}), **_object(v, k)}
                        for k, v in wled.items()
                    },
                }
            )
        if melbanks:
            candidate.melbanks = MelbanksConfig.model_validate(
                {**cfg.melbanks.model_dump(), **melbanks}
            )

        changed = {
            name
            for name in LedFxConfig.model_fields
            if getattr(candidate, name) != getattr(cfg, name)
        }
        previous = {name: getattr(cfg, name) for name in changed}
        for name in changed:
            setattr(cfg, name, getattr(candidate, name))

        try:
            if audio:
                if getattr(self._ledfx, "audio", None) is not None:
                    self._ledfx.audio.update_config(candidate.audio.model_dump())
                # Also with no audio running: a Sendspin device may need an eager start.
                if hasattr(self._ledfx, "reconcile_sendspin_always_on_runtime"):
                    self._ledfx.reconcile_sendspin_always_on_runtime(
                        "audio_config_updated"
                    )
            if melbanks and getattr(self._ledfx, "audio", None) is not None:
                self._ledfx.audio.melbanks.update_config(cfg.melbanks.model_dump())
            self._ledfx.events.fire_event(
                BaseConfigUpdateEvent(
                    {
                        **patch,
                        **({"audio": audio} if audio else {}),
                        **({"silence_scene": silence_scene} if silence_scene else {}),
                    }
                )
            )
        except Exception:
            # The request fails, so none of the patch may stay (audio writes too).
            for name, value in previous.items():
                setattr(cfg, name, value)
            raise
        return changed
