from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from ledfx.api.websocket import WebsocketConnection
from ledfx.events import Event, Events


def _make_connection(audio=None):
    ledfx = SimpleNamespace(
        events=None,
        audio=audio,
        loop=SimpleNamespace(
            call_soon_threadsafe=lambda fn, *args: fn(*args),
            is_closed=lambda: False,
        ),
        config=SimpleNamespace(
            audio=SimpleNamespace(model_dump=lambda: {"min_volume": 0.0})
        ),
    )
    ledfx.events = Events(ledfx)
    conn = object.__new__(WebsocketConnection)
    conn._ledfx = ledfx
    conn._installation_reply_failed = False
    conn._closed = False
    conn._listeners = {}
    conn._control_queue = MagicMock()
    conn._control_queue.empty.return_value = True
    conn._vis_slots = {}
    conn._has_work = MagicMock()
    conn.send_event = MagicMock()
    conn.send_error = MagicMock()
    conn.send_result = MagicMock()
    return conn, ledfx


def test_graph_update_initializes_and_unsubscribes_audio_keepalive():
    conn, ledfx = _make_connection(audio=None)
    fake_audio = MagicMock()

    with patch(
        "ledfx.effects.audio.AudioAnalysisSource", return_value=fake_audio
    ) as cls_mock:
        conn.subscribe_event_handler(
            {"id": 1, "type": "subscribe_event", "event_type": Event.GRAPH_UPDATE}
        )

    cls_mock.assert_called_once_with(ledfx, {"min_volume": 0.0})
    assert ledfx.audio is fake_audio
    fake_audio.subscribe.assert_called_once()
    keepalive_cb = fake_audio.subscribe.call_args.args[0]

    # Event delivery still works with the wrapped disposer identity check.
    ev = Event(Event.GRAPH_UPDATE)
    ledfx.events.fire_event(ev)
    conn.send_event.assert_called_once_with(1, ev)

    # Disposing unsubscribes both the event listener and audio keep-alive.
    conn._remove_subscription(1)
    fake_audio.unsubscribe.assert_called_once_with(keepalive_cb)

    conn.send_event.reset_mock()
    ledfx.events.fire_event(ev)
    conn.send_event.assert_not_called()


def test_other_event_does_not_initialize_audio():
    conn, ledfx = _make_connection(audio=None)

    with patch("ledfx.effects.audio.AudioAnalysisSource") as cls_mock:
        conn.subscribe_event_handler(
            {"id": 2, "type": "subscribe_event", "event_type": Event.VIRTUAL_UPDATE}
        )

    cls_mock.assert_not_called()
    assert ledfx.audio is None
