import logging
import os
from functools import lru_cache
from pathlib import Path

from aiohttp import web

from ledfx.api import RestEndpoint
from ledfx.consts import PROJECT_VERSION
from ledfx.sendspin import SENDSPIN_AVAILABLE

_LOGGER = logging.getLogger(__name__)


@lru_cache(maxsize=1)
def _get_short_git_sha() -> str:
    """Resolve the short git commit hash without spawning a subprocess."""
    env_sha = os.getenv("GITHUB_SHA", "").strip()
    if env_sha and env_sha.lower() != "unknown":
        return env_sha[:7]
    try:
        root = Path(__file__).resolve().parents[2]
        git_entry = root / ".git"
        if git_entry.is_file():
            first_line = git_entry.read_text(encoding="utf-8").strip()
            if first_line.startswith("gitdir:"):
                git_dir = Path(first_line.split(":", 1)[1].strip())
                if not git_dir.is_absolute():
                    git_dir = (root / git_dir).resolve()
            else:
                return ""
        elif git_entry.is_dir():
            git_dir = git_entry
        else:
            return ""
        head_text = (git_dir / "HEAD").read_text(encoding="utf-8").strip()
        if not head_text.startswith("ref:"):
            return head_text[:7]
        ref_name = head_text.split(":", 1)[1].strip()
        ref_path = git_dir / ref_name
        if ref_path.is_file():
            return ref_path.read_text(encoding="utf-8").strip()[:7]
        packed = git_dir / "packed-refs"
        if packed.is_file():
            for line in packed.read_text(encoding="utf-8").splitlines():
                if not line or line.startswith(("#", "^")):
                    continue
                parts = line.split(" ", 1)
                if len(parts) == 2 and parts[1].strip() == ref_name:
                    return parts[0].strip()[:7]
    except OSError:
        return ""
    return ""


class InfoEndpoint(RestEndpoint):
    ENDPOINT_PATH = "/api/info"

    async def get(self) -> web.Response:
        """
        Get information about the LedFx Controller.

        Returns:
            web.Response: The response containing the controller information.
        """
        silence_scene = getattr(self._ledfx, "silence_scene", None)
        response = {
            "url": self._ledfx.http.base_url,
            "name": "LedFx Controller",
            "version": PROJECT_VERSION,
            "git_sha": _get_short_git_sha(),
            "github_sha": os.getenv("GITHUB_SHA", "unknown"),
            "is_release": os.getenv("IS_RELEASE", "false").lower(),
            "developer_mode": self._ledfx.config.dev_mode,
            "config_error": self._ledfx.config_store.error,
            "features": {
                "sendspin": SENDSPIN_AVAILABLE,
            },
            "silence_scene": silence_scene.status()
            if silence_scene is not None
            else None,
        }
        return await self.bare_request_success(response)
