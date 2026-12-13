"""Manual check: act as an AI client and call the TabWise MCP server.

Only read-only tools are called, so running this never changes the browser.
"""

import asyncio
import json
import sys
from pathlib import Path

from mcp import Client, StdioServerParameters

PROJECT_ROOT = Path(__file__).resolve().parent.parent

server = StdioServerParameters(
    command=sys.executable,
    args=["-m", "mcp_server.server"],
    cwd=str(PROJECT_ROOT),
)

EXPECTED_TOOLS = {
    "get_open_tabs",
    "get_tab_details",
    "save_workspace",
    "close_tabs",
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
    "close_unsaved_tabs",
    "start_timer",
    "get_timers",
    "cancel_timer",
}

DETAIL_SAMPLE_SIZE = 2


class CheckFailed(Exception):
    """Raised when a check fails; the run stops at the first failure."""


async def call_tool(client: Client, name: str, args: dict | None = None) -> dict:
    """Call a tool and return its answer, or raise CheckFailed."""
    result = await client.call_tool(name, args or {})
    if result.is_error:
        raise CheckFailed(f"{name}: {result.content[0].text}")

    answer = json.loads(result.content[0].text)
    if not answer["ok"]:
        raise CheckFailed(f"{name}: {answer['error']}")
    return answer


async def check_tool_list(client: Client) -> None:
    """Compare the tools the server exposes with the expected set."""
    listing = await client.list_tools()
    actual = {tool.name for tool in listing.tools}
    missing = EXPECTED_TOOLS - actual
    extra = actual - EXPECTED_TOOLS

    if missing or extra:
        raise CheckFailed(f"tool list differs. missing: {sorted(missing)}, extra: {sorted(extra)}")
    print(f"OK  tool list ({len(actual)} tools)")


async def check_open_tabs(client: Client) -> list[dict]:
    """Call get_open_tabs and return the tabs for the next checks."""
    tabs = (await call_tool(client, "get_open_tabs"))["tabs"]
    print(f"OK  get_open_tabs ({len(tabs)} tabs)")
    for tab in tabs:
        print(f"    - {tab['title']}")
    return tabs


async def check_tab_details(client: Client, tabs: list[dict]) -> None:
    """Ask for the full details of the first few tabs."""
    if not tabs:
        print("--  get_tab_details skipped (no open tabs)")
        return

    ids = [tab["id"] for tab in tabs[:DETAIL_SAMPLE_SIZE]]
    details = (await call_tool(client, "get_tab_details", {"tab_ids": ids}))["details"]
    print(f"OK  get_tab_details ({len(details['tabs'])} returned, {len(details['missing'])} missing)")
    for tab in details["tabs"]:
        print(f"    - {tab['title']}")


async def check_duplicates(client: Client) -> None:
    """Look for duplicate tabs (read-only, nothing is closed)."""
    duplicates = (await call_tool(client, "find_duplicate_tabs"))["duplicates"]
    print(f"OK  find_duplicate_tabs ({len(duplicates['groups'])} groups)")


async def check_workspaces(client: Client) -> None:
    """List the saved workspaces."""
    workspaces = (await call_tool(client, "get_saved_workspaces"))["workspaces"]
    print(f"OK  get_saved_workspaces ({len(workspaces)} workspaces)")

async def check_archive(client: Client) -> None:
    """List a few archive items (read-only, nothing is restored or removed)."""
    archive = (await call_tool(client, "get_archive", {"limit": 5}))["archive"]
    print(f"OK  get_archive ({len(archive['items'])} shown, {archive['total']} total)")

async def main() -> None:
    """Start the server and run all read-only checks, stopping at the first failure."""
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

    async with Client(server) as client:
        try:
            await check_tool_list(client)

            print("Calling the extension (may take up to 30 seconds)...")
            tabs = await check_open_tabs(client)
            await check_tab_details(client, tabs)
            await check_duplicates(client)
            await check_workspaces(client)
            await check_archive(client)
        except CheckFailed as error:
            print(f"FAIL {error}")
            return

    print("All checks passed.")


if __name__ == "__main__":
    asyncio.run(main())