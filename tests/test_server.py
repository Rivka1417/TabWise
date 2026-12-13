
import pytest
from mcp_server.errors import (
    ExtensionActionError,
    ExtensionDisconnectedError,
    ExtensionTimeoutError,
)
from mcp_server.server import create_server, parse_args


class FakeBridge:
    """A fake bridge that records requests without connecting to Chrome."""

    def __init__(self, result=None, error=None):
        self.result = result
        self.error = error
        self.calls = []

    async def request(self, action, args=None):
        self.calls.append((action, args))
        if self.error:
            raise self.error
        return self.result


@pytest.fixture
def bridge():
    return FakeBridge(result=[])


@pytest.fixture
def server(bridge):
    return create_server(bridge)


@pytest.mark.asyncio
async def test_server_registers_all_20_tools(server):
    """Verify that all expected MCP tools are registered."""

    expected_tools = {
        "get_open_tabs",
        "get_tab_details",
        "save_workspace",
        "close_tabs",
        "close_unsaved_tabs",
        "get_saved_workspaces",
        "restore_workspace",
        "group_tabs",
        "ungroup_tabs",
        "start_focus",
        "end_focus",
        "find_duplicate_tabs",
        "close_duplicate_tabs",
        "merge_windows",
        "archive_tabs",
        "get_archive",
        "restore_from_archive",
        "start_timer",
        "get_timers",
        "cancel_timer",
    }

    actual_tools = {
        tool.name for tool in await server.list_tools()
    }

    assert actual_tools == expected_tools


@pytest.mark.asyncio
async def test_get_open_tabs_calls_bridge(bridge, server):
    """Verify that get_open_tabs forwards the correct request."""

    await server.call_tool("get_open_tabs", {})

    assert bridge.calls == [
        ("get_open_tabs", None)
    ]

@pytest.mark.asyncio
async def test_get_tab_details_passes_tab_ids_to_bridge(bridge, server):
    """Verify that get_tab_details converts tab_ids to tabIds."""

    await server.call_tool(
        "get_tab_details",
        {"tab_ids": [101, 202]},
    )

    assert bridge.calls == [
        ("get_tab_details", {"tabIds": [101, 202]})
    ]

@pytest.mark.asyncio
async def test_get_open_tabs_handles_bridge_error(server):
    """Verify that bridge errors are returned as structured errors."""

    server_error = ExtensionActionError("Extension connection failed")
    bridge = FakeBridge(error=server_error)
    server = create_server(bridge)

    result = await server.call_tool("get_open_tabs", {})

    assert result.is_error is False
    assert "Extension connection failed" in result.content[0].text

@pytest.mark.asyncio
async def test_get_open_tabs_handles_disconnection():
    """Verify that extension disconnection is handled."""

    bridge = FakeBridge(
        error = ExtensionDisconnectedError()
    )
    server = create_server(bridge)

    result = await server.call_tool("get_open_tabs", {})

    assert result.is_error is False
    assert "Browser extension disconnected" in result.content[0].text

@pytest.mark.asyncio
async def test_get_open_tabs_handles_timeout():
    """Verify that a bridge timeout is handled."""

    bridge = FakeBridge(error=ExtensionTimeoutError())
    server = create_server(bridge)

    result = await server.call_tool("get_open_tabs", {})

    assert result.is_error is False
    assert "did not respond" in result.content[0].text

@pytest.mark.asyncio
async def test_save_workspace_converts_tab_ids_to_camel_case(bridge, server):
    """Verify that save_workspace converts tab_ids to tabIds."""

    await server.call_tool(
        "save_workspace",
        {
            "name": "Shoes",
            "tab_ids": [101, 202],
        },
    )

    assert bridge.calls == [
        (
            "save_workspace",
            {
                "name": "Shoes",
                "tabIds": [101, 202],
                "note": "",
            },
        )
    ]

@pytest.mark.asyncio
async def test_group_tabs_converts_tab_ids_to_camel_case(bridge, server):
    """Verify that group_tabs converts tab_ids to tabIds."""

    await server.call_tool(
        "group_tabs",
        {
            "groups": [
                {
                    "title": "Shoes",
                    "tab_ids": [101, 202],
                    "color": "blue",
                }
            ]
        },
    )

    assert bridge.calls == [
        (
            "group_tabs",
            {
                "groups": [
                    {
                        "title": "Shoes",
                        "color": "blue",
                        "tabIds": [101, 202],
                    }
                ]
            },
        )
    ]

@pytest.mark.asyncio
async def test_get_archive_converts_arguments_to_camel_case(bridge, server):
    """Verify that get_archive converts argument names to camelCase."""

    await server.call_tool(
        "get_archive",
        {
            "older_than_days": 30,
            "limit": 50,
        },
    )

    assert bridge.calls == [
        (
            "get_archive",
            {
                "olderThanDays": 30,
                "limit": 50,
            },
        )
    ]

@pytest.mark.asyncio
async def test_start_timer_passes_tab_ids(bridge, server):
    """Verify that start_timer passes tab IDs in camelCase."""

    await server.call_tool(
        "start_timer",
        {
            "name": "Shoes",
            "tab_ids": [101, 202],
            "minutes": 30,
        },
    )

    assert bridge.calls == [
        (
            "start_timer",
            {
                "name": "Shoes",
                "tabIds": [101, 202],
                "minutes": 30,
            },
        )
    ]

@pytest.mark.parametrize(
    "tool, arguments, expected",
    [
        ("close_tabs", {"tab_ids": [1]}, {"tabIds": [1]}),
        ("close_unsaved_tabs", {"tab_ids": [1]}, {"tabIds": [1]}),
        ("get_saved_workspaces", {}, None),
        ("restore_workspace", {"workspace_id": "w1"}, {"workspaceId": "w1"}),
        ("ungroup_tabs", {}, {"tabIds": None}),
        ("start_focus", {"keep_tab_ids": [1]}, {"keepTabIds": [1]}),
        ("end_focus", {}, None),
        ("find_duplicate_tabs", {}, None),
        ("close_duplicate_tabs", {"tab_ids": [1]}, {"tabIds": [1]}),
        ("merge_windows", {}, None),
        ("archive_tabs", {"tab_ids": [1]}, {"tabIds": [1], "note": ""}),
        ("restore_from_archive", {"archive_ids": ["a1"]}, {"archiveIds": ["a1"]}),
        ("get_timers", {}, None),
        ("cancel_timer", {"name": "Shoes"}, {"name": "Shoes"}),
    ],
)
@pytest.mark.asyncio
async def test_tool_forwards_request(bridge, server, tool, arguments, expected):
    await server.call_tool(tool, arguments)

    assert bridge.calls == [(tool, expected)]

def test_parse_args_defaults_to_stdio():
    args = parse_args([])

    assert args.http is False

def test_parse_args_accepts_http_and_port():
    args = parse_args(["--http", "--port", "9000"])

    assert args.http is True
    assert args.port == 9000
