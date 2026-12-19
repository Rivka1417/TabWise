"""Several TabWise servers sharing one bridge port, over real sockets."""

import asyncio
import json
import socket

import pytest
from websockets.asyncio.client import connect
from websockets.asyncio.server import serve
from websockets.exceptions import ConnectionClosed

from mcp_server.bridge.bridge import ExtensionBridge
from mcp_server.errors import BridgeUnavailableError, ExtensionDisconnectedError

CODE = "test-pairing-code"
EXTENSION = "chrome-extension://test-id"


@pytest.fixture
def port():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


async def run_extension(port, ready):
    """Act as the extension: echo requests, fail on "fail", ignore "hang"."""
    async with connect(f"ws://127.0.0.1:{port}", origin=EXTENSION, proxy=None) as ws:
        await ws.send(json.dumps({"type": "hello", "token": CODE}))
        ready.set()
        async for message in ws:
            request = json.loads(message)
            if request["action"] == "hang":
                continue
            if request["action"] == "fail":
                answer = {"error": "Action failed"}
            else:
                answer = {"result": [request["action"], request["args"]]}
            await ws.send(json.dumps({"id": request["id"], **answer}))


async def start_extension(port):
    ready = asyncio.Event()
    task = asyncio.create_task(run_extension(port, ready))
    await asyncio.wait_for(ready.wait(), 5)
    return task


async def stop_all(*items):
    for item in items:
        if isinstance(item, asyncio.Task):
            item.cancel()
            await asyncio.gather(item, return_exceptions=True)
        else:
            await item.stop()


@pytest.mark.asyncio
async def test_servers_share_one_extension(port):
    owner, second, third = (ExtensionBridge(CODE, port, timeout=5) for _ in range(3))
    for bridge in (owner, second, third):
        await bridge.start()
    extension = await start_extension(port)
    try:
        answers = await asyncio.gather(
            *(b.request("echo", {"n": n}) for n, b in enumerate((owner, second, third)))
        )
        assert answers == [["echo", {"n": n}] for n in range(3)]
        with pytest.raises(RuntimeError, match="Action failed"):
            await second.request("fail")
    finally:
        await stop_all(extension, third, second, owner)


@pytest.mark.asyncio
async def test_second_server_takes_over_when_owner_stops(port):
    owner, second = (ExtensionBridge(CODE, port, timeout=5) for _ in range(2))
    await owner.start()
    await second.start()
    extension = await start_extension(port)
    pending = asyncio.create_task(second.request("hang"))
    await asyncio.sleep(0.1)

    await owner.stop()
    with pytest.raises(ExtensionDisconnectedError):
        await pending
    await stop_all(extension)

    request = asyncio.create_task(second.request("echo"))
    while second._server is None and not request.done():
        await asyncio.sleep(0.01)
    extension = await start_extension(port)
    try:
        assert await request == ["echo", {}]
    finally:
        await stop_all(extension, second)


@pytest.mark.parametrize(
    "origin, token",
    [(None, "wrong"), ("https://example.com", CODE), ("null", CODE)],
)
@pytest.mark.asyncio
async def test_untrusted_callers_are_rejected(port, origin, token):
    owner = ExtensionBridge(CODE, port)
    await owner.start()
    try:
        async with connect(f"ws://127.0.0.1:{port}", origin=origin, proxy=None) as ws:
            with pytest.raises(ConnectionClosed):
                await ws.send(json.dumps({"type": "hello", "token": token}))
                await asyncio.wait_for(ws.recv(), 5)
            assert ws.close_code == 1008
    finally:
        await owner.stop()


@pytest.mark.asyncio
async def test_older_owner_is_reported_without_crashing(port):
    async def reject(ws):
        await ws.close(1008, "Forbidden")

    async with serve(reject, "127.0.0.1", port):
        second = ExtensionBridge(CODE, port)
        await second.start()
        with pytest.raises(BridgeUnavailableError):
            await second.request("echo")
        await second.stop()
