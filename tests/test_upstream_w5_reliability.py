"""Unit tests for Wave 5 non-connection reliability ports.

Covers:
- LedFxLoop deduplicated daemon-thread getaddrinfo (735125a0)
- look_up_blocking + lookups_given_up immediate abort on shutdown (735125a0)
- Off-loop _shut_down_executor keeping the event loop alive (6e4952e1)
"""

import asyncio
import socket
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

import pytest

from ledfx.core import LedFxCore
from ledfx.name_lookup import LedFxLoop, look_up_blocking, lookups_given_up


def test_ledfx_loop_deduplicates_concurrent_dns_lookups():
    """Two concurrent getaddrinfo calls for the same host share one daemon thread."""
    loop = LedFxLoop()
    calls = []
    release = threading.Event()
    started = threading.Event()

    def fake_getaddrinfo(host, port, family=0, type=0, proto=0, flags=0):
        calls.append((host, port, threading.current_thread().daemon))
        started.set()
        release.wait(timeout=2.0)
        return [
            (
                socket.AddressFamily.AF_INET,
                socket.SocketKind.SOCK_STREAM,
                6,
                "",
                ("127.0.0.1", int(port or 0)),
            )
        ]

    async def run():
        t1 = asyncio.create_task(loop.getaddrinfo("example.invalid", 80))
        t2 = asyncio.create_task(loop.getaddrinfo("example.invalid", 80))
        await asyncio.sleep(0.02)
        assert started.is_set()
        release.set()
        r1, r2 = await asyncio.gather(t1, t2)
        assert r1 == r2
        assert len(calls) == 1
        assert calls[0][2] is True  # ran on a daemon thread

    try:
        with patch("ledfx.name_lookup.socket.getaddrinfo", side_effect=fake_getaddrinfo):
            loop.run_until_complete(run())
    finally:
        loop.close()


def test_lookups_given_up_unblocks_hanging_dns_immediately():
    """look_up_blocking aborts with OSError as soon as lookups_given_up() enters."""
    never = threading.Event()
    started = threading.Event()
    result: dict[str, object] = {}

    def hanging_getaddrinfo(*args, **kwargs):
        started.set()
        never.wait(timeout=10.0)
        return []

    def worker():
        try:
            look_up_blocking("silent-dns.invalid", 80)
        except OSError as err:
            result["err"] = err

    with patch("ledfx.name_lookup.socket.getaddrinfo", side_effect=hanging_getaddrinfo):
        t = threading.Thread(target=worker)
        t.start()
        assert started.wait(timeout=2.0)

        t0 = time.monotonic()
        with lookups_given_up():
            t.join(timeout=2.0)
            elapsed = time.monotonic() - t0
            assert not t.is_alive()
            assert elapsed < 1.0
            assert isinstance(result.get("err"), OSError)

            # New lookups while stopping fail immediately without waiting
            with pytest.raises(OSError, match="stopping"):
                look_up_blocking("another.invalid", 80)
    never.set()


@pytest.mark.asyncio
async def test_shut_down_executor_keeps_event_loop_running():
    """_shut_down_executor lets an executor worker wait on the event loop without deadlocking."""
    loop = asyncio.get_running_loop()
    core = LedFxCore.__new__(LedFxCore)
    core.thread_executor = ThreadPoolExecutor(max_workers=1)

    worker_got_loop_reply = threading.Event()

    def worker_needing_loop():
        fut = asyncio.run_coroutine_threadsafe(asyncio.sleep(0.02, result=42), loop)
        assert fut.result(timeout=2.0) == 42
        worker_got_loop_reply.set()

    loop.run_in_executor(core.thread_executor, worker_needing_loop)
    await asyncio.wait_for(core._shut_down_executor(), timeout=2.0)
    assert worker_got_loop_reply.is_set()
