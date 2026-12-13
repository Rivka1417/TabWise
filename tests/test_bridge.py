
import asyncio
import json
from unittest.mock import AsyncMock, patch

import pytest

from mcp_server.bridge.bridge import ExtensionBridge


class FakeSocket:
    def __init__(self, origin="chrome-extension://test-id", response=None):
        self.request = type(
            "Request",
            (),
            {"headers": {"Origin": origin}},
        )()
        self.disconnect_event = asyncio.Event()
        self.response = response
        self.sent_messages = []
        self.closed = False

    async def __aiter__(self):
        await self.disconnect_event.wait()
        if False:
            yield None

    async def recv(self):
        if self.response is None:
            raise asyncio.TimeoutError()
        return self.response

    async def send(self, message):
        self.sent_messages.append(message)

    async def close(self, code, reason):
        self.closed = True


class FakeServer:
    def __init__(self):
        self.closed = False
        self.waited = False

    def close(self):
        self.closed = True

    async def wait_closed(self):
        self.waited = True


@pytest.fixture
def bridge():
    return ExtensionBridge("test-pairing-code")


@pytest.mark.asyncio
async def test_start_starts_websocket_server(bridge):
    fake_server = FakeServer()

    with patch(
        "mcp_server.bridge.bridge.serve",
        new=AsyncMock(return_value=fake_server),
    ) as mock_serve:
        await bridge.start()

    mock_serve.assert_awaited_once()
    assert bridge._server is fake_server


@pytest.mark.asyncio
async def test_stop_closes_server(bridge):
    fake_server = FakeServer()
    bridge._server = fake_server

    await bridge.stop()

    assert fake_server.closed
    assert fake_server.waited


@pytest.mark.asyncio
async def test_valid_extension_is_trusted(bridge):
    socket = FakeSocket(
        response=json.dumps({"token": "test-pairing-code"})
    )

    assert await bridge._is_trusted(socket) is True


@pytest.mark.asyncio
async def test_invalid_origin_is_rejected(bridge):
    socket = FakeSocket(
        origin="http://example.com",
        response=json.dumps({"token": "test-pairing-code"}),
    )

    assert await bridge._is_trusted(socket) is False


@pytest.mark.asyncio
async def test_wrong_pairing_code_is_rejected(bridge):
    socket = FakeSocket(
        response=json.dumps({"token": "wrong-code"})
    )

    assert await bridge._is_trusted(socket) is False


@pytest.mark.asyncio
async def test_invalid_json_is_rejected(bridge):
    socket = FakeSocket(response="not-json")

    assert await bridge._is_trusted(socket) is False


@pytest.mark.asyncio
async def test_request_sends_message_and_receives_result(bridge):
    socket = FakeSocket()
    bridge._socket = socket
    bridge._connected.set()

    async def send_and_respond(message):
        request = json.loads(message)
        socket.sent_messages.append(message)

        bridge._handle_message(
            json.dumps({
                "id": request["id"],
                "result": {"ok": True},
            })
        )

    socket.send = send_and_respond

    result = await bridge.request(
        "get_open_tabs",
        {"include_groups": True},
    )

    assert result == {"ok": True}

    sent = json.loads(socket.sent_messages[0])
    assert sent["action"] == "get_open_tabs"
    assert sent["args"] == {"include_groups": True}


@pytest.mark.asyncio
async def test_request_raises_when_extension_returns_error(bridge):
    socket = FakeSocket()
    bridge._socket = socket
    bridge._connected.set()

    async def send_error(message):
        request = json.loads(message)

        bridge._handle_message(
            json.dumps({
                "id": request["id"],
                "error": "Extension failed",
            })
        )

    socket.send = send_error

    with pytest.raises(RuntimeError, match="Extension failed"):
        await bridge.request("get_open_tabs")


@pytest.mark.asyncio
async def test_request_timeout_removes_pending_request(bridge):
    socket = FakeSocket()
    bridge._socket = socket
    bridge._connected.set()
    socket.send = AsyncMock()

    with pytest.raises(asyncio.TimeoutError):
        await bridge.request("get_open_tabs", timeout=0.01)

    assert bridge._pending == {}


def test_invalid_message_is_ignored(bridge):
    bridge._handle_message("not-json")
    bridge._handle_message(json.dumps(["not", "a", "dict"]))

    assert bridge._pending == {}


def test_unknown_request_id_is_ignored(bridge):
    bridge._handle_message(
        json.dumps({"id": 999, "result": "ignored"})
    )

    assert bridge._pending == {}

@pytest.mark.asyncio
async def test_disconnect_fails_pending_requests(bridge):
    socket = FakeSocket(
        response=json.dumps({"token": "test-pairing-code"})
    )

    async def disconnect_after_request(message):
        socket.disconnect_event.set()

    socket.send = disconnect_after_request

    handler = asyncio.create_task(
        bridge._handle_connection(socket)
    )

    await bridge._connected.wait()

    with pytest.raises(ConnectionError):
        await bridge.request("get_open_tabs", timeout=0.5)

    await handler

@pytest.mark.asyncio
async def test_stop_fails_pending_requests(bridge):
    socket = FakeSocket()
    bridge._socket = socket
    bridge._connected.set()

    fake_server = FakeServer()
    bridge._server = fake_server

    socket.send = AsyncMock()

    request_task = asyncio.create_task(
        bridge.request("get_open_tabs", timeout=2)
    )

    await asyncio.sleep(0)

    await bridge.stop()

    with pytest.raises(ConnectionError):
        await request_task
