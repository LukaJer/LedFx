import asyncio
import logging
import os
import re
import ssl
import sys
from collections.abc import Awaitable, Callable
from pathlib import Path

from aiohttp import web

import ledfx_frontend
from ledfx.api import RestApi
from ledfx.api.origin_policy import origin_middleware
from ledfx.api.v2 import mount_v2

try:
    base_path = sys._MEIPASS
except BaseException:  # noqa: BLE001
    base_path = os.path.abspath(".")

_LOGGER = logging.getLogger(__name__)

_NO_CACHE_HEADERS = {
    "Cache-Control": "no-store, no-cache, must-revalidate",
    "Pragma": "no-cache",
}


def _resolve_control_path(*parts: str) -> Path:
    """Locate DJ controller assets across source checkouts, wheel installs, and frozen builds."""
    candidates = (
        Path(__file__).resolve().parent.parent.joinpath(*parts),
        Path(base_path).joinpath(*parts),
        Path(__file__).resolve().parent.joinpath(*parts),
    )
    for candidate in candidates:
        if candidate.exists():
            return candidate
    return candidates[0]


@web.middleware
async def control_no_cache_middleware(
    request: web.Request,
    handler: Callable[[web.Request], Awaitable[web.StreamResponse]],
) -> web.StreamResponse:
    """Prevent stale browser caching for the DJ controller HTML and assets."""
    path = request.path
    is_control = path in ("/control", "/dj") or path.startswith("/ledfx_control/")
    try:
        response = await handler(request)
    except web.HTTPException as exc:
        if is_control:
            exc.headers.update(_NO_CACHE_HEADERS)
        raise
    if is_control:
        response.headers.update(_NO_CACHE_HEADERS)
    return response


_CONTROL_ASSET_RE = re.compile(
    r'(ledfx_control/[A-Za-z0-9._-]+\.(?:js|css))(?:\?v=[^"\'\s]*)?'
)


def _bust_control_asset_urls(html: str, control_dir: Path) -> str:
    """Stamp served /control asset URLs with each file's mtime for zero-stale loads."""
    if not control_dir.is_dir():
        return html

    def _replace(match: re.Match[str]) -> str:
        rel = match.group(1)
        fname = rel.split("/", 1)[1]
        asset_path = control_dir / fname
        try:
            ver = int(asset_path.stat().st_mtime)
        except OSError:
            return match.group(0)
        return f"{rel}?v={ver}"

    return _CONTROL_ASSET_RE.sub(_replace, html)


class HttpServer:
    def __init__(self, ledfx, host, port, port_s):
        """Initialize the HTTP server"""

        self.app = web.Application(
            client_max_size=5 * 1024 * 1024,  # 5 MB
            middlewares=[origin_middleware(ledfx), control_no_cache_middleware],
        )
        self.api = RestApi(ledfx)

        self.register_routes()

        self._ledfx = ledfx
        self.host = host
        self.port = port
        self.port_s = port_s
        self.runner: web.AppRunner | None = None

    def register_routes(self):
        self.api.register_routes(self.app)
        self.app.router.add_static(
            "/favicon",
            path=ledfx_frontend.where() + "/favicon",
            name="favicon",
        )
        self.app.router.add_route("get", "/manifest.json", self.manifest)
        self.app.router.add_route("get", "/frontend_config.json", self.frontend_config)
        self.app.router.add_route("get", "/serviceWorker.js", self.service_worker)
        self.app.router.add_route("get", "/service-worker.js", self.service_worker_b)
        self.app.router.add_route("get", "/callback/", self.index)
        self.app.router.add_route("get", "/", self.index)

        self.app.router.add_static(
            "/static",
            path=ledfx_frontend.where() + "/static",
            name="static",
        )
        self.app.router.add_static(
            "/modules",
            path=ledfx_frontend.where() + "/modules",
            name="modules",
        )
        self.app.router.add_static(
            "/fonts",
            path=ledfx_frontend.where() + "/fonts",
            name="fonts",
        )
        self.app.router.add_route("get", "/fonts.css", self.fonts_css)
        self.app.router.add_route("get", "/control", self.dj_control)
        self.app.router.add_route("get", "/dj", self.dj_control)
        control_dir = _resolve_control_path("ledfx_control")
        if control_dir.is_dir():
            self.app.router.add_static(
                "/ledfx_control",
                path=str(control_dir),
                name="ledfx_control",
            )

    async def dj_control(self, request: web.Request) -> web.StreamResponse:
        path = _resolve_control_path("ledfx-control.html")
        if not path.is_file():
            return web.Response(status=404, text="ledfx-control.html not found")
        html = await asyncio.to_thread(path.read_text, encoding="utf-8")
        control_dir = _resolve_control_path("ledfx_control")
        html = await asyncio.to_thread(_bust_control_asset_urls, html, control_dir)
        return web.Response(
            text=html,
            content_type="text/html",
            headers=_NO_CACHE_HEADERS,
        )

    async def fonts_css(self, response):
        return web.FileResponse(path=ledfx_frontend.where() + "/fonts.css", status=200)

    async def index(self, response):
        return web.FileResponse(path=ledfx_frontend.where() + "/index.html", status=200)

    async def frontend_config(self, response):
        return web.FileResponse(
            path=ledfx_frontend.where() + "/frontend_config.json", status=200
        )

    async def manifest(self, response):
        return web.FileResponse(
            path=ledfx_frontend.where() + "/manifest.json", status=200
        )

    async def service_worker(self, response):
        return web.FileResponse(
            path=ledfx_frontend.where() + "/serviceWorker.js", status=200
        )

    async def service_worker_b(self, response):
        return web.FileResponse(
            path=ledfx_frontend.where() + "/service-worker.js", status=200
        )

    async def start(self, ssl_certs=None):
        # v2 binds its routes here, not in __init__: the plugin registries
        # load after this server is built (core.py), and the app freezes in
        # AppRunner.setup().
        mount_v2(self.app, self._ledfx)
        self.runner = web.AppRunner(self.app)
        await self.runner.setup()

        try:
            await self.start_tcpsite()
            if ssl_certs:
                ssl_context = ssl.create_default_context(ssl.Purpose.CLIENT_AUTH)
                ssl_context.load_cert_chain(*ssl_certs)
                await self.start_tcpsite(ssl_context)
        except OSError as error:
            await self.handle_start_error(error)
            raise

    async def start_tcpsite(self, ssl_context=None):
        port = self.port_s if ssl_context else self.port
        site = web.TCPSite(self.runner, self.host, port, ssl_context=ssl_context)
        await site.start()
        self.base_url = ("http{}://{}:{}").format(
            "s" if ssl_context else "", self.host, port
        )
        if self.host == "0.0.0.0":
            self.base_url = ("http{}://localhost:{}").format(
                "s" if ssl_context else "", port
            )
        _LOGGER.info("Started webinterface at %s", self.base_url)

    async def handle_start_error(self, error):
        _LOGGER.error(
            "Shutting down - Failed to create HTTP server at port %d: %s.",
            self.port,
            error,
        )
        _LOGGER.error("Is LedFx Already Running? If not, try a different port.")
        if self._ledfx.icon is not None and self._ledfx.icon.HAS_NOTIFICATION:
            self._ledfx.icon.notify(
                f"Failed to start: something is running on port {self.port}\nIs LedFx already running?"
            )
        await asyncio.sleep(2)

    async def stop(self):
        runner = getattr(self, "runner", None)
        if runner is not None:
            await runner.cleanup()
            self.runner = None
        else:
            await self.app.shutdown()
            await self.app.cleanup()
