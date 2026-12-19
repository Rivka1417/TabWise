"""Communication bridge between Python and the browser extension.

Only one process can listen on the bridge port. The first server to start owns
it and talks to the extension; later servers connect to the owner, which relays
their requests.
"""

import asyncio
import errno
import itertools
import json
import socket as sockets
from dataclasses import asdict, dataclass, field
from websockets.asyncio.client import ClientConnection, connect
from websockets.asyncio.server import Server, ServerConnection, serve
from websockets.exceptions import ConnectionClosed, WebSocketException

from mcp_server.errors import (
    BridgeUnavailableError,
    ExtensionActionError,
    ExtensionDisconnectedError,
    ExtensionTimeoutError,
    TabWiseError,
)
from mcp_server.settings import (
    BRIDGE_PORT,
    HELLO_TIMEOUT,
    HOST,
    MAX_MESSAGE_SIZE,
    RELAY_MARGIN,
    REQUEST_TIMEOUT,
)

WELCOME = {"type": "welcome"}  # Sent by the owner once it accepts another server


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
    """Sends requests to the browser extension, directly or through the owner."""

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
        self._socket: ServerConnection | ClientConnection | None = None
        self._owner_reader: asyncio.Task | None = None
        self._link_lock = asyncio.Lock()
        self._connected = asyncio.Event()
        self._pending: dict[int, asyncio.Future] = {}
        self._ids = itertools.count(1)

    async def start(self) -> None:
        """Own the bridge port, or join the server that already owns it."""
        try:
            await self._link()
        except BridgeUnavailableError:
            pass  # Start anyway: each request tries again and reports the problem

    async def stop(self) -> None:
        """Close the server and its connections."""
        if self._owner_reader:
            self._owner_reader.cancel()
            await asyncio.gather(self._owner_reader, return_exceptions=True)
            self._owner_reader = None
            if self._socket:
                await self._socket.close()

        if self._server:
            self._server.close()
            await self._server.wait_closed()
            self._server = None

        self._socket = None
        self._connected.clear()
        self._fail_pending_requests()

    async def request(self, action: str, args: dict | None = None, timeout: float | None = None):
        """Ask the extension to perform an action and return its result.

        Raises ExtensionTimeoutError, ExtensionDisconnectedError,
        ExtensionActionError or BridgeUnavailableError.
        """
        wait = self._timeout if timeout is None else timeout
        if self._server is None and self._socket is None:
            await self._link()
        if self._server is None and self._owner_reader:
            # The owner may wait for the extension to connect and then to answer.
            # Giving up before it does could report failure for an action that ran.
            wait = 2 * wait + RELAY_MARGIN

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

    async def _link(self) -> None:
        """Listen on the bridge port, or connect to its owner if it is taken."""
        async with self._link_lock:
            if self._server or self._socket:
                return
            try:
                self._server = await serve(
                    self._handle_connection, HOST, self._port, max_size=MAX_MESSAGE_SIZE
                )
            except OSError as error:
                if error.errno != errno.EADDRINUSE:
                    raise
                await self._join_owner()

    async def _join_owner(self) -> None:
        """Connect to the server that owns the bridge port."""
        socket = None
        try:
            # A ready-made TCP socket keeps local traffic away from any system proxy.
            tcp = sockets.create_connection((HOST, self._port), timeout=HELLO_TIMEOUT)
            tcp.setblocking(False)
            socket = await connect(
                f"ws://{HOST}:{self._port}",
                sock=tcp,
                open_timeout=HELLO_TIMEOUT,
                max_size=MAX_MESSAGE_SIZE,
            )
            await socket.send(json.dumps({"type": "hello", "token": self._pairing_code}))
            welcome = json.loads(await asyncio.wait_for(socket.recv(), HELLO_TIMEOUT))
            if welcome != WELCOME:
                raise ValueError("Unexpected answer from the port owner")
        except (OSError, ValueError, asyncio.TimeoutError, WebSocketException) as error:
            if socket:
                await socket.close()
            raise BridgeUnavailableError() from error

        self._socket = socket
        self._connected.set()
        self._owner_reader = asyncio.create_task(self._read_messages(socket))

    async def _handle_connection(self, socket: ServerConnection) -> None:
        """Authenticate a new connection and read its messages."""
        if await self._is_trusted_server(socket):
            await self._relay_requests(socket)
            return

        if not await self._is_trusted(socket):
            await socket.close(1008, "Forbidden")
            return

        self._socket = socket
        self._connected.set()
        await self._read_messages(socket)

    async def _read_messages(self, socket: ServerConnection | ClientConnection) -> None:
        """Deliver responses until the connection closes."""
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

    async def _relay_requests(self, socket: ServerConnection) -> None:
        """Run the requests of another TabWise server until it disconnects."""
        tasks: set[asyncio.Task] = set()
        try:
            await socket.send(json.dumps(WELCOME))
            async for message in socket:
                task = asyncio.create_task(self._relay(socket, message))
                tasks.add(task)
                task.add_done_callback(tasks.discard)
        except ConnectionClosed:
            pass
        finally:
            for task in tasks:
                task.cancel()

    async def _relay(self, socket: ServerConnection, message: str) -> None:
        """Forward one request to the extension and send back its answer."""
        try:
            data = json.loads(message)
            request = BridgeRequest(data["id"], data["action"], data.get("args") or {})
        except (ValueError, KeyError, TypeError, AttributeError):
            return

        try:
            answer = {"result": await self.request(request.action, request.args)}
        except TabWiseError as error:
            answer = {"error": str(error)}
        try:
            await socket.send(json.dumps({"id": request.id, **answer}))
        except ConnectionClosed:
            pass

    async def _is_trusted_server(self, socket: ServerConnection) -> bool:
        """Check that the caller is another TabWise server with the right code.

        Browsers always send an Origin header, so a web page cannot pass as one.
        """
        if socket.request.headers.get("Origin") is not None:
            return False
        return await self._has_pairing_code(socket)

    async def _is_trusted(self, socket: ServerConnection) -> bool:
        """Check that the caller is a browser extension with the right code."""
        origin = socket.request.headers.get("Origin", "")
        if not origin.startswith("chrome-extension://"):
            return False
        return await self._has_pairing_code(socket)

    async def _has_pairing_code(self, socket: ServerConnection) -> bool:
        """Wait for the hello message and check its pairing code."""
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