"""Communication bridge between Python and the browser extension."""

import asyncio
import itertools
import json
from dataclasses import asdict, dataclass, field
from websockets.asyncio.server import Server, ServerConnection, serve
from websockets.exceptions import ConnectionClosed

from mcp_server.errors import (
    ExtensionActionError,
    ExtensionDisconnectedError,
    ExtensionTimeoutError,
)
from mcp_server.settings import (
    BRIDGE_PORT,
    HELLO_TIMEOUT,
    HOST,
    MAX_MESSAGE_SIZE,
    REQUEST_TIMEOUT,
)


@dataclass(frozen=True)
class BridgeRequest:
    """A request sent to the extension: an id, an action name and arguments."""

    id: int
    action: str
    args: dict = field(default_factory=dict)

    def to_json(self) -> str:
        """Serialize the request for the WebSocket."""
        return json.dumps(asdict(self))


class ExtensionBridge:
    """WebSocket server that sends requests to the browser extension."""

    def __init__(
        self,
        pairing_code: str,
        port: int = BRIDGE_PORT,
        timeout: float = REQUEST_TIMEOUT,
    ) -> None:
        self._pairing_code = pairing_code
        self._port = port
        self._timeout = timeout
        self._server: Server | None = None
        self._socket: ServerConnection | None = None
        self._connected = asyncio.Event()
        self._pending: dict[int, asyncio.Future] = {}
        self._ids = itertools.count(1)

    async def start(self) -> None:
        """Start listening for the extension."""
        self._server = await serve(
            self._handle_connection, HOST, self._port,max_size=MAX_MESSAGE_SIZE
        )

    async def stop(self) -> None:
        """Close the server and its connections."""
        if self._server:
            self._server.close()
            await self._server.wait_closed()
            self._server = None

        self._socket = None
        self._connected.clear()
        self._fail_pending_requests()

    async def request(self, action: str, args: dict | None = None, timeout: float | None = None):
        """Ask the extension to perform an action and return its result.

        Raises ExtensionTimeoutError, ExtensionDisconnectedError or
        ExtensionActionError.
        """
        wait = self._timeout if timeout is None else timeout
        try:
            await asyncio.wait_for(self._connected.wait(), wait)
        except asyncio.TimeoutError as error:
            raise ExtensionTimeoutError() from error

        request_id = next(self._ids)
        future = asyncio.get_running_loop().create_future()
        self._pending[request_id] = future
        try:
            if self._socket is None:
                raise ExtensionDisconnectedError()
            message = BridgeRequest(request_id, action, args or {})
            try:
                await self._socket.send(message.to_json())
            except ConnectionClosed as error:
                raise ExtensionDisconnectedError() from error
            try:
                return await asyncio.wait_for(future, wait)
            except asyncio.TimeoutError as error:
                raise ExtensionTimeoutError() from error
        finally:
            self._pending.pop(request_id, None)

    async def _handle_connection(self, socket: ServerConnection) -> None:
        """Authenticate a new connection and read its messages."""
        if not await self._is_trusted(socket):
            await socket.close(1008, "Forbidden")
            return

        self._socket = socket
        self._connected.set()
        try:
            async for message in socket:
                self._handle_message(message)
        except ConnectionClosed:
            pass
        finally:
            if self._socket is socket:
                self._socket = None
                self._connected.clear()
                self._fail_pending_requests()

    async def _is_trusted(self, socket: ServerConnection) -> bool:
        """Check that the caller is a browser extension with the right code."""
        origin = socket.request.headers.get("Origin", "")
        if not origin.startswith("chrome-extension://"):
            return False

        try:
            hello = json.loads(await asyncio.wait_for(socket.recv(), HELLO_TIMEOUT))
        except (TimeoutError, ValueError, ConnectionClosed):
            return False
        return isinstance(hello, dict) and hello.get("token") == self._pairing_code

    def _handle_message(self, message: str) -> None:
        """Deliver a response to the request that is waiting for it."""
        try:
            data = json.loads(message)
        except ValueError:
            return
        if not isinstance(data, dict):
            return

        future = self._pending.get(data.get("id"))
        if future is None or future.done():
            return

        if "error" in data:
            future.set_exception(ExtensionActionError(str(data["error"])))
        else:
            future.set_result(data.get("result"))

    def _fail_pending_requests(self) -> None:
        """Fail all requests that are waiting for an extension response."""
        for future in self._pending.values():
            if not future.done():
                future.set_exception(ExtensionDisconnectedError())