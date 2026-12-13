import asyncio

import pytest

from mcp_server.errors import (
    ExtensionActionError,
    ExtensionDisconnectedError,
    ExtensionTimeoutError,
    TabWiseError,
)


@pytest.mark.parametrize(
    "error, builtin",
    [
        (ExtensionTimeoutError(), asyncio.TimeoutError),
        (ExtensionDisconnectedError(), ConnectionError),
        (ExtensionActionError("failed"), RuntimeError),
    ],
)
def test_errors_are_tabwise_and_builtin_errors(error, builtin):
    assert isinstance(error, TabWiseError)
    assert isinstance(error, builtin)


def test_errors_have_readable_messages():
    assert "did not respond" in str(ExtensionTimeoutError())
    assert "disconnected" in str(ExtensionDisconnectedError())
    assert str(ExtensionActionError("failed")) == "failed"