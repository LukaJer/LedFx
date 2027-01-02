import json
import logging
import os
import re
import time
from json import JSONDecodeError
from pathlib import Path

from aiohttp import web
from pydantic import TypeAdapter, ValidationError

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
    DmxConfig,
    LedFxConfig,
    MelbanksConfig,
    SilenceSceneConfig,
    VirtualEntry,
    WledPreferences,
    validate_dict,
)
from ledfx.configuration.store import (
    CONFIG_FILE_NAME,
    DMX_FILE_NAME,
    DMX_PORTABLE_KEYS,
    DOMAIN_FILES,
    SETUPS_FILE_NAME,
    SETUPS_PORTABLE_KEYS,
)
from ledfx.consts import LEGACY_CONFIGURATION_VERSION
from ledfx.dmx_universe import get_dmx_universe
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
        if request.body_exists:
            try:
                wanted = await request.json()
            except JSONDecodeError:
                return await self.json_decode_error()
            if isinstance(wanted, list):
                keys.update(key for key in wanted if isinstance(key, str))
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
        try:
            if not bdir.is_dir():
                return []
            items: list[tuple[float, dict[str, object]]] = []
            for p in bdir.glob("*.json"):
                try:
                    st = p.stat()
                except OSError:
                    continue
                items.append(
                    (
                        st.st_mtime,
                        {
                            "filename": p.name,
                            "size": st.st_size,
                            "mtime": int(st.st_mtime),
                        },
                    )
                )
            items.sort(key=lambda pair: pair[0], reverse=True)
            return [entry for _, entry in items]
        except OSError as exc:
            _LOGGER.warning("Failed to list config backups: %s", exc)
            return []

    def _list_config_files(self) -> list[dict[str, object]]:
        store = self._ledfx.config_store
        cfg = store.data
        cfg_dir = Path(store.config_dir)
        specs: list[tuple[str, str, str, bool, str]] = [
            (
                "scenes",
                DOMAIN_FILES["scenes"],
                "Scenes",
                True,
                f"{len(cfg.scenes)} scenes",
            ),
            (
                "palettes",
                DOMAIN_FILES["palettes"],
                "Palettes",
                True,
                f"{len(cfg.palettes)} palettes",
            ),
            (
                "layout_profiles",
                DOMAIN_FILES["layout_profiles"],
                "Layouts",
                True,
                f"{len(cfg.layout_profiles)} layouts",
            ),
            (
                "virtuals",
                DOMAIN_FILES["virtuals"],
                "Virtuals",
                True,
                f"{len(cfg.virtuals)} virtuals",
            ),
            (
                "devices",
                DOMAIN_FILES["devices"],
                "Devices",
                True,
                f"{len(cfg.devices)} devices",
            ),
            (
                "dmx",
                DMX_FILE_NAME,
                "DMX Patch",
                True,
                f"{len(cfg.dmx.fixtures)} fixtures · {len(cfg.dmx.templates)} types",
            ),
            (
                "genre_packs",
                DOMAIN_FILES["genre_packs"],
                "Genre Packs",
                True,
                f"{len(cfg.genre_packs)} packs",
            ),
            (
                "live_settings",
                DOMAIN_FILES["live_settings"],
                "Live Settings",
                True,
                "Smoke · Strobe · Triggers",
            ),
            (
                "setups",
                SETUPS_FILE_NAME,
                "Rig Setups",
                True,
                f"{len(cfg.setups)} setups · {len(cfg.setup_cues)} cues",
            ),
            (
                "core",
                CONFIG_FILE_NAME,
                "Core & Local",
                False,
                f"Audio · EQ · DMX {cfg.dmx.transport}",
            ),
        ]
        entries: list[dict[str, object]] = []
        for key, filename, label, portable, summary in specs:
            fpath = cfg_dir / filename
            exists = fpath.is_file()
            size = 0
            mtime = 0
            if exists:
                try:
                    st = fpath.stat()
                    size = st.st_size
                    mtime = int(st.st_mtime)
                except OSError:
                    pass
            entries.append(
                {
                    "key": key,
                    "filename": filename,
                    "label": label,
                    "portable": portable,
                    "summary": summary,
                    "exists": exists,
                    "size": size,
                    "mtime": mtime,
                }
            )
        return entries

    def _reconfigure_dmx_runtime(self) -> None:
        dmx = self._ledfx.config_store.data.dmx
        try:
            get_dmx_universe().configure(
                transport=dmx.transport,
                com_port=dmx.com_port,
                refresh_rate=dmx.refresh_rate,
            )
        except Exception as err:  # noqa: BLE001
            _LOGGER.warning("Could not reconfigure DMX universe: %s", err)

    def _sync_virtual_segments(self, reloaded_virtuals: list[VirtualEntry]) -> None:
        reloaded_virts = {v.id: v for v in reloaded_virtuals}
        for v_entry in self._ledfx.config_store.data.virtuals:
            rv = reloaded_virts.get(v_entry.id)
            if rv is None:
                continue
            live_v = self._ledfx.virtuals.get(v_entry.id)
            if live_v is not None and rv.segments != live_v.segments:
                try:
                    live_v.update_segments(rv.segments)
                except ValueError:
                    _LOGGER.warning(
                        "Skipped invalid reloaded segments for virtual %s",
                        v_entry.id,
                    )
                    continue
            if rv.segments != v_entry.segments:
                v_entry.segments = rv.segments

    def _hot_reload_from_disk(self, filename: str | None = None) -> tuple[str | None, str]:
        store = self._ledfx.config_store
        reloaded = type(store).load(store.config_dir, save_on_repair=False)
        if reloaded.unreadable or reloaded.error is not None:
            return (reloaded.error or "Failed to reload config from disk.", "")

        if filename is None or filename == "all":
            store.cancel_pending_saves(clear_cache=True)
            store.data.scenes = reloaded.data.scenes
            store.data.layout_profiles = reloaded.data.layout_profiles
            store.data.active_layout_id = reloaded.data.active_layout_id
            store.data.dmx = reloaded.data.dmx
            store.data.genre_packs = reloaded.data.genre_packs
            store.data.active_genre_pack_id = reloaded.data.active_genre_pack_id
            store.data.palettes = reloaded.data.palettes
            store.data.live_settings = reloaded.data.live_settings
            store.data.setups = reloaded.data.setups
            store.data.setup_cues = reloaded.data.setup_cues
            store.data.active_setup_id = reloaded.data.active_setup_id
            store.data.audio = reloaded.data.audio
            store.data.melbanks = reloaded.data.melbanks
            store.data.auto_reconnect_devices = reloaded.data.auto_reconnect_devices
            self._sync_virtual_segments(reloaded.data.virtuals)
            self._reconfigure_dmx_runtime()
            audio = getattr(self._ledfx, "audio", None)
            if audio is not None:
                if hasattr(audio, "update_config"):
                    audio.update_config(store.data.audio)
                if hasattr(audio, "change_melbanks"):
                    audio.change_melbanks(store.data.melbanks)
            live_state = getattr(self._ledfx, "live_state", None)
            if live_state is not None and hasattr(live_state, "sync_from_live_settings"):
                live_state.sync_from_live_settings(broadcast=True)
            return (
                None,
                f"Reloaded {len(store.data.scenes)} scenes, {len(store.data.layout_profiles)} layouts, {len(store.data.palettes)} palettes, and virtual segments from disk.",
            )

        store.cancel_pending_saves(clear_cache=False)
        if filename == DOMAIN_FILES["scenes"]:
            store.data.scenes = reloaded.data.scenes
            msg = f"Reloaded {len(store.data.scenes)} scenes from {filename}."
        elif filename == DOMAIN_FILES["palettes"]:
            store.data.palettes = reloaded.data.palettes
            msg = f"Reloaded {len(store.data.palettes)} palettes from {filename}."
        elif filename == DOMAIN_FILES["layout_profiles"]:
            store.data.layout_profiles = reloaded.data.layout_profiles
            msg = f"Reloaded {len(store.data.layout_profiles)} layouts from {filename}."
        elif filename == DOMAIN_FILES["virtuals"]:
            self._sync_virtual_segments(reloaded.data.virtuals)
            msg = f"Reloaded virtual segments from {filename}."
        elif filename == DOMAIN_FILES["devices"]:
            store.data.devices = reloaded.data.devices
            msg = f"Reloaded {len(store.data.devices)} device entries from {filename} (restart if devices were added/removed)."
        elif filename == DMX_FILE_NAME:
            store.data.dmx.templates = reloaded.data.dmx.templates
            store.data.dmx.fixtures = reloaded.data.dmx.fixtures
            msg = f"Reloaded {len(store.data.dmx.fixtures)} DMX fixtures from {filename}."
        elif filename == DOMAIN_FILES["genre_packs"]:
            store.data.genre_packs = reloaded.data.genre_packs
            msg = f"Reloaded {len(store.data.genre_packs)} genre packs from {filename}."
        elif filename == DOMAIN_FILES["live_settings"]:
            store.data.live_settings = reloaded.data.live_settings
            live_state = getattr(self._ledfx, "live_state", None)
            if live_state is not None and hasattr(live_state, "sync_from_live_settings"):
                live_state.sync_from_live_settings(broadcast=True)
            msg = f"Reloaded live settings from {filename}."
        elif filename == SETUPS_FILE_NAME:
            store.data.setups = reloaded.data.setups
            store.data.setup_cues = reloaded.data.setup_cues
            msg = f"Reloaded {len(store.data.setups)} setups and {len(store.data.setup_cues)} cues from {filename}."
        elif filename == CONFIG_FILE_NAME:
            store.data.active_layout_id = reloaded.data.active_layout_id
            store.data.active_genre_pack_id = reloaded.data.active_genre_pack_id
            store.data.active_setup_id = reloaded.data.active_setup_id
            store.data.audio = reloaded.data.audio
            store.data.melbanks = reloaded.data.melbanks
            store.data.auto_reconnect_devices = reloaded.data.auto_reconnect_devices
            store.data.dmx.transport = reloaded.data.dmx.transport
            store.data.dmx.com_port = reloaded.data.dmx.com_port
            store.data.dmx.refresh_rate = reloaded.data.dmx.refresh_rate
            self._reconfigure_dmx_runtime()
            audio = getattr(self._ledfx, "audio", None)
            if audio is not None:
                if hasattr(audio, "update_config"):
                    audio.update_config(store.data.audio)
                if hasattr(audio, "change_melbanks"):
                    audio.change_melbanks(store.data.melbanks)
            msg = f"Reloaded local settings from {filename}."
        else:
            return (f"Unknown config file: {filename}", "")

        with store._write_lock:
            store._last_written_files.pop(filename, None)
        return (None, msg)

    async def post(self, request: web.Request) -> web.Response:
        """Import a complete config (leniently) and restart LedFx, or manage split config files & backups."""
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
        if action == "files_list":
            store = self._ledfx.config_store
            return await self.bare_request_success(
                {
                    "status": "success",
                    "config_dir": store.config_dir,
                    "read_only": store.read_only,
                    "error": store.error,
                    "files": self._list_config_files(),
                }
            )
        if action == "file_reload":
            fname = str(raw.get("filename") or "all")
            err, msg = self._hot_reload_from_disk(fname)
            if err:
                return await self.internal_error(err)
            return await self.bare_request_success(
                {
                    "status": "success",
                    "message": msg,
                    "files": self._list_config_files(),
                }
            )
        if action == "file_download":
            fname = str(raw.get("filename") or "")
            store = self._ledfx.config_store
            if fname == "full":
                ts = time.strftime("%Y%m%d-%H%M%S")
                return await self.bare_request_success(
                    {
                        "status": "success",
                        "filename": f"ledfx-config-{ts}.json",
                        "content": store.serialise(),
                    }
                )
            files_map = store.serialise_files()
            if fname not in files_map:
                return await self.invalid_request(f"Unknown config file: {fname}")
            return await self.bare_request_success(
                {
                    "status": "success",
                    "filename": fname,
                    "content": files_map[fname],
                }
            )
        if action == "file_import":
            fname = str(raw.get("filename") or "")
            payload_data = raw.get("data")
            store = self._ledfx.config_store
            if fname == "full":
                if not isinstance(payload_data, dict):
                    return await self.invalid_request("Full config must be a JSON object.")
                if schema_version_of(payload_data) > CURRENT_SCHEMA_VERSION:
                    return await self.invalid_request(
                        "This config is from a newer version of LedFx; update LedFx to import it."
                    )
                try:
                    migrated_raw = run_migrations(dict(payload_data))
                except Exception as err:  # noqa: BLE001
                    return await self.internal_error(f"Failed to migrate config: {err}")
                strip_envelope(migrated_raw)
                imported_cfg = lenient_validate(
                    LedFxConfig, migrated_raw, "import", store.quarantine
                )
                if imported_cfg is None:
                    return await self.invalid_request("Imported file is not a valid LedFx config.")
                if (
                    os.path.exists(store.path)
                    and store.backup("IMPORT") is None
                    and not store.unreadable
                ):
                    return await self.internal_error(BACKUP_FAILED)
                if not await store.replace(imported_cfg):
                    return await self.internal_error(WRITE_FAILED)
                self._sync_virtual_segments(imported_cfg.virtuals)
                self._reconfigure_dmx_runtime()
                return await self.bare_request_success(
                    {
                        "status": "success",
                        "message": f"Loaded full config ({len(imported_cfg.scenes)} scenes, {len(imported_cfg.palettes)} palettes, {len(imported_cfg.layout_profiles)} layouts). Restart LedFx if devices, virtuals, or audio settings changed.",
                        "files": self._list_config_files(),
                    }
                )

            field_by_file = {v: k for k, v in DOMAIN_FILES.items()}
            if fname in field_by_file:
                if store.read_only:
                    return await self.invalid_request(
                        "LedFx is in safe mode; import a full config or reset before importing individual files."
                    )
                field_name = field_by_file[fname]
                field_info = LedFxConfig.model_fields[field_name]
                try:
                    validated_val = TypeAdapter(
                        field_info.annotation
                    ).validate_python(payload_data)
                except ValidationError as exc:
                    return await self.invalid_request(
                        f"Invalid data for {fname}: {exc.errors()[0]['msg']}"
                    )
                prev_val = getattr(store.data, field_name)
                setattr(store.data, field_name, validated_val)
                if not store.save_now():
                    setattr(store.data, field_name, prev_val)
                    return await self.internal_error(WRITE_FAILED)
                if field_name == "virtuals":
                    self._sync_virtual_segments(validated_val)
                extra_note = (
                    " Restart LedFx if devices/virtuals were added or removed."
                    if field_name in ("devices", "virtuals")
                    else ""
                )
                return await self.bare_request_success(
                    {
                        "status": "success",
                        "message": f"Loaded {fname}.{extra_note}",
                        "files": self._list_config_files(),
                    }
                )
            if fname == DMX_FILE_NAME:
                if store.read_only:
                    return await self.invalid_request(
                        "LedFx is in safe mode; import a full config or reset before importing individual files."
                    )
                if not isinstance(payload_data, dict):
                    return await self.invalid_request("dmx.json must be a JSON object.")
                dmx_merged = store.data.dmx.model_dump(mode="json")
                for key in DMX_PORTABLE_KEYS:
                    if key in payload_data:
                        dmx_merged[key] = payload_data[key]
                try:
                    validated_dmx = DmxConfig.model_validate(dmx_merged)
                except ValidationError as exc:
                    return await self.invalid_request(
                        f"Invalid data for dmx.json: {exc.errors()[0]['msg']}"
                    )
                prev_templates = store.data.dmx.templates
                prev_fixtures = store.data.dmx.fixtures
                store.data.dmx.templates = validated_dmx.templates
                store.data.dmx.fixtures = validated_dmx.fixtures
                if not store.save_now():
                    store.data.dmx.templates = prev_templates
                    store.data.dmx.fixtures = prev_fixtures
                    return await self.internal_error(WRITE_FAILED)
                return await self.bare_request_success(
                    {
                        "status": "success",
                        "message": f"Loaded {len(store.data.dmx.fixtures)} DMX fixtures into {fname}.",
                        "files": self._list_config_files(),
                    }
                )
            if fname == SETUPS_FILE_NAME:
                if store.read_only:
                    return await self.invalid_request(
                        "LedFx is in safe mode; import a full config or reset before importing individual files."
                    )
                if not isinstance(payload_data, dict):
                    return await self.invalid_request(
                        "setups.json must be a JSON object."
                    )
                prev_vals = {k: getattr(store.data, k) for k in SETUPS_PORTABLE_KEYS}
                validated_vals: dict[str, object] = {}
                for key in SETUPS_PORTABLE_KEYS:
                    if key not in payload_data:
                        continue
                    field_info = LedFxConfig.model_fields[key]
                    try:
                        validated_vals[key] = TypeAdapter(
                            field_info.annotation
                        ).validate_python(payload_data[key])
                    except ValidationError as exc:
                        return await self.invalid_request(
                            f"Invalid data for {fname} ({key}): {exc.errors()[0]['msg']}"
                        )
                for key, val in validated_vals.items():
                    setattr(store.data, key, val)
                if not store.save_now():
                    for key, val in prev_vals.items():
                        setattr(store.data, key, val)
                    return await self.internal_error(WRITE_FAILED)
                return await self.bare_request_success(
                    {
                        "status": "success",
                        "message": f"Loaded {len(store.data.setups)} setups and {len(store.data.setup_cues)} cues into {fname}.",
                        "files": self._list_config_files(),
                    }
                )
            return await self.invalid_request(f"Cannot import into {fname}.")
        if action == "backup_list":
            return await self.bare_request_success(
                {"status": "success", "backups": self._list_backups()}
            )
        if action == "backup_download":
            fname = str(raw.get("filename") or "")
            target = self._resolve_backup(fname)
            if target is None or not target.is_file():
                return await self.invalid_request("Backup file not found.")
            try:
                content = target.read_text(encoding="utf-8")
            except OSError as exc:
                return await self.internal_error(f"Failed to read backup: {exc}")
            return await self.bare_request_success(
                {
                    "status": "success",
                    "filename": fname,
                    "content": content,
                }
            )
        if action == "backup_create":
            label = str(raw.get("label") or "").strip()
            safe_lbl = re.sub(r"[^a-zA-Z0-9_-]+", "_", label).strip("_")[:32]
            store = self._ledfx.config_store
            if store.read_only:
                return await self.invalid_request(
                    "Cannot save a snapshot while LedFx is in safe mode (config is unreadable)."
                )
            if not store.save_now():
                return await self.internal_error(WRITE_FAILED)
            bdir = self._backups_dir()
            try:
                bdir.mkdir(parents=True, exist_ok=True)
                ts = time.strftime("%Y%m%d-%H%M%S")
                stem = f"config_{ts}_{safe_lbl}" if safe_lbl else f"config_{ts}"
                fname = f"{stem}.json"
                dst = bdir / fname
                suffix = 2
                while dst.exists():
                    fname = f"{stem}_{suffix}.json"
                    dst = bdir / fname
                    suffix += 1
                tmp = dst.with_suffix(".json.tmp")
                try:
                    tmp.write_text(store.serialise(), encoding="utf-8")
                    os.replace(tmp, dst)
                except OSError:
                    try:
                        tmp.unlink(missing_ok=True)
                    except OSError:
                        pass
                    raise
            except OSError as exc:
                return await self.internal_error(f"Failed to create backup: {exc}")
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
            try:
                backup_raw = json.loads(target.read_text(encoding="utf-8"))
                if not isinstance(backup_raw, dict):
                    raise ValueError("Backup is not a JSON object")  # noqa: TRY004
                if schema_version_of(backup_raw) > CURRENT_SCHEMA_VERSION:
                    return await self.invalid_request(
                        "This backup is from a newer version of LedFx; update LedFx to restore it."
                    )
                backup_raw = run_migrations(backup_raw)
            except Exception as err:  # noqa: BLE001
                return await self.internal_error(f"Failed to read backup: {err}")
            strip_envelope(backup_raw)
            store = self._ledfx.config_store
            restored_cfg = lenient_validate(
                LedFxConfig, backup_raw, "restore", store.quarantine
            )
            if restored_cfg is None:
                return await self.invalid_request("Backup file is not a LedFx config.")
            store.backup("IMPORT")
            if not await store.replace(restored_cfg):
                return await self.internal_error(WRITE_FAILED)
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
            try:
                target.unlink()
            except OSError as exc:
                return await self.internal_error(f"Failed to delete backup: {exc}")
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
                audio["audio_device_id"] = (
                    AudioInputSource.input_id(device)
                    if isinstance(device, int)
                    else None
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
                self._ledfx.audio.change_melbanks(cfg.melbanks)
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
