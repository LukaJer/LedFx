import asyncio
import gc
import logging
import os
import signal
import sys
import threading
import time
import uuid
import warnings
import webbrowser
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from types import FrameType
from typing import ClassVar

import numpy as np
import pybase64
from audio_hotplug import create_monitor

from ledfx.configuration.models import LedFxConfig
from ledfx.configuration.paths import (
    VISUALISATION_CONFIG_KEYS,
    Transmission,
    get_ssl_certs,
)
from ledfx.configuration.store import ConfigStore, backup_config_file
from ledfx.consts import PROJECT_VERSION
from ledfx.devices import Devices
from ledfx.effects import Effects
from ledfx.effects.audio import AudioAnalysisSource, AudioInputSource
from ledfx.errors import SafeMode
from ledfx.events import (
    AudioDeviceListChangedEvent,
    Event,
    Events,
    LedFxShutdownEvent,
    VirtualUpdateEvent,
    VisualisationUpdateEvent,
)
from ledfx.http_manager import HttpServer
from ledfx.integrations import Integrations
from ledfx.mdns_manager import ZeroConfRunner
from ledfx.name_lookup import LedFxLoop, lookups_given_up
from ledfx.nowplaying import NowPlayingService
from ledfx.nowplaying.providers.mpris import MPRISNowPlayingProvider
from ledfx.nowplaying.providers.smtc import SMTCNowPlayingProvider
from ledfx.pipewire_watch import PipeWireWatch, pipewire_socket
from ledfx.playlists import PlaylistManager
from ledfx.scenes import Scenes
from ledfx.sendspin.config import eager_start as sendspin_eager_start
from ledfx.silence_scene import SilenceSceneController, StartupRecoveryOutcome
from ledfx.utils import (
    RollingQueueHandler,
    UpdateChecker,
    async_fire_and_forget,
    build_user_collections,
    currently_frozen,
    get_sorted_physical_ips,
    init_image_cache,
    pixels_boost,
    resize_pixels,
    shape_to_fit_len,
)
from ledfx.virtuals import Virtuals

_LOGGER = logging.getLogger(__name__)

if currently_frozen():
    warnings.filterwarnings("ignore")


def freeze_what_stays() -> None:
    """Take everything there is now out of the garbage collector's sight.

    A full collection looks at every object it knows, and no thread runs
    meanwhile. The modules, schemas and settings of a started LedFx are
    hundreds of thousands of objects that stay until it stops: looking at
    them stopped the lights for up to 180 ms, again and again.

    An in-place restart leaves the LedFx before it, frozen, as garbage. So
    this first makes everything collectable again, and collects.
    """
    gc.unfreeze()
    gc.collect()
    gc.freeze()


class LedFxCore:
    EXIT_CODES: ClassVar[dict[int, str]] = {
        1: "LedFx encountered an error - Shutting down.",
        2: "Keyboard interrupt - Shutting down.",
        3: "Shutdown request via API - Shutting down.",
        4: "Restart request via API - Restarting.",
        5: "Shutdown request via CI testing flag - Shutting down.",
        6: "Termination signal (SIGTERM) - Shutting down.",
    }
    # Set once async_stop starts, so a second stop request is ignored.
    _stopping = False

    def __init__(
        self,
        config_dir,
        host=None,
        port=None,
        port_s=None,
        icon=None,
        ci_testing=False,
        clear_config=False,
        clear_effects=False,
        offline_mode=False,
    ):

        self.audio: AudioAnalysisSource | None = None
        self.silence_scene: SilenceSceneController | None = None
        self.icon = icon
        self.config_dir = config_dir

        if clear_config:
            _LOGGER.warning("Clearing LedFx config.")
            backup_config_file(config_dir, "DELETE", move=True)

        self.config_store = ConfigStore.load(config_dir)
        if not self.config.instance_id:
            self.config.instance_id = str(uuid.uuid4())
        self.hosts = get_sorted_physical_ips()
        if clear_effects:
            _LOGGER.warning("Clearing active effects.")
            for virtual in self.config.virtuals:
                virtual.effect = None
        self.host = host if host else self.config.host
        self.port = port if port else self.config.port
        self.port_s = port_s if port_s else self.config.port_s
        self.ci_testing = ci_testing
        self.offline_mode = offline_mode

        self.loop: asyncio.AbstractEventLoop = LedFxLoop()
        _LOGGER.info("Using standard asyncio loop")

        self.thread_executor = ThreadPoolExecutor()
        self.loop.set_default_executor(self.thread_executor)
        self.loop.set_exception_handler(self.loop_exception_handler)
        asyncio.set_event_loop(self.loop)
        self.config_store.attach_loop(self.loop)

        # Audio device monitor will be started after loop is running
        self.audio_device_monitor = None
        self._pipewire_watch: PipeWireWatch | None = None
        self._mpris_now_playing = None
        self._smtc_now_playing = None

        if self.config.debug_asyncio:
            self.loop.set_debug(True)

        if self.icon:
            self.setup_icon_menu()

        self.setup_logqueue()
        self.events = Events(self)
        self.setup_visualisation_events()
        self.events.add_listener(
            self.handle_base_configuration_update, Event.BASE_CONFIG_UPDATE
        )
        self.http = HttpServer(
            ledfx=self, host=self.host, port=self.port, port_s=self.port_s
        )

        self.exit_code = None
        self._stopping = False
        self._stop_task: asyncio.Task[int] | None = None
        self._logqueue_handler: RollingQueueHandler | None = None

    @property
    def config(self) -> LedFxConfig:
        """The live configuration (owned by config_store)."""
        return self.config_store.data

    def handle_base_configuration_update(self, event):
        """
        Handles the update of the base configuration where there are specific things that need to be done.

        Currently handles visualisation configuration (requires new event listeners)
        and sendspin_always_on runtime updates (via centralized reconcile logic).

        Args:
            event (Event): The event that triggered the update - this will always be a BaseConfigUpdateEvent.
        """
        _LOGGER.debug("Handling base configuration update.")
        if any(key in event.config for key in VISUALISATION_CONFIG_KEYS):
            _LOGGER.debug(
                "Visualisation configuration updated - resetting visualisation event listeners."
            )
            self.setup_visualisation_events()

        if "sendspin_always_on" in event.config:
            self.reconcile_sendspin_always_on_runtime("base_config_update")

        if event.config.get("auto_reconnect_devices") and getattr(
            self, "devices", None
        ) is not None:
            for device in list(self.devices.values()):
                if (
                    not device.is_online()
                    and getattr(device, "_requested", False)
                    and hasattr(device, "resolve_address")
                ):
                    async_fire_and_forget(device.resolve_address(), self.loop)

    def reconcile_sendspin_always_on_runtime(self, trigger: str):
        """Reconcile runtime Sendspin always-on behavior from current config.

        This centralizes policy decisions so API/config/server hooks only need
        to signal *when* to re-check, not duplicate *what* to do.
        """
        if self.config.sendspin_always_on:
            _LOGGER.debug(
                "sendspin reconcile (%s): always-on enabled, checking eager start.",
                trigger,
            )
            try:
                sendspin_eager_start(self)
            except Exception as exc:  # noqa: BLE001
                _LOGGER.warning("sendspin reconcile (%s) failed: %s", trigger, exc)
            return

        if hasattr(self, "audio") and self.audio is not None:
            _LOGGER.debug(
                "sendspin reconcile (%s): always-on disabled, checking deactivate.",
                trigger,
            )
            self.audio.check_and_deactivate()

    def dev_enabled(self):
        return self.config.dev_mode

    def _start_audio_device_monitor(self):
        """Start the audio device monitor for the current platform."""
        try:
            self.audio_device_monitor = create_monitor(loop=self.loop, debounce_ms=200)
            if self.audio_device_monitor:
                # Start monitoring with callback to refresh device list
                self.audio_device_monitor.start(self._on_audio_devices_changed)
                _LOGGER.info("Audio device monitor enabled")
            else:
                _LOGGER.debug("Audio device monitoring not available on this platform")
        except Exception as e:  # noqa: BLE001
            _LOGGER.warning(
                "Failed to start audio device monitor: %s. "
                "Device list will not update automatically when devices are added/removed.",
                e,
            )
        if sys.platform == "linux":
            self._pipewire_watch = PipeWireWatch(
                pipewire_socket(),
                self._on_pipewire_restart,
                on_away=self._on_pipewire_away,
            )
            self._pipewire_watch.start()

    def pipewire_is_away(self) -> bool:
        """Whether PipeWire has stopped and is not yet back (Linux only)."""
        return self._pipewire_watch is not None and self._pipewire_watch.is_away

    def _on_pipewire_away(self) -> None:
        """Loop-side callback when PipeWire stays down past LONGEST_WAIT_SECONDS.
        Closes the dead stream without probing PortAudio until PipeWire returns."""
        if self._stopping:
            return
        audio = getattr(self, "audio", None)
        if audio is None:
            return
        try:
            self.loop.run_in_executor(self.thread_executor, audio.deactivate)
        except RuntimeError:
            _LOGGER.debug("Skipping PipeWire stream close: executor is shut down.")

    def _on_pipewire_restart(self) -> None:
        """Loop-side callback when PipeWire restarts."""
        if self._stopping:
            return
        try:
            self.loop.run_in_executor(
                self.thread_executor, self._on_audio_devices_changed
            )
        except RuntimeError:
            _LOGGER.debug("Skipping PipeWire recovery: executor is shut down.")

    def _on_audio_devices_changed(self):
        """
        Callback for audio-hotplug library when device changes detected.

        Delegates all audio recovery logic to AudioInputSource.handle_device_list_change()
        to keep audio lifecycle management in one place.
        """
        # Let AudioInputSource handle the full lifecycle: stop, refresh, recover, restart
        if hasattr(self, "audio") and self.audio:
            self.audio.handle_device_list_change()
        else:
            # If no audio instance yet, just refresh the device list
            AudioInputSource.refresh_device_list()

        # Fire LedFx event for any listeners (e.g., websocket notifications)
        self.events.fire_event(AudioDeviceListChangedEvent())

        _LOGGER.info("Audio device list updated in response to system change")

    def _load_sendspin_servers(self):
        """Load Sendspin server configurations from config into the audio system."""
        from ledfx.sendspin import SENDSPIN_AVAILABLE

        if not SENDSPIN_AVAILABLE:
            return

        from ledfx.effects.audio import SENDSPIN_SERVERS, AudioInputSource

        previous_valid = AudioInputSource.valid_device_indexes()

        sendspin_config = self.config.sendspin_servers
        SENDSPIN_SERVERS.clear()
        for name, config in sendspin_config.items():
            SENDSPIN_SERVERS[name] = config.model_dump()
            _LOGGER.info("Sendspin server configured: %s", name)

        if sendspin_config:
            _LOGGER.info("Loaded %d Sendspin server(s)", len(sendspin_config))

        # Log what the audio system sees immediately after loading
        try:
            valid = AudioInputSource.valid_device_indexes()
            _LOGGER.debug(
                "_load_sendspin_servers: valid_device_indexes after load = %s",
                valid,
            )

            if valid != previous_valid:
                self.events.fire_event(AudioDeviceListChangedEvent())
        except Exception as exc:  # noqa: BLE001
            _LOGGER.debug("_load_sendspin_servers: could not query devices: %s", exc)

        # Runtime path: server changes can alter whether the configured
        # Sendspin source is currently available.
        self.reconcile_sendspin_always_on_runtime("sendspin_servers_loaded")

    def loop_exception_handler(self, loop, context):
        kwargs = {}
        exception = context.get("exception")
        if exception:
            kwargs["exc_info"] = (
                type(exception),
                exception,
                exception.__traceback__,
            )

        _LOGGER.error(
            "Exception in core event loop: %s",
            context["message"],
            **kwargs,
        )

    def open_ui(self):
        # Check if we're binding to all adaptors
        if str(self.config.host) == "0.0.0.0":
            base_url = f"http://127.0.0.1:{self.port!s}"
        else:
            # If the user has specified an adaptor, launch its address
            base_url = self.http.base_url.rstrip("/")
        url = f"{base_url}/control"
        try:
            webbrowser.get().open(url)
        except webbrowser.Error:
            _LOGGER.warning(
                "Failed to open default web browser. To access LedFx's web ui, open %s in your browser.",
                url,
            )

    def setup_icon_menu(self):
        import pystray

        self.icon.menu = pystray.Menu(
            pystray.MenuItem(f"LedFx - {PROJECT_VERSION}", None, enabled=False),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem("Open", self.open_ui, default=True),
            pystray.MenuItem("Check for Update", self.check_and_notify_updates),
            pystray.MenuItem("Quit Ledfx", self.stop),
        )

    def setup_visualisation_events(self):
        """
        creates event listeners to fire visualisation events at
        a given rate
        """
        # Remove existing listeners if they exist
        if hasattr(self, "visualisation_update_listener"):
            _LOGGER.debug(
                "Removing existing visualisation event handler and event listeners."
            )
            self.visualisation_update_listener = None
            self.virtual_listener()
            self.device_listener()

        min_time_since = 1 / self.config.visualisation_fps
        next_update: dict[str, float] = {}
        max_len = self.config.visualisation_maxlen

        def handle_visualisation_update(event):
            if not self.events.has_listeners(Event.VISUALISATION_UPDATE):
                return
            is_device = event.event_type == Event.DEVICE_UPDATE
            time_now = time.monotonic()

            if is_device:
                vis_id = event.device_id
            else:
                vis_id = event.virtual_id

            due = next_update.get(vis_id, time_now)
            if time_now < due:
                return
            # Advance the schedule, not the arrival time. Resetting to now
            # makes e.g. a 62 Hz source lose every other 60 Hz preview. Skip
            # missed slots after stalls and never replay a burst of old frames.
            next_update[vis_id] = (
                time_now + min_time_since - (time_now - due) % min_time_since
            )

            # Prefer dimensions captured with the frame. The virtual may have
            # been deactivated before this deferred event is handled.
            virtual = self.virtuals.get(vis_id)
            rows = event.rows if isinstance(event, VirtualUpdateEvent) else None
            if rows is None:
                rows = virtual.rows if virtual else 1
            rows = max(1, rows)

            pixels = event.pixels
            pixels_len = len(pixels)
            shape = (rows, int(pixels_len / rows))

            if pixels_len > max_len:
                new_shape, pixels_len = shape_to_fit_len(max_len, shape, pixels_len)
                pixels = resize_pixels(pixels[:pixels_len], shape, new_shape)
                shape = new_shape

            if self.config.ui_brightness_boost != 0:
                pixels = pixels_boost(pixels, self.config.ui_brightness_boost, 100)

            if self.config.transmission_mode == Transmission.BASE64_COMPRESSED:
                b_arr = pixels.astype(np.uint8, copy=False).tobytes()
                pixels = pybase64.b64encode(b_arr).decode("ASCII")
            else:
                pixels = pixels.astype(np.uint8).T.tolist()

            self.events.fire_event(
                VisualisationUpdateEvent(is_device, vis_id, pixels, shape)
            )

        _LOGGER.debug("Setting up visualisation event handler.")
        self.visualisation_update_listener = handle_visualisation_update
        _LOGGER.debug("Adding virtual update event listener.")
        self.virtual_listener = self.events.add_listener(
            self.visualisation_update_listener,
            Event.VIRTUAL_UPDATE,
        )
        _LOGGER.debug("Adding device update event listener.")
        self.device_listener = self.events.add_listener(
            self.visualisation_update_listener,
            Event.DEVICE_UPDATE,
        )

    def setup_logqueue(self):
        def log_filter(record):
            return (record.name != "ledfx.api.log") and (record.levelno >= 20)

        self.logqueue = asyncio.Queue(maxsize=100)
        logqueue_handler = RollingQueueHandler(self.logqueue)
        logqueue_handler.addFilter(log_filter)
        root_logger = logging.getLogger()
        root_logger.addHandler(logqueue_handler)
        self._logqueue_handler = logqueue_handler

    def check_and_notify_updates(self, show_check_notification=None):
        """
        Checks for updates of LedFx and notifies the user if a new version is available.

        Args:
            show_check_notification (object): An optional parameter that is never called with any specific value.
                When called via pystray, it is an icon object. This behavior is unintended but functional.

        Returns:
            None

        Raises:
            None
        """

        if show_check_notification and self.icon and self.icon.HAS_NOTIFICATION:
            self.icon.notify("Checking for updates...", "LedFx")
        is_release = os.getenv("IS_RELEASE", "false").lower()
        if is_release == "false":
            _LOGGER.info("Not checking for updates - not a release.")
            return
        _LOGGER.info("Checking for updates...")
        if UpdateChecker.get_release_information():
            if UpdateChecker.update_available():
                latest_version = UpdateChecker.get_latest_version()
                release_url = UpdateChecker.get_release_url()
                _LOGGER.warning(
                    "New version of LedFx available: %s - %s",
                    latest_version,
                    release_url,
                )

                if self.icon and self.icon.HAS_NOTIFICATION:
                    self.icon.notify(
                        f"New version of LedFx available: {latest_version}",
                        "LedFx",
                    )
                    try:
                        webbrowser.get().open(release_url)
                    except webbrowser.Error:
                        pass
            else:
                _LOGGER.info("LedFx is up to date.")
        else:
            _LOGGER.warning("Unable to get update information.")
            if show_check_notification and self.icon and self.icon.HAS_NOTIFICATION:
                self.icon.notify("Unable to get update information", "LedFx")

    def _startup_done(self, task: asyncio.Task[None]) -> None:
        if task.cancelled():
            return
        error = task.exception()
        if error is not None:
            self.loop_exception_handler(
                self.loop, {"message": "LedFx startup failed", "exception": error}
            )
            self.stop(1)

    def _on_sigterm(self) -> None:
        _LOGGER.info("Received SIGTERM.")
        self.stop(6)

    def _install_sigterm_handler(self) -> Callable[[], None]:
        """Stop cleanly on SIGTERM (systemctl stop, docker stop, kill).

        Returns a function that restores the previous handler.
        """
        previous = signal.getsignal(signal.SIGTERM)

        def restore() -> None:
            if previous is not None:
                signal.signal(signal.SIGTERM, previous)

        try:
            self.loop.add_signal_handler(signal.SIGTERM, self._on_sigterm)
        except NotImplementedError:
            # Windows event loops have no add_signal_handler.
            def on_sigterm(signum: int, frame: FrameType | None) -> None:
                self.loop.call_soon_threadsafe(self._on_sigterm)

            try:
                signal.signal(signal.SIGTERM, on_sigterm)
            except ValueError:  # not the main thread
                return lambda: None
            return restore
        except (RuntimeError, ValueError):
            # Only the main thread can handle signals; the tray runs LedFx
            # in another thread.
            _LOGGER.debug("No SIGTERM handler: LedFx is not in the main thread")
            return lambda: None

        def remove() -> None:
            self.loop.remove_signal_handler(signal.SIGTERM)
            restore()

        return remove

    def start(self, open_ui=False, pause_all=False):
        async_fire_and_forget(
            self.async_start(open_ui=open_ui, pause_all=pause_all),
            self.loop,
            exc_handler=self._startup_done,
        )
        remove_sigterm_handler = self._install_sigterm_handler()

        try:
            self.loop.run_forever()
        except KeyboardInterrupt:
            if self._stop_task is None:
                self._stop_task = self.loop.create_task(self.async_stop(exit_code=2))
            try:
                self.loop.run_forever()
            except KeyboardInterrupt:
                if self._stop_task is not None and not self._stop_task.done():
                    self.loop.run_until_complete(self._stop_task)
        except BaseException:  # noqa: BLE001
            # Catch all other exceptions and terminate the application. The loop
            # exception handler will take care of logging the actual error and
            # LedFx will cleanly shutdown.
            self.loop.run_until_complete(self.async_stop(exit_code=1))
        finally:
            remove_sigterm_handler()
            self.loop.stop()
            if not self.loop.is_closed():
                self.loop.close()

        return self.exit_code

    async def async_start(self, open_ui=False, pause_all=False):
        _LOGGER.info("Starting LedFx, listening on %s:%s", self.host, self.port)

        if (
            self.icon is not None
            and self.icon.notify is not None
            and self.icon.HAS_NOTIFICATION
        ):
            self.icon.notify(
                "Started in background.\nUse the tray icon to open.", "LedFx"
            )

        # Initialize image cache
        cache_config = self.config.image_cache
        init_image_cache(
            self.config_dir,
            max_size_mb=cache_config.max_size_mb,
            max_items=cache_config.max_items,
        )

        self.devices = Devices(self)
        self.effects = Effects(self)
        self.virtuals = Virtuals(self)
        # Ensure we start with a fresh virtual registry when reusing the
        # Virtuals singleton across LedFxCore lifecycles.
        self.virtuals.reset_for_core(self)
        self.integrations = Integrations(self)
        self.scenes = Scenes(self)
        self.playlists = PlaylistManager(self)
        self.silence_scene = SilenceSceneController(self)
        self.colors, self.gradients = build_user_collections(self)

        # Now Playing drives virtuals through the manager, so it starts once
        # virtuals, effects and gradients exist (Sendspin may push metadata
        # while virtuals load, below).
        self.now_playing = NowPlayingService(self)

        if self.config.now_playing.enabled:
            # Start SMTC Now Playing provider (Windows-only; no-op elsewhere)
            self._smtc_now_playing = SMTCNowPlayingProvider(self)
            self._smtc_now_playing.start()

            # Start MPRIS Now Playing provider (Linux-only; no-op elsewhere)
            self._mpris_now_playing = MPRISNowPlayingProvider(self)
            self._mpris_now_playing.start()

        self.devices.create_from_config(self.config.devices)
        # Run the single startup device initialization in the background so
        # offline .local mDNS timeouts do not block HTTP server & /control boot.
        async_fire_and_forget(self.devices.async_initialize_devices(), self.loop)

        # Load Sendspin server configurations into audio system BEFORE
        # virtuals, since virtuals with active effects trigger audio
        # initialization which validates the audio_device index.
        self._load_sendspin_servers()

        self.zeroconf = ZeroConfRunner(ledfx=self)
        self.virtuals.create_from_config(self.config.virtuals, pause_all=pause_all)
        self.integrations.create_from_config(self.config.integrations)

        # Start the HTTP server once internal registries are initialized so
        # websockets and REST endpoints are fully ready before the UI opens.
        await self.http.start(get_ssl_certs(config_dir=self.config_dir))

        # Start audio device monitor for OS-level device change notifications
        self._start_audio_device_monitor()

        # Only open the UI once devices and virtuals have been initialized
        if open_ui:
            self.open_ui()

        if self.config.scan_on_startup:
            async_fire_and_forget(self.zeroconf.discover_wled_devices(), self.loop)

        async_fire_and_forget(self.integrations.activate_integrations(), self.loop)

        if self.ci_testing:
            # Frozen/Docker jobs must load and exercise the shipped extension.
            # Capture mode never opens a socket or contacts a physical receiver.
            from ledfx_senders import E131Sender
            from ledfx_senders.e131 import ChannelLayout

            sender = E131Sender._test_sender(
                ChannelLayout(3),
                destination="multicast",
                source_name="ci-smoke",
                mode="capture",
            )
            try:
                sender.send(bytes([12, 13, 14]))
                packets = sender._engine.captures()
                if len(packets) != 2 or packets[0][0][126:129] != bytes([12, 13, 14]):
                    raise RuntimeError("Native E1.31 smoke check failed")
            finally:
                sender.close(False)
            _LOGGER.info("Native E1.31 capture smoke passed")
            await asyncio.sleep(5)
            self.stop(5)
        if not self.offline_mode:
            # Run the update check on a daemon thread so a slow/silent DNS server
            # neither delays startup lights nor holds up exit.
            threading.Thread(
                target=self.check_and_notify_updates,
                name="LedFx-update-check",
                daemon=True,
            ).start()

        await self._start_output(pause_all)

        freeze_what_stays()

    async def _start_output(self, pause_all: bool) -> None:
        """Bring back the output: recovery, or the startup scene and playlist."""
        silence_scene = self.silence_scene
        if silence_scene is None:
            return
        recovery_outcome = await silence_scene.recover_startup()
        if self._stopping:
            # A stop began while recovery read its journal. Its shutdown
            # listeners have already blanked the LEDs; starting a scene now
            # would light them again and leave a render thread running.
            _LOGGER.debug("LedFx is stopping: not starting the startup output.")
            return
        if recovery_outcome == StartupRecoveryOutcome.NO_RECOVERY:
            self._activate_startup_scene()
            await self._handle_startup_playlist()
            if self._stopping:
                _LOGGER.debug(
                    "LedFx is stopping: skipping silence monitoring after playlist start."
                )
                return
        if silence_scene.state in ("normal", "recovery_failed"):
            silence_scene.start_monitoring()

        if pause_all:
            # pause at the virtuals level
            self.virtuals.pause_all()

    def _activate_startup_scene(self) -> None:
        """Activate the configured startup scene, if any (skipped in safe mode)."""
        if self.config.startup_scene_id == "":
            return
        try:
            activated = self.scenes.activate(self.config.startup_scene_id)
        except SafeMode:
            _LOGGER.debug("startup_scene_id not activated: safe mode")
            return
        if activated:
            _LOGGER.info(
                "startup_scene_id; %s activated.", self.config.startup_scene_id
            )
        else:
            _LOGGER.warning(
                "startup_scene_id: %s not found.", self.config.startup_scene_id
            )

    async def _handle_startup_playlist(self):
        """Activate the configured startup playlist, if any."""
        if self.config.startup_playlist_id != "":
            pid = self.config.startup_playlist_id
            if await self.playlists.start(pid):
                _LOGGER.info(
                    "startup_playlist_id: %s started.",
                    pid,
                )
            else:
                _LOGGER.warning(
                    "startup_playlist_id: %s could not be started.",
                    pid,
                )

    @property
    def stopping(self) -> bool:
        """Whether LedFx has begun stopping."""
        return self._stopping

    def stop(self, exit_code: int) -> None:
        if self._stopping:
            return
        self._stopping = True

        def _start_stop_task() -> None:
            if self._stop_task is None:
                self._stop_task = self.loop.create_task(self.async_stop(exit_code))

        try:
            running = asyncio.get_running_loop()
        except RuntimeError:
            running = None
        if running is self.loop:
            _start_stop_task()
        else:
            self.loop.call_soon_threadsafe(_start_stop_task)

    async def _shut_down_executor(self) -> None:
        """Wait until the executor's work has finished and its threads have
        ended, with the loop still running: that work may itself be waiting
        on the loop.

        The shutdown runs on a thread of its own. It cannot run in the
        executor itself (asyncio.to_thread would put it there, as the
        executor is the loop's default): a worker cannot join itself.
        """
        shutdown_thread = ThreadPoolExecutor(
            max_workers=1, thread_name_prefix="executor-shutdown"
        )
        try:
            shutdown = asyncio.get_running_loop().run_in_executor(
                shutdown_thread, self.thread_executor.shutdown
            )
            try:
                await asyncio.shield(shutdown)
            except asyncio.CancelledError:
                await shutdown
                raise
        finally:
            shutdown_thread.shutdown(wait=False)

    async def async_stop(self, exit_code: int) -> int:
        if not self.loop:
            return exit_code
        if getattr(self, "_async_stop_started", False):
            _LOGGER.debug("LedFx is already stopping (exit code %s).", exit_code)
            return exit_code
        self._async_stop_started = True
        self._stopping = True

        # Abort any blocking DNS lookups immediately so HTTP requests and
        # executor tasks do not hold up exit on an offline/silent DNS network.
        with lookups_given_up():
            return await self._stop_everything(exit_code)

    async def _stop_everything(self, exit_code: int) -> int:
        _LOGGER.info("Stopping LedFx.")
        try:
            try:
                _LOGGER.info(self.EXIT_CODES.get(exit_code, "Unknown exit code."))
                # Fire a shutdown event and yield once so loop-scheduled
                # listeners (e.g. Virtuals._on_shutdown) run even if
                # subsequent shutdown steps do not suspend.
                self.events.fire_event(LedFxShutdownEvent())
                await asyncio.sleep(0)

                # Stop audio device monitor
                if self.audio_device_monitor:
                    try:
                        self.audio_device_monitor.stop()
                    except Exception as e:  # noqa: BLE001
                        _LOGGER.warning("Error stopping audio device monitor: %s", e)

                if self._pipewire_watch is not None:
                    try:
                        await self._pipewire_watch.stop()
                    except Exception as e:  # noqa: BLE001
                        _LOGGER.warning("Error stopping PipeWire watch: %s", e)
                    self._pipewire_watch = None

                if self._smtc_now_playing is not None:
                    try:
                        self._smtc_now_playing.stop()
                    except Exception as e:  # noqa: BLE001
                        _LOGGER.warning("Error stopping SMTC provider: %s", e)

                if self._mpris_now_playing is not None:
                    try:
                        self._mpris_now_playing.stop()
                    except Exception as e:  # noqa: BLE001
                        _LOGGER.warning("Error stopping MPRIS provider: %s", e)

                _LOGGER.info("Stopping HTTP Server...")
                await self.http.stop()

            finally:
                # Device-owned work must drain even if an earlier shutdown
                # operation failed, while its executor is still available.
                # async_start creates the registry; earlier startup failures can
                # reach shutdown before there are any devices to drain.
                devices = getattr(self, "devices", None)
                if devices is not None:
                    await devices.async_shutdown_devices()

            # Cancel all the remaining task and wait
            tasks = [
                task
                for task in asyncio.all_tasks()
                if task is not asyncio.current_task()
            ]
            if tasks:
                _LOGGER.debug("Killing %s tasks prior to shutdown...", len(tasks))
                # Cancel all tasks concurrently
                group = asyncio.gather(*tasks, return_exceptions=True)
                group.cancel()
                # Wait for all tasks to be cancelled
                try:
                    await group
                except asyncio.CancelledError:
                    pass
                _LOGGER.debug("All tasks killed.")

        except Exception as e:  # noqa: BLE001
            _LOGGER.error("An error occurred while stopping: %s", e)
            self.exit_code = 1

        finally:
            # Write any debounced change, even if shutdown above failed.
            try:
                self.config_store.flush_sync()
            except Exception:  # must not skip loop.stop() below
                _LOGGER.exception("Failed to flush config on shutdown")
            try:
                await self._shut_down_executor()
            except asyncio.CancelledError:
                _LOGGER.debug("Stopped waiting for the executor to shut down")
            if self._logqueue_handler is not None:
                logging.getLogger().removeHandler(self._logqueue_handler)
                self._logqueue_handler.close()
                self._logqueue_handler = None
            # Don't overwrite error exit code
            if self.exit_code != 1:
                self.exit_code = exit_code
            self.loop.stop()
            return exit_code  # noqa: B012
