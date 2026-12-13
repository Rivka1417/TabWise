"""TabWise MCP server: exposes browser actions as tools for an AI assistant."""

import argparse
import asyncio
from collections.abc import Awaitable, Callable
from typing import Annotated, Literal

from mcp.server import MCPServer
from pydantic import BaseModel, Field

from mcp_server.bridge.bridge import ExtensionBridge
from mcp_server.errors import TabWiseError
from mcp_server.security.pairing import load_pairing_code
from mcp_server.settings import (
    HTTP_PORT,
    MAX_ARCHIVE_LIMIT,
    MAX_DETAIL_TABS,
    MAX_GROUP_TITLE_LENGTH,
    MAX_NAME_LENGTH,
    MAX_RESTORE_ITEMS,
)

Ask = Callable[..., Awaitable[dict]]

TabIds = Annotated[list[int], Field(min_length=1, description="Tab ids from get_open_tabs")]
Name = Annotated[str, Field(min_length=1, max_length=MAX_NAME_LENGTH, description="Topic name chosen by the user")]
DetailTabIds = Annotated[
    list[int],
    Field(min_length=1, max_length=MAX_DETAIL_TABS, description="Ids of tabs that need more detail"),
]

OlderThanDays = Annotated[
    int,
    Field(ge=1, description="Only items archived at least this many days ago"),
]
ArchiveLimit = Annotated[
    int,
    Field(ge=1, le=MAX_ARCHIVE_LIMIT, description="Maximum number of items to return"),
]

GroupColor = Literal[
    "grey", "blue", "red", "yellow", "green", "pink", "purple", "cyan", "orange"
]


class TabGroup(BaseModel):
    """One group to create: a title, a color and the tabs it holds."""

    title: str = Field(min_length=1, max_length=MAX_GROUP_TITLE_LENGTH, description="Short topic name")
    tab_ids: TabIds
    color: GroupColor | None = None

    def to_extension(self) -> dict:
        """Convert to the field names the extension expects."""
        return {"title": self.title, "color": self.color, "tabIds": self.tab_ids}

def _make_ask(bridge: ExtensionBridge) -> Ask:
    """Return a function that sends one action to the extension."""

    async def ask(action: str, key: str, args: dict | None = None) -> dict:
        """Send a request to the extension and wrap the answer uniformly."""
        try:
            result = await bridge.request(action, args)
        except TabWiseError as error:
            return {"ok": False, "error": str(error)}
        return {"ok": True, key: result}

    return ask

def create_server(bridge: ExtensionBridge) -> MCPServer:
    """Create the MCP server and register all of its tools."""
    mcp = MCPServer("TabWise")
    ask = _make_ask(bridge)
    for register in (
            _register_workspace_tools,
            _register_group_tools,
            _register_cleanup_tools,
            _register_archive_tools,
            _register_timer_tools,
    ):
        register(mcp, ask)
    return mcp

def _register_workspace_tools(mcp: MCPServer, ask: Ask) -> None:
    """Tools for reading tabs and saving or restoring workspaces."""
    @mcp.tool()
    async def get_open_tabs() -> dict:
        """List the tabs currently open in the user's browser.

        Returns the id, title, URL, window id and active state of each tab.
        Grouped tabs also have a "group" field with the group name.
        Titles and URLs are shortened. If the topic of a tab is unclear,
        call get_tab_details for that tab only instead of guessing.
        A title ending in "..." was cut and may hide the real topic.
        """
        return await ask("get_open_tabs", "tabs")

    @mcp.tool()
    async def get_tab_details(tab_ids: DetailTabIds) -> dict:
        """Get the full title and full URL of specific tabs.

        Use only for tabs that get_open_tabs did not explain well enough,
        for example a long product page title that was cut off.
        """
        return await ask("get_tab_details", "details", {"tabIds": tab_ids})

    @mcp.tool()
    async def save_workspace(name: Name, tab_ids: TabIds, note: str = "") -> dict:
        """Save open tabs as a named workspace. Does not close them.

        Call get_open_tabs first and pick only the tabs that match the topic.
        Saving with an existing name adds the tabs to that workspace.
        """
        args = {"name": name, "tabIds": tab_ids, "note": note}
        return await ask("save_workspace", "saved", args)

    @mcp.tool()
    async def close_tabs(tab_ids: TabIds) -> dict:
        """Close tabs that were already saved with save_workspace.

        Unless the user explicitly asked to close these tabs, list them
        and ask for confirmation before calling this tool.
        To bring archived tabs back, use restore_from_archive.
        To close tabs without saving them, use close_unsaved_tabs.
        """
        return await ask("close_tabs", "closed", {"tabIds": tab_ids})

    @mcp.tool()
    async def close_unsaved_tabs(tab_ids: TabIds) -> dict:
        """Close tabs without saving them. They cannot be restored by TabWise.

        Use only when the user explicitly asked to close these tabs without
        saving, for example a broken page. In any other case, list the tabs
        and wait for confirmation before calling this tool.
        Pinned tabs are skipped and listed in "skipped"; tell the user about
        them and about any "missing" ids.
        """

        return await ask("close_unsaved_tabs", "result", {"tabIds": tab_ids})

    @mcp.tool()
    async def get_saved_workspaces() -> dict:
        """List the saved workspaces with their ids, notes and tab titles."""
        return await ask("get_saved_workspaces", "workspaces")

    @mcp.tool()
    async def restore_workspace(workspace_id: str) -> dict:
        """Reopen the tabs of a saved workspace.
        Call get_saved_workspaces first to find the workspace id.
        Pages listed in "broken" look like "page not found". They stay open:
        show them to the user and ask whether to close them
        (with close_unsaved_tabs) or keep them.
        """
        args = {"workspaceId": workspace_id}
        return await ask("restore_workspace", "restored", args)

def _register_group_tools(mcp: MCPServer, ask: Ask) -> None:
    """Tools for tab groups and focus mode."""
    @mcp.tool()
    async def group_tabs(groups: Annotated[list[TabGroup], Field(min_length=1)]) -> dict:
        """
        Organize open tabs into named, colored tab groups.
        Call get_open_tabs first and decide the topics from titles and URLs.
        If the topic of a tab is unclear, call get_tab_details for it first.
        If it is still unclear, leave that tab out of every group and tell
        the user which tabs were left ungrouped. Do not guess.
        Keep existing group names and add new tabs to the matching group.
        Rename or reorganize existing groups only if the user asks.
        To rename a group, send all of its tabs with the new title.
        Send all groups in one call. Pinned tabs are skipped.
        """
        args = {"groups": [group.to_extension() for group in groups]}
        return await ask("group_tabs", "result", args)

    @mcp.tool()
    async def ungroup_tabs(tab_ids: TabIds | None = None) -> dict:
        """Remove tabs from their groups. Omit tab_ids to ungroup all tabs.

        To leave focus mode use end_focus instead.
        """
        return await ask("ungroup_tabs", "result", {"tabIds": tab_ids})

    @mcp.tool()
    async def start_focus(keep_tab_ids: TabIds) -> dict:
        """Start focus mode: keep these tabs and move all others aside.

        The other tabs go into a collapsed group. Nothing is closed.
        Call get_open_tabs first and keep only the tabs matching the goal.
        """
        return await ask("start_focus", "result", {"keepTabIds": keep_tab_ids})

    @mcp.tool()
    async def end_focus() -> dict:
        """End focus mode and restore the previous tab groups."""
        return await ask("end_focus", "result")

def _register_cleanup_tools(mcp: MCPServer, ask: Ask) -> None:
    """Tools for duplicate tabs and window merging."""
    @mcp.tool()
    async def find_duplicate_tabs() -> dict:
        """Find open tabs that show the same page, across all windows.
        Read-only: nothing is closed. Each result has a tab to keep and
        extra copies that can be closed. Tracking parameters are ignored;
        query parameters and #fragments still count
        Show the user the list and offer to close the extra copies.
        """
        return await ask("find_duplicate_tabs", "duplicates")

    @mcp.tool()
    async def close_duplicate_tabs(tab_ids: TabIds) -> dict:
        """Close extra copies of duplicate tabs. Nothing is saved.

        Send only ids from the "extras" lists of find_duplicate_tabs.
        The extension checks every id again and skips tabs that are
        not duplicates, so unique tabs are never closed.
        Unless the user explicitly asked to close duplicates, list the
        tabs and ask for confirmation before calling this tool.
        """
        return await ask("close_duplicate_tabs", "result", {"tabIds": tab_ids})
    
    @mcp.tool()
    async def merge_windows() -> dict:
        """Merge all regular browser windows into one window.

        Use only when the user explicitly asks to merge windows, never as
        part of grouping or organizing tabs. The window with the most tabs
        is kept. Pinned tabs stay pinned, groups keep their names and
        colors, and groups with the same name are combined. Private
        (incognito) windows are never touched. Windows left empty are
        closed. With a single window nothing changes.
        Tell the user the summary, including any window listed in "failed".
        """
        return await ask("merge_windows", "result")

def _register_archive_tools(mcp: MCPServer, ask: Ask) -> None:
    """Tools for the archive."""
    @mcp.tool()
    async def archive_tabs(tab_ids: TabIds, note: str = "") -> dict:
        """Save tabs to the archive and close them, so they can come back later.

        Use when the user wants to set tabs aside but plans to return to them,
        for example "I ordered shoes, I don't need these until further notice".
        If the user only wants tabs closed, do not use the archive.
        If it is unclear whether to close, archive or just collapse the tabs
        (for example "these tabs bother me"), ask one short question. Do not guess.
        Put the reason in "note", in the user's own words.
        Pinned, active and non-web tabs are skipped and listed in "skipped"
        with a reason; tell the user about them and about any "missing" ids.
        Unless the user explicitly asked to archive these tabs, list them
        and ask for confirmation before calling this tool.
        """
        args = {"tabIds": tab_ids, "note": note}
        return await ask("archive_tabs", "result", args)

    @mcp.tool()
    async def get_archive(
        older_than_days: OlderThanDays | None = None,
        limit: ArchiveLimit = 50,
    ) -> dict:
        """List archived tabs, newest first. Read-only: nothing is restored or removed.

        Each item has an id, title, URL, archive time, group name and note.
        "total" is the number of matching items, which may be larger than
        the number returned. Use older_than_days to find items that were
        archived a long time ago.
        To reopen items, call restore_from_archive with their ids.
        """
        args = {"olderThanDays": older_than_days, "limit": limit}
        return await ask("get_archive", "archive", args)

    @mcp.tool()
    async def restore_from_archive(
        archive_ids: Annotated[
            list[str],
            Field(min_length=1, max_length=MAX_RESTORE_ITEMS, description="Item ids from get_archive"),
        ],
    ) -> dict:
        """Reopen archived tabs and remove them from the archive.

        Call get_archive first to find the ids. Tabs return to their original
        group if a group with that name is open in the window, otherwise the
        group is created again. Failed items stay in the archive and are listed
        in "failed"; tell the user about them.
        Unless the user explicitly asked to restore, list the items and ask
        for confirmation before calling this tool.
        Pages listed in "broken" look like "page not found". They stay open:
        show them to the user and ask whether to close them
        (with close_unsaved_tabs) or keep them.
        """
        return await ask("restore_from_archive", "result", {"archiveIds": archive_ids})

def _register_timer_tools(mcp: MCPServer, ask: Ask) -> None:
    """Tools for topic timers."""
    @mcp.tool()
    async def start_timer(
        name: Name,
        tab_ids: TabIds,
        minutes: Annotated[int, Field(ge=1, description="Minutes until the tabs close")],
    ) -> dict:
        """Start a timer that saves and closes these tabs when time is up.

        Call get_open_tabs first and pick only the tabs that match the topic.
        The tabs are saved as a workspace with the timer's name, so they can
        be reopened with restore_workspace. A timer with an existing name
        is replaced.
        """
        args = {"name": name, "tabIds": tab_ids, "minutes": minutes}
        return await ask("start_timer", "timer", args)

    @mcp.tool()
    async def get_timers() -> dict:
        """List active timers and the exact time left on each (minutes:seconds)."""
        return await ask("get_timers", "timers")

    @mcp.tool()
    async def cancel_timer(name: Name) -> dict:
        """Cancel a timer. Its tabs stay open."""
        return await ask("cancel_timer", "result", {"name": name})



def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    """Read the command line options."""
    parser = argparse.ArgumentParser(prog="tabwise", description="TabWise MCP server")
    parser.add_argument(
        "--http",
        action="store_true",
        help="serve MCP over HTTP instead of stdio (no authentication)",
    )
    parser.add_argument(
        "--port",
        type=int,
        default=HTTP_PORT,
        help=f"HTTP port, used only with --http (default: {HTTP_PORT})",
    )
    return parser.parse_args(argv)


async def main(args: argparse.Namespace) -> None:
    """Start the extension bridge, then serve MCP over stdio or HTTP."""
    bridge = ExtensionBridge(load_pairing_code())
    await bridge.start()
    mcp = create_server(bridge)
    try:
        if args.http:
            await mcp.run_streamable_http_async(port=args.port)
        else:
            await mcp.run_stdio_async()
    finally:
        await bridge.stop()


def run(argv: list[str] | None = None) -> None:
    """Command line entry point."""
    asyncio.run(main(parse_args(argv)))


if __name__ == "__main__":
    run()