"""ConfigStore: the only code that reads or writes config.json."""

import asyncio
import contextlib
import datetime
import filecmp
import glob
import json
import logging
import os
import shutil
import stat
import tempfile
import threading
from collections.abc import AsyncIterator

from ledfx.configuration.lenient import lenient_validate
from ledfx.configuration.migrations import (
    CURRENT_SCHEMA_VERSION,
    run_migrations,
    schema_version_of,
)
from ledfx.configuration.migrations.v2 import strip_envelope
from ledfx.configuration.models import DeviceEntry, LedFxConfig, VirtualEntry
from ledfx.consts import LEGACY_CONFIGURATION_VERSION
from ledfx.fsutil import fsync_directory

_LOGGER = logging.getLogger(__name__)

CONFIG_FILE_NAME = "config.json"
QUARANTINE_FILE_NAME = "config.quarantine.jsonl"
SAVE_DELAY_SECONDS = 1.0

# Portable domain files stored alongside machine-local config.json.
# Mapping: LedFxConfig field name -> filename in config_dir.
DOMAIN_FILES: dict[str, str] = {
    "scenes": "scenes.json",
    "palettes": "palettes.json",
    "layout_profiles": "layouts.json",
    "virtuals": "virtuals.json",
    "devices": "devices.json",
    "genre_packs": "genre_packs.json",
    "live_settings": "live_settings.json",
}
DMX_FILE_NAME = "dmx.json"
# Portable DMX patch keys stored in dmx.json; transport/com_port/refresh_rate
# stay machine-local in config.json.
DMX_PORTABLE_KEYS: tuple[str, ...] = ("templates", "fixtures")
SETUPS_FILE_NAME = "setups.json"
# Portable Rig Setups and Multi-Zone Cues stored in setups.json;
# active_setup_id stays machine-local in config.json.
SETUPS_PORTABLE_KEYS: tuple[str, ...] = ("setups", "setup_cues")
ALL_DOMAIN_FILENAMES: tuple[str, ...] = (
    *DOMAIN_FILES.values(),
    DMX_FILE_NAME,
    SETUPS_FILE_NAME,
)

BACKUP_REASONS = {
    "DECODE": "config.json is not valid JSON.",
    "OSERROR": "config.json could not be read.",
    "VERSION": "Upgrading config.json to a newer format.",
    "DOWNGRADE": "config.json was written by a newer LedFx.",
    "IMPORT": "Replacing config.json with an imported config.",
    "DELETE": "Resetting config.json to defaults.",
    "QUARANTINE": "Removing invalid entries from config.json.",
}


def _newest_backup_if_same(
    config_dir: str, reason: str, source_filename: str | None = None
) -> str | None:
    """The newest backup made for reason, if it holds the same bytes as source."""
    target_name = source_filename or CONFIG_FILE_NAME
    # The names hold the time, so they sort from old to new.
    if source_filename:
        stem = os.path.splitext(os.path.basename(source_filename))[0]
        base_prefix = f"config_backup_{reason}_{stem}_"
        prefix = os.path.join(glob.escape(config_dir), base_prefix)
        candidates = glob.glob(f"{prefix}*.json")
    else:
        base_prefix = f"config_backup_{reason}_"
        prefix = os.path.join(glob.escape(config_dir), base_prefix)
        # Exclude split portable domain backups (config_backup_{reason}_{stem}_{stamp}.json),
        # whose suffix after base_prefix begins with the domain stem rather than a timestamp digit.
        candidates = [
            p
            for p in glob.glob(f"{prefix}*.json")
            if os.path.basename(p)[len(base_prefix) : len(base_prefix) + 1].isdigit()
        ]
    newest = max(candidates, default=None)
    if newest is None:
        return None
    try:
        source = os.path.join(config_dir, target_name)
        return newest if filecmp.cmp(source, newest, shallow=False) else None
    except OSError:  # one of them can't be read: make a new backup
        return None


def backup_config_file(
    config_dir: str,
    reason: str,
    move: bool = False,
    source_filename: str | None = None,
) -> str | None:
    """Copy (or move) config.json (or a specific domain file) to a collision-proof backup; return its path.

    No second copy is made of the same content for the same reason: a config
    that can't be loaded would otherwise get one at every start.
    """
    target_name = source_filename or CONFIG_FILE_NAME
    source = os.path.join(config_dir, target_name)
    if not os.path.exists(source):
        return None
    if not move:
        existing = _newest_backup_if_same(config_dir, reason, source_filename)
        if existing is not None:
            _LOGGER.warning(
                "%s It is backed up already: %s",
                BACKUP_REASONS.get(reason, ""),
                existing,
            )
            return existing
    stamp = datetime.datetime.now().astimezone().strftime("%Y%m%d-%H%M%S")
    if source_filename:
        stem = os.path.splitext(os.path.basename(source_filename))[0]
        base = os.path.join(config_dir, f"config_backup_{reason}_{stem}_{stamp}")
    else:
        base = os.path.join(config_dir, f"config_backup_{reason}_{stamp}")
    dest = f"{base}.json"
    suffix = 1
    while os.path.exists(dest):
        dest = f"{base}_{suffix}.json"
        suffix += 1
    try:
        if move:
            try:
                os.replace(source, dest)
            except OSError:
                shutil.copyfile(source, dest)
        else:
            shutil.copyfile(source, dest)
        # The backup must outlive a crash during the write that follows it.
        # r+b: Windows can only fsync a writable handle.
        with open(dest, "r+b") as file:
            os.fsync(file.fileno())
        fsync_directory(config_dir)
    except OSError as err:
        # An unreadable config file must not crash startup (safe mode backs it up).
        _LOGGER.error("Could not back up %s: %s", target_name, err)
        return None
    # When backing up config.json, also preserve any split portable domain files
    # in a sibling safety snapshot folder so DELETE/IMPORT/QUARANTINE never lose them.
    if source_filename is None:
        existing_domains = [
            fname
            for fname in ALL_DOMAIN_FILENAMES
            if os.path.isfile(os.path.join(config_dir, fname))
        ]
        if existing_domains:
            dom_dir = os.path.join(
                config_dir, "backups", f"safety_{reason}_{stamp}"
            )
            d_suffix = 1
            while os.path.exists(dom_dir):
                dom_dir = os.path.join(
                    config_dir, "backups", f"safety_{reason}_{stamp}_{d_suffix}"
                )
                d_suffix += 1
            try:
                os.makedirs(dom_dir, exist_ok=True)
                for fname in existing_domains:
                    shutil.copyfile(
                        os.path.join(config_dir, fname),
                        os.path.join(dom_dir, fname),
                    )
            except OSError as err:
                _LOGGER.warning(
                    "Could not back up split domain files to %s: %s",
                    dom_dir,
                    err,
                )
    _LOGGER.warning("%s Backup created: %s", BACKUP_REASONS.get(reason, ""), dest)
    return dest


def _on_loop_thread(loop: asyncio.AbstractEventLoop) -> bool:
    try:
        return asyncio.get_running_loop() is loop
    except RuntimeError:
        return False


class ConfigStore:
    """Owns config.json and portable domain files: load -> migrate -> validate, and atomic saves."""

    def __init__(self, config_dir: str, data: LedFxConfig) -> None:
        self.config_dir = config_dir
        self.data = data
        self.error: str | None = None
        # config.json exists but could not be read at load (OSERROR safe mode).
        self.unreadable = False
        self.quarantined = 0  # records written; load() saves the repaired data
        self.quarantine_failed = False  # a dropped value has no record on disk
        self._blocked_logged = False
        self._save_failure_logged = False
        self._write_lock = threading.Lock()
        self._lock = asyncio.Lock()  # mutate()/replace(); binds a loop on first wait
        self._seq = 0
        self._written_seq = 0
        self._last_written_files: dict[str, str] = {}
        self._loop: asyncio.AbstractEventLoop | None = None
        self._save_handle: asyncio.TimerHandle | None = None

    @property
    def path(self) -> str:
        return os.path.join(self.config_dir, CONFIG_FILE_NAME)

    @property
    def read_only(self) -> bool:
        """True in safe mode: changes are kept in memory but never saved."""
        return self.error is not None

    @classmethod
    def _has_any_domain_file(cls, config_dir: str) -> bool:
        return any(
            os.path.isfile(os.path.join(config_dir, fname))
            for fname in ALL_DOMAIN_FILENAMES
        )

    @classmethod
    def _load_domain_files(
        cls, config_dir: str, raw: dict[str, object], store: "ConfigStore"
    ) -> bool:
        """Overlay existing portable domain JSON files onto raw. Returns False on error."""
        for field_name, filename in DOMAIN_FILES.items():
            fpath = os.path.join(config_dir, filename)
            if not os.path.isfile(fpath):
                continue
            try:
                with open(fpath, encoding="utf-8") as file:
                    parsed = json.load(file)
            except (json.JSONDecodeError, UnicodeDecodeError, ValueError) as err:
                store._enter_safe_mode(
                    "DECODE",
                    f"{filename} is not valid JSON: {err}",
                    source_filename=filename,
                )
                return False
            except OSError as err:
                store.unreadable = True
                store._enter_safe_mode(
                    "OSERROR",
                    f"{filename} could not be read: {err}",
                    source_filename=filename,
                )
                return False
            raw[field_name] = parsed

        dmx_path = os.path.join(config_dir, DMX_FILE_NAME)
        if os.path.isfile(dmx_path):
            try:
                with open(dmx_path, encoding="utf-8") as file:
                    dmx_parsed = json.load(file)
                if not isinstance(dmx_parsed, dict):
                    raise ValueError("top level is not a JSON object")  # noqa: TRY004
            except (json.JSONDecodeError, UnicodeDecodeError, ValueError) as err:
                store._enter_safe_mode(
                    "DECODE",
                    f"{DMX_FILE_NAME} is not valid JSON: {err}",
                    source_filename=DMX_FILE_NAME,
                )
                return False
            except OSError as err:
                store.unreadable = True
                store._enter_safe_mode(
                    "OSERROR",
                    f"{DMX_FILE_NAME} could not be read: {err}",
                    source_filename=DMX_FILE_NAME,
                )
                return False
            existing_dmx = raw.get("dmx")
            merged_dmx: dict[str, object] = (
                dict(existing_dmx) if isinstance(existing_dmx, dict) else {}
            )
            for key in DMX_PORTABLE_KEYS:
                if key in dmx_parsed:
                    merged_dmx[key] = dmx_parsed[key]
            raw["dmx"] = merged_dmx

        setups_path = os.path.join(config_dir, SETUPS_FILE_NAME)
        if os.path.isfile(setups_path):
            try:
                with open(setups_path, encoding="utf-8") as file:
                    setups_parsed = json.load(file)
                if not isinstance(setups_parsed, dict):
                    raise ValueError("top level is not a JSON object")  # noqa: TRY004
            except (json.JSONDecodeError, UnicodeDecodeError, ValueError) as err:
                store._enter_safe_mode(
                    "DECODE",
                    f"{SETUPS_FILE_NAME} is not valid JSON: {err}",
                    source_filename=SETUPS_FILE_NAME,
                )
                return False
            except OSError as err:
                store.unreadable = True
                store._enter_safe_mode(
                    "OSERROR",
                    f"{SETUPS_FILE_NAME} could not be read: {err}",
                    source_filename=SETUPS_FILE_NAME,
                )
                return False
            for key in SETUPS_PORTABLE_KEYS:
                if key in setups_parsed:
                    raw[key] = setups_parsed[key]

        return True

    # ---- loading -------------------------------------------------------
    @classmethod
    def load(
        cls, config_dir: str, *, save_on_repair: bool = True
    ) -> "ConfigStore":
        os.makedirs(config_dir, exist_ok=True)
        store = cls(config_dir, LedFxConfig())
        had_config_json = os.path.isfile(store.path)
        if not had_config_json and not cls._has_any_domain_file(config_dir):
            if save_on_repair:
                store.save_now()
            return store

        raw: dict[str, object] = {}
        version = CURRENT_SCHEMA_VERSION
        migrated = False
        backup_failed = False

        if had_config_json:
            try:
                with open(store.path, encoding="utf-8") as file:
                    loaded = json.load(file)
                if not isinstance(loaded, dict):
                    raise ValueError("top level is not a JSON object")  # noqa: TRY004
                raw = loaded
            except (json.JSONDecodeError, UnicodeDecodeError, ValueError) as err:
                store._enter_safe_mode(
                    "DECODE", f"config.json is not valid JSON: {err}"
                )
                return store
            except OSError as err:
                store.unreadable = True
                store._enter_safe_mode(
                    "OSERROR", f"config.json could not be read: {err}"
                )
                return store

            version = schema_version_of(raw)
            if version > CURRENT_SCHEMA_VERSION:
                backup_failed = (
                    save_on_repair and store.backup("DOWNGRADE") is None
                )
            elif version < CURRENT_SCHEMA_VERSION:
                backup_failed = (
                    save_on_repair and store.backup("VERSION") is None
                )
                try:
                    raw = run_migrations(raw, version)
                except Exception as err:  # nothing may reach disk after a failed migration
                    _LOGGER.exception("Config migration failed.")
                    store._enter_safe_mode(
                        None, f"config.json could not be migrated: {err}"
                    )
                    return store
                migrated = True
            if backup_failed:
                # Keep the data in memory, but never overwrite the only copy.
                store.error = (
                    "config.json could not be backed up before upgrading; "
                    "changes will not be saved"
                )
                _LOGGER.error(store.error)
            # Also after a downgrade and re-upgrade: old builds write hosts back but keep
            # schema_version 2, so the v2 step alone would not strip it.
            strip_envelope(raw)

        dmx_raw = raw.get("dmx")
        has_inline_split = (
            any(k in raw for k in DOMAIN_FILES)
            or any(k in raw for k in SETUPS_PORTABLE_KEYS)
            or (
                isinstance(dmx_raw, dict)
                and any(k in dmx_raw for k in DMX_PORTABLE_KEYS)
            )
        )

        if not cls._load_domain_files(config_dir, raw, store):
            return store

        config = lenient_validate(
            LedFxConfig,
            raw,
            "",
            store.quarantine if save_on_repair else None,
        )
        if config is None:
            store._enter_safe_mode(None, "config.json is not a LedFx config")
            return store
        store.data = config
        # No VERSION/DOWNGRADE backup was taken, and the rewrite below drops the
        # invalid entries; keep the original file first. That includes values
        # whose quarantine record could not be written: the file is then their
        # only copy.
        dropped = store.quarantined or store.quarantine_failed
        if (
            save_on_repair
            and dropped
            and had_config_json
            and version == CURRENT_SCHEMA_VERSION
            and store.backup("QUARANTINE") is None
        ):
            store.error = (
                "config.json could not be backed up before removing invalid "
                "entries; changes will not be saved"
            )
            _LOGGER.error(store.error)
        if save_on_repair and (
            migrated or dropped or has_inline_split or not had_config_json
        ):
            store.save_now()  # persist split/migrated/repaired files
        return store

    def cancel_pending_saves(self, clear_cache: bool = True) -> None:
        """Cancel any scheduled debounced save and invalidate write cache under _write_lock."""
        with self._write_lock:
            if self._save_handle is not None:
                self._save_handle.cancel()
                self._save_handle = None
            self._seq += 1
            self._written_seq = self._seq
            if clear_cache:
                self._last_written_files.clear()

    def _enter_safe_mode(
        self,
        reason: str | None,
        message: str,
        source_filename: str | None = None,
    ) -> None:
        if reason is not None:
            self.backup(reason, source_filename=source_filename)
        self.data = LedFxConfig()
        self.error = message
        _LOGGER.error(
            "%s LedFx is running on default settings and will not save until "
            "a config is imported or the config is reset.",
            message,
        )

    # ---- side files ----------------------------------------------------
    def backup(
        self, reason: str, source_filename: str | None = None
    ) -> str | None:
        if source_filename is not None:
            return backup_config_file(
                self.config_dir, reason, source_filename=source_filename
            )
        return backup_config_file(self.config_dir, reason)

    def quarantine(self, path: str, value: object, errors: list[str]) -> None:
        _LOGGER.warning("Quarantined invalid config at %s: %s", path, "; ".join(errors))
        record = {
            "time": datetime.datetime.now().astimezone().isoformat(),
            "path": path,
            "value": value,
            "errors": errors,
        }
        try:
            with open(
                os.path.join(self.config_dir, QUARANTINE_FILE_NAME),
                "a",
                encoding="utf-8",
            ) as file:
                file.write(json.dumps(record, ensure_ascii=False, default=repr) + "\n")
        except OSError as err:
            self.quarantine_failed = True
            _LOGGER.error("Could not write quarantine record: %s", err)
            return
        self.quarantined += 1

    # ---- saving --------------------------------------------------------
    def serialise(self) -> str:
        """Serialise the complete merged configuration as a single JSON string."""
        view = self.data.model_dump(mode="json")
        view["schema_version"] = CURRENT_SCHEMA_VERSION
        view["configuration_version"] = LEGACY_CONFIGURATION_VERSION
        return json.dumps(view, ensure_ascii=False, sort_keys=True, indent=4)

    def serialise_files(self) -> dict[str, str]:
        """Serialise into machine-local config.json plus portable domain files."""
        view = self.data.model_dump(mode="json")
        files: dict[str, str] = {}

        for field_name, filename in DOMAIN_FILES.items():
            domain_val = view.pop(field_name, None)
            files[filename] = json.dumps(
                domain_val, ensure_ascii=False, sort_keys=True, indent=4
            )

        dmx_val = view.get("dmx")
        if isinstance(dmx_val, dict):
            dmx_portable: dict[str, object] = {}
            dmx_local: dict[str, object] = {}
            for k, v in dmx_val.items():
                if k in DMX_PORTABLE_KEYS:
                    dmx_portable[k] = v
                else:
                    dmx_local[k] = v
            view["dmx"] = dmx_local
            files[DMX_FILE_NAME] = json.dumps(
                dmx_portable, ensure_ascii=False, sort_keys=True, indent=4
            )

        setups_portable: dict[str, object] = {}
        for key in SETUPS_PORTABLE_KEYS:
            setups_portable[key] = view.pop(key, {})
        files[SETUPS_FILE_NAME] = json.dumps(
            setups_portable, ensure_ascii=False, sort_keys=True, indent=4
        )

        view["schema_version"] = CURRENT_SCHEMA_VERSION
        view["configuration_version"] = LEGACY_CONFIGURATION_VERSION
        files[CONFIG_FILE_NAME] = json.dumps(
            view, ensure_ascii=False, sort_keys=True, indent=4
        )
        return files

    def _blocked(self) -> bool:
        if self.error is None:
            return False
        if not self._blocked_logged:
            self._blocked_logged = True
            _LOGGER.error("Config change not saved: %s", self.error)
        return True

    def _next_text(self) -> tuple[int, dict[str, str]]:
        self._seq += 1
        return self._seq, self.serialise_files()

    def _write_atomic(self, target_path: str, text: str) -> None:
        base = os.path.basename(target_path)
        fd, tmp = tempfile.mkstemp(
            dir=self.config_dir, prefix=f".{base}.", suffix=".tmp"
        )
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as file:
                file.write(text)
                file.flush()
                os.fsync(file.fileno())
            # mkstemp creates 0600; keep the existing mode (or the usual 0644),
            # plus owner read, so replacing an unreadable file fixes it.
            if os.path.exists(target_path):
                mode = stat.S_IMODE(os.stat(target_path).st_mode) | stat.S_IRUSR
                os.chmod(tmp, mode)
            else:
                os.chmod(tmp, 0o644)
            os.replace(tmp, target_path)
        except BaseException:
            with contextlib.suppress(OSError):
                os.unlink(tmp)
            raise

    def _write(self, seq: int, payload: str | dict[str, str]) -> None:
        """Atomically replace changed config files; skip writes older than one done."""
        files = {CONFIG_FILE_NAME: payload} if isinstance(payload, str) else payload
        with self._write_lock:
            if seq < self._written_seq:
                return
            wrote_any = False
            for filename, text in files.items():
                target = os.path.join(self.config_dir, filename)
                if (
                    filename != CONFIG_FILE_NAME
                    and self._last_written_files.get(filename) == text
                    and os.path.exists(target)
                ):
                    continue
                self._write_atomic(target, text)
                self._last_written_files[filename] = text
                wrote_any = True
            if wrote_any:
                # Persist the renames themselves; a failure here doesn't undo the write.
                fsync_directory(self.config_dir)
            self._written_seq = seq
            self._save_failure_logged = False

    def save_now(self) -> bool:
        """Write synchronously. Returns False if blocked by safe mode or on error."""
        if self._blocked():
            return False
        self._cancel_pending()
        try:
            self._write(*self._next_text())
        except (OSError, TypeError, ValueError) as err:
            self._log_save_failure(err)
            return False
        return True

    def _cancel_pending(self) -> None:
        if self._save_handle is not None:
            self._save_handle.cancel()
            self._save_handle = None

    # ---- loop integration ------------------------------------------------
    def attach_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        self._loop = loop

    def request_save(self) -> None:
        """Schedule a debounced save. Safe to call from any thread."""
        if self._blocked():
            return
        loop = self._loop
        if loop is None or not loop.is_running():
            self.save_now()
            return
        if not _on_loop_thread(loop):
            loop.call_soon_threadsafe(self.request_save)
            return
        self._cancel_pending()
        self._save_handle = loop.call_later(SAVE_DELAY_SECONDS, self._save_later)

    def _save_later(self) -> None:
        self._save_handle = None
        if self._blocked() or self._loop is None:
            return
        try:
            seq, text = self._next_text()  # serialise on the loop: data is consistent
        except (TypeError, ValueError) as err:
            self._log_save_failure(err)
            return
        future = self._loop.run_in_executor(None, self._write, seq, text)
        future.add_done_callback(self._log_write_failure)

    def _log_write_failure(self, future: "asyncio.Future[None]") -> None:
        if not future.cancelled() and future.exception() is not None:
            self._log_save_failure(future.exception())

    def _log_save_failure(self, err: BaseException | None) -> None:
        # A read-only config dir fails every save; log it once at error, then
        # at debug until a save succeeds.
        level = logging.DEBUG if self._save_failure_logged else logging.ERROR
        self._save_failure_logged = True
        _LOGGER.log(level, "Failed to save config.json: %s", err)

    async def flush(self) -> bool:
        """Write any pending change now and wait for it. False if blocked or failed."""
        if self._blocked():
            return False
        self._cancel_pending()
        loop = asyncio.get_running_loop()
        try:
            seq, text = self._next_text()
            await loop.run_in_executor(None, self._write, seq, text)
        except (OSError, TypeError, ValueError) as err:
            self._log_save_failure(err)
            return False
        return True

    def flush_sync(self) -> None:
        """Shutdown path: cancel the timer and write synchronously."""
        self.save_now()

    async def replace(self, data: LedFxConfig) -> bool:
        """Swap in a whole new config (import/reset), leave safe mode, write now.

        On a failed write the previous data and safe-mode state are restored,
        so memory never holds a config that is not on disk. Returns success.
        Never call inside mutate(): the lock is not re-entrant.
        """
        async with self._lock:
            previous = (self.data, self.error, self._blocked_logged)
            self.data = data
            self.error = None
            self._blocked_logged = False
            if await self.flush():
                return True
            self.data, self.error, self._blocked_logged = previous
            return False

    @contextlib.asynccontextmanager
    async def mutate(self) -> AsyncIterator[LedFxConfig]:
        """For changes that await between read and write; saves on clean exit."""
        async with self._lock:
            yield self.data
        self.request_save()

    # ---- lookups ---------------------------------------------------------
    def device_entry(self, id: str) -> DeviceEntry | None:
        return next((e for e in self.data.devices if e.id == id), None)

    def virtual_entry(self, id: str) -> VirtualEntry | None:
        # ponytail: linear scan; index by id if virtual counts reach the thousands
        return next((e for e in self.data.virtuals if e.id == id), None)
