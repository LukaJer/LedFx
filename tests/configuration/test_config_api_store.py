"""POST/DELETE /api/config against a real ConfigStore on disk."""

import json
import os
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock

import pytest
from aiohttp import web

from ledfx.api.config import ConfigEndpoint
from ledfx.configuration.migrations import CURRENT_SCHEMA_VERSION
from ledfx.configuration.store import ConfigStore

LEGACY = os.path.join(os.path.dirname(__file__), "legacy", "v2_3_5_equalizer.json")


def _disk(tmp_path: Path) -> dict[str, object]:
    return json.loads((tmp_path / "config.json").read_text())


def _backups(tmp_path: Path, reason: str) -> list[Path]:
    return sorted(tmp_path.glob(f"config_backup_{reason}_*.json"))


def _setup(tmp_path: Path) -> tuple[ConfigEndpoint, ConfigStore, MagicMock]:
    store = ConfigStore.load(str(tmp_path))
    store.data.port = 1234  # marks the pre-request config
    assert store.save_now()
    core = MagicMock()
    core.config_store = store
    return ConfigEndpoint(core), store, core


def _legacy_body() -> dict[str, object]:
    with open(LEGACY, encoding="utf-8") as file:
        return json.load(file)


async def _call(endpoint: ConfigEndpoint, method: str) -> web.Response:
    if method == "delete":
        return await endpoint.delete()
    request = MagicMock()
    request.json = AsyncMock(return_value=_legacy_body())
    return await endpoint.post(request)


async def test_delete_backs_up_writes_defaults_and_leaves_safe_mode(
    tmp_path: Path,
) -> None:
    (tmp_path / "config.json").write_text("{bad")
    store = ConfigStore.load(str(tmp_path))
    assert store.error
    core = MagicMock()
    core.config_store = store

    response = await ConfigEndpoint(core).delete()

    assert response.status == 200
    backups = _backups(tmp_path, "DELETE")
    assert len(backups) == 1 and backups[0].read_text() == "{bad"
    data = _disk(tmp_path)
    assert data["schema_version"] == CURRENT_SCHEMA_VERSION
    assert data["port"] == 8888
    assert store.error is None
    core.loop.call_soon_threadsafe.assert_called_once_with(core.stop, 4)


async def test_delete_without_config_file_goes_ahead(tmp_path: Path) -> None:
    endpoint, _store, _core = _setup(tmp_path)
    (tmp_path / "config.json").unlink()
    response = await endpoint.delete()
    assert response.status == 200
    assert _disk(tmp_path)["port"] == 8888
    assert not _backups(tmp_path, "DELETE")


async def test_post_migrates_legacy_import_backs_up_and_writes(
    tmp_path: Path,
) -> None:
    endpoint, store, core = _setup(tmp_path)

    response = await _call(endpoint, "post")

    assert response.status == 200
    backups = _backups(tmp_path, "IMPORT")
    assert len(backups) == 1 and json.loads(backups[0].read_text())["port"] == 1234
    data = _disk(tmp_path)
    assert data["schema_version"] == CURRENT_SCHEMA_VERSION
    assert "virtuals" not in data
    virtuals = json.loads((tmp_path / "virtuals.json").read_text())
    assert isinstance(virtuals, list)
    # legacy_to_v1 inverts equalizer2d flip_vertical for 2.3.5 files
    assert virtuals[0]["effect"]["config"]["flip_vertical"] is True
    assert json.loads(store.serialise())["virtuals"] == virtuals
    core.loop.call_soon_threadsafe.assert_called_once_with(core.stop, 4)


@pytest.mark.parametrize("method", ["delete", "post"])
async def test_aborts_when_backup_fails(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, method: str
) -> None:
    endpoint, store, core = _setup(tmp_path)

    def no_backup(reason: str) -> None:
        return None

    monkeypatch.setattr(store, "backup", no_backup)

    response = await _call(endpoint, method)

    assert response.status == 500
    assert _disk(tmp_path)["port"] == 1234
    assert store.data.port == 1234
    core.loop.call_soon_threadsafe.assert_not_called()


@pytest.mark.parametrize("method", ["delete", "post"])
async def test_aborts_and_keeps_config_when_write_fails(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, method: str
) -> None:
    endpoint, store, core = _setup(tmp_path)

    def failing_write(seq: int, text: str) -> None:
        raise OSError("disk full")

    monkeypatch.setattr(store, "_write", failing_write)

    response = await _call(endpoint, method)

    assert response.status == 500
    assert response.text is not None and "success" not in response.text
    assert _disk(tmp_path)["port"] == 1234
    assert store.data.port == 1234  # replace() rolled back
    assert store.error is None
    core.loop.call_soon_threadsafe.assert_not_called()


@pytest.mark.skipif(
    os.name == "nt" or (hasattr(os, "geteuid") and os.geteuid() == 0),
    reason="needs POSIX permissions and a non-root user",
)
@pytest.mark.parametrize("method", ["delete", "post"])
async def test_unreadable_config_can_be_reset_or_imported(
    tmp_path: Path, method: str
) -> None:
    path = tmp_path / "config.json"
    path.write_text("{}")
    path.chmod(0)
    try:
        store = ConfigStore.load(str(tmp_path))
        assert store.error
        core = MagicMock()
        core.config_store = store

        response = await _call(ConfigEndpoint(core), method)
        readable = os.access(path, os.R_OK)
    finally:
        path.chmod(0o644)

    assert response.status == 200
    assert readable  # the new file must not inherit the unreadable mode
    assert _disk(tmp_path)["schema_version"] == CURRENT_SCHEMA_VERSION
    assert store.error is None
    core.loop.call_soon_threadsafe.assert_called_once_with(core.stop, 4)


async def test_backup_create_and_restore_preserves_split_domains(
    tmp_path: Path,
) -> None:
    endpoint, store, core = _setup(tmp_path)
    empty_virtuals: dict[str, object] = {}
    core.virtuals = empty_virtuals
    store.data.live_settings.smokePower = 66
    store.data.dmx.com_port = "/dev/ttyUSB9"
    assert store.save_now()

    req_create = MagicMock()
    req_create.json = AsyncMock(
        return_value={"action": "backup_create", "label": "pre_edit"}
    )
    resp_create = await endpoint.post(req_create)
    assert resp_create.status == 200
    created_body = json.loads(resp_create.text or "{}")
    fname = created_body["filename"]
    snapshot = json.loads((tmp_path / "backups" / fname).read_text())
    assert snapshot["live_settings"]["smokePower"] == 66
    assert snapshot["dmx"]["com_port"] == "/dev/ttyUSB9"

    # Mutate live state and save
    store.data.live_settings.smokePower = 99
    assert store.save_now()
    assert json.loads((tmp_path / "live_settings.json").read_text())["smokePower"] == 99

    # Restore snapshot -> split domain files and in-memory state both revert
    req_restore = MagicMock()
    req_restore.json = AsyncMock(
        return_value={"action": "backup_restore", "filename": fname}
    )
    resp_restore = await endpoint.post(req_restore)
    assert resp_restore.status == 200
    assert store.data.live_settings.smokePower == 66
    assert json.loads((tmp_path / "live_settings.json").read_text())["smokePower"] == 66


async def test_config_files_list_reload_download_and_import(tmp_path: Path) -> None:
    endpoint, store, core = _setup(tmp_path)
    empty_virtuals: dict[str, object] = {}
    core.virtuals = empty_virtuals

    # files_list returns all 9 files (8 portable + 1 local)
    req_list = MagicMock()
    req_list.json = AsyncMock(return_value={"action": "files_list"})
    resp_list = await endpoint.post(req_list)
    assert resp_list.status == 200
    body_list = json.loads(resp_list.text or "{}")
    names = [f["filename"] for f in body_list["files"]]
    assert "config.json" in names and "scenes.json" in names and "dmx.json" in names
    assert len(names) == 9

    # file_import into live_settings.json updates store and disk without restart
    req_imp = MagicMock()
    req_imp.json = AsyncMock(
        return_value={
            "action": "file_import",
            "filename": "live_settings.json",
            "data": {"smokePower": 42, "strobeRate": 180},
        }
    )
    resp_imp = await endpoint.post(req_imp)
    assert resp_imp.status == 200
    assert store.data.live_settings.smokePower == 42
    assert json.loads((tmp_path / "live_settings.json").read_text())["smokePower"] == 42

    # file_download returns JSON content for single file and full snapshot
    req_dl = MagicMock()
    req_dl.json = AsyncMock(
        return_value={"action": "file_download", "filename": "live_settings.json"}
    )
    resp_dl = await endpoint.post(req_dl)
    assert resp_dl.status == 200
    dl_body = json.loads(resp_dl.text or "{}")
    assert json.loads(dl_body["content"])["smokePower"] == 42

    # Edit live_settings.json on disk and hot-reload just that file
    (tmp_path / "live_settings.json").write_text(
        json.dumps({"smokePower": 77}), encoding="utf-8"
    )
    req_rel = MagicMock()
    req_rel.json = AsyncMock(
        return_value={"action": "file_reload", "filename": "live_settings.json"}
    )
    resp_rel = await endpoint.post(req_rel)
    assert resp_rel.status == 200
    assert store.data.live_settings.smokePower == 77
