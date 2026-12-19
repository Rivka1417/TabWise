"""Errors raised while talking to the browser extension."""

import asyncio


class TabWiseError(Exception):
    """Base class for all TabWise errors."""


class ExtensionTimeoutError(TabWiseError, asyncio.TimeoutError):
    """The extension did not answer in time."""

    def __init__(self, message: str = "The browser extension did not respond.") -> None:
        super().__init__(message)


class ExtensionDisconnectedError(TabWiseError, ConnectionError):
    """The extension disconnected before it answered."""

    def __init__(self, message: str = "Browser extension disconnected") -> None:
        super().__init__(message)


class BridgeUnavailableError(TabWiseError, ConnectionError):
    """Another process holds the bridge port and cannot relay requests."""

    def __init__(
        self,
        message: str = (
            "The bridge port is used by another program or an older TabWise server. "
            "Fully restart the AI client and try again."
        ),
    ) -> None:
        super().__init__(message)


class ExtensionActionError(TabWiseError, RuntimeError):
    """The extension received the request but the action failed."""