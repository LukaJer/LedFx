"""Looks up the addresses of host names without holding up LedFx's exit.

The system can take half a minute to give up on a DNS server that doesn't
answer, and nothing can interrupt it. LedFx's exit waits for the threads of its
executor, so no lookup runs there: each has a daemon thread, which ends by
itself, and whoever waits for the answer can stop waiting.
"""

import asyncio
import functools
import socket
import sys
import threading
from collections.abc import Callable, Generator
from concurrent.futures import CancelledError, Future
from contextlib import contextmanager
from typing import NamedTuple, TypeVar

from typing_extensions import override

_T = TypeVar("_T")

# What socket.getaddrinfo answers with, once for each address.
AddressInfo = tuple[
    socket.AddressFamily,
    socket.SocketKind,
    int,
    str,
    tuple[str, int] | tuple[str, int, int, int] | tuple[int, bytes],
]

_THREAD_NAME = "name lookup"

if sys.platform == "win32":
    _SystemLoop = asyncio.ProactorEventLoop
else:
    _SystemLoop = asyncio.SelectorEventLoop


def start_on_a_daemon_thread(
    loop: asyncio.AbstractEventLoop,
    call: Callable[[], _T],
    name: str,
) -> asyncio.Future[_T]:
    """Run ``call()`` on a daemon thread and resolve the returned future on ``loop``."""
    future: asyncio.Future[_T] = loop.create_future()

    def _set_result(value: _T) -> None:
        if not future.done():
            future.set_result(value)

    def _set_exception(exc: BaseException) -> None:
        if not future.done():
            future.set_exception(exc)

    def _runner() -> None:
        try:
            result = call()
        except BaseException as exc:  # noqa: BLE001
            if not loop.is_closed():
                try:
                    loop.call_soon_threadsafe(_set_exception, exc)
                except RuntimeError:
                    pass
        else:
            if not loop.is_closed():
                try:
                    loop.call_soon_threadsafe(_set_result, result)
                except RuntimeError:
                    pass

    threading.Thread(target=_runner, name=name, daemon=True).start()
    return future


async def on_a_daemon_thread(call: Callable[[], _T], name: str) -> _T:
    """Await ``call()`` on a daemon thread so LedFx's exit does not wait for it."""
    loop = asyncio.get_running_loop()
    return await start_on_a_daemon_thread(loop, call, name)


class _Question(NamedTuple):
    """The arguments of socket.getaddrinfo, in its order."""

    host: str | bytes | None
    port: str | bytes | int | None
    family: int
    type: int
    proto: int
    flags: int


class LedFxLoop(_SystemLoop):
    """The system's event loop, except that it looks names up on daemon threads.
    asyncio's own way is the default executor. aiohttp and asyncio's connections
    ask the loop too, so this covers them.

    A name that is looked up already is not looked up a second time: both wait
    for the one answer. So a device that keeps trying to connect has one thread at
    a time, however long the DNS server is silent."""

    def __init__(self) -> None:
        super().__init__()
        self._lookups: dict[_Question, asyncio.Future[list[AddressInfo]]] = {}

    @override
    async def getaddrinfo(
        self,
        host: str | bytes | None,
        port: str | bytes | int | None,
        *,
        family: int = 0,
        type: int = 0,
        proto: int = 0,
        flags: int = 0,
    ) -> list[AddressInfo]:
        question = _Question(host, port, family, type, proto, flags)
        lookup = self._lookups.get(question)
        if lookup is None:
            lookup = start_on_a_daemon_thread(
                self, functools.partial(socket.getaddrinfo, *question), _THREAD_NAME
            )
            self._lookups[question] = lookup
            lookup.add_done_callback(functools.partial(self._looked_up, question))
        # Not shield: it logs an error when the lookup fails after its caller left.
        await asyncio.wait({lookup})
        return lookup.result()

    def _looked_up(
        self, question: _Question, lookup: asyncio.Future[list[AddressInfo]]
    ) -> None:
        del self._lookups[question]
        # Retrieved here, as everyone who asked may have stopped waiting.
        if not lookup.cancelled():
            lookup.exception()


_lock = threading.Lock()
# Guarded by _lock: the lookups that threads wait for, and how many cores stop.
_waited_for: set[Future[list[AddressInfo]]] = set()
_stopping = 0


def look_up_blocking(
    host: str, port: int, family: int = 0, type: int = 0
) -> list[AddressInfo]:
    """socket.getaddrinfo for a thread that LedFx's exit waits for: it raises
    OSError at once when LedFx stops. Not for the loop, which has getaddrinfo."""
    answer: Future[list[AddressInfo]] = Future()

    def ask() -> None:
        try:
            addresses = socket.getaddrinfo(host, port, family, type)
        except Exception as error:  # noqa: BLE001 - raised in the caller
            if answer.set_running_or_notify_cancel():
                answer.set_exception(error)
        else:
            if answer.set_running_or_notify_cancel():
                answer.set_result(addresses)

    with _lock:
        if _stopping:
            raise _not_looked_up(host)
        _waited_for.add(answer)
    try:
        threading.Thread(target=ask, name=_THREAD_NAME, daemon=True).start()
        return answer.result()
    except CancelledError:
        raise _not_looked_up(host) from None
    finally:
        with _lock:
            _waited_for.discard(answer)


def _not_looked_up(host: str) -> OSError:
    return OSError(f"LedFx is stopping: it did not look up {host}")


@contextmanager
def lookups_given_up() -> Generator[None, None, None]:
    """While LedFx stops, no look_up_blocking waits: those that do are let go,
    and later ones fail at once."""
    global _stopping
    with _lock:
        _stopping += 1
        for answer in _waited_for:
            answer.cancel()
    try:
        yield
    finally:
        with _lock:
            _stopping -= 1
