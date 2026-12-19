# TabWise

> Manage your browser tabs by talking to your AI assistant.

TabWise is a [Model Context Protocol](https://modelcontextprotocol.io) (MCP) server
paired with a Manifest V3 browser extension. It lets an AI assistant see, organize,
save and clean up your open tabs, with no extra buttons or control pages.

## Table of Contents
- [Features](#features)
- [Architecture](#architecture)
- [Compatibility](#compatibility)
- [Project Structure](#project-structure)
- [Requirements](#requirements)
- [Installation](#installation)
- [Usage](#usage)
- [Tools](#tools)
- [Limits and Configuration](#limits-and-configuration)
- [Testing](#testing)
- [Security and Privacy](#security-and-privacy)
- [Troubleshooting](#troubleshooting)
- [Design Decisions](#design-decisions)
- [Known Limitations](#known-limitations)

## Features
- **Organize:** named and colored tab groups, focus mode, window merging
- **Save:** named workspaces that can be reopened later
- **Archive:** set tabs aside with a note and restore them into their groups
- **Clean up:** duplicate detection with a second safety check before closing
- **Timers:** save and close a topic when time is up
- **Broken pages:** report "page not found" tabs after restoring

## Architecture
```
AI client  <-- MCP (stdio / HTTP) -->  Python server
                                            |
                              WebSocket (127.0.0.1:8765)
                                            |
                                    Browser extension  -->  Tabs
```
| Layer | Responsibility |
|---|---|
| `server.py` | Defines the MCP tools and validates input |
| `bridge.py` | Authenticates the extension, matches requests to responses and relays requests of other TabWise servers |
| `errors.py` | Error hierarchy shared by the bridge and the server |
| `background.js` | Wires the services and maps actions to them |
| `services/` | Browser logic, one area per file |
| `storage/` | Shared storage base class and workspace storage |

## Compatibility
| Client | Status |
|---|---|
| Claude Desktop (stdio) | Supported and tested |
| Other desktop MCP clients that start local stdio servers | Expected to work, not tested |
| Web chats (claude.ai, ChatGPT, Gemini, ...) | Not supported, see below |
| Chrome / Edge 120+ | Supported (Manifest V3, Chromium) |
| Firefox, Safari | Not supported |

Web chats connect to MCP servers over the internet, which usually requires a public
HTTPS address. The `--http` mode listens on your computer only and has no
authentication, so it must not be exposed to the internet. Connecting a web chat
through a tunnel was tried and not verified.

## Project Structure
```
TabWise/
├── extension/
│   ├── manifest.json
│   ├── background.js          # Entry point
│   ├── constants.js           # Shared constants
│   ├── config.js              # Pairing code (generated, not in Git)
│   ├── connection/
│   │   └── connection.js      # WebSocket client
│   ├── storage/
│   │   ├── baseStorage.js     # Shared storage base class
│   │   └── storage.js         # Workspace storage
│   └── services/
│       ├── tabs.js            # Tab operations
│       ├── groups.js          # Groups and focus mode
│       ├── windows.js         # Window merging
│       ├── workspaces.js      # Save and restore
│       ├── archive.js         # Archive
│       ├── duplicates.js      # Duplicate detection
│       ├── timers.js          # Topic timers
│       └── brokenPages.js     # "Page not found" detection
├── mcp_server/
│   ├── server.py              # MCP server and command line
│   ├── errors.py              # Error hierarchy
│   ├── settings.py            # Ports, timeouts and argument limits
│   ├── bridge/bridge.py       # WebSocket bridge
│   └── security/pairing.py    # Pairing code
├── tests/
│   ├── test_server.py
│   ├── test_bridge.py
│   ├── test_pairing.py
│   ├── test_errors.py
│   ├── extension.test.js
│   ├── services.test.js
│   ├── windows.test.js
│   ├── brokenPages.test.js
│   └── check_server.py        # Manual end-to-end check
├── pyproject.toml
├── pytest.ini
├── requirements.txt
└── README.md
```

## Requirements
- Python 3.10+
- Chrome or Edge 120+
- An MCP client, such as Claude Desktop
- Node.js 20+ (only for extension tests)

## Installation
1. Clone the repository and install it in editable mode:
   ```bash
   git clone https://github.com/rivka1417/TabWise.git
   cd TabWise
   pip install -e .
   ```
2. Run the server once to generate `extension/config.js`, then stop it with Ctrl+C:
   ```bash
   python -m mcp_server.server
   ```
3. Open `chrome://extensions` (or `edge://extensions`), enable **Developer mode**,
   click **Load unpacked** and select the `extension` folder.
4. Add the server to `claude_desktop_config.json`:
   ```json
   {
     "mcpServers": {
       "tabwise": {
         "command": "python",
         "args": ["-m", "mcp_server.server"]
       }
     }
   }
   ```
   Use the same Python where you ran `pip install -e .`. If needed, put its full
   path in `command`.
5. Fully restart Claude Desktop.

## Usage
Ask in plain language:
- "What tabs are open?"
- "Group my tabs by topic."
- "Save the shoe tabs as a workspace and close them."
- "Keep only my study tabs."
- "Close duplicate tabs."
- "Give me 20 minutes on these news tabs."

Command line options:
```bash
python -m mcp_server.server                      # stdio (default)
python -m mcp_server.server --http               # HTTP on port 8000, local use only
python -m mcp_server.server --http --port 9000   # HTTP on a custom port
```

## Tools
| Category | Tool | Description |
|---|---|---|
| Tabs | `get_open_tabs` | List open tabs |
| Tabs | `get_tab_details` | Full title and URL |
| Tabs | `close_tabs` | Close saved tabs |
| Tabs | `close_unsaved_tabs` | Close without saving |
| Workspaces | `save_workspace` | Save tabs under a name |
| Workspaces | `get_saved_workspaces` | List workspaces |
| Workspaces | `restore_workspace` | Reopen a workspace |
| Groups | `group_tabs` | Create named groups |
| Groups | `ungroup_tabs` | Remove groups |
| Focus | `start_focus` | Set other tabs aside |
| Focus | `end_focus` | Bring them back |
| Duplicates | `find_duplicate_tabs` | Find duplicates |
| Duplicates | `close_duplicate_tabs` | Close extra copies |
| Windows | `merge_windows` | Merge into one window |
| Archive | `archive_tabs` | Archive and close |
| Archive | `get_archive` | List the archive |
| Archive | `restore_from_archive` | Restore items |
| Timers | `start_timer` | Start a timer |
| Timers | `get_timers` | Show time left |
| Timers | `cancel_timer` | Cancel a timer |

## Limits and Configuration
Server limits live in `mcp_server/settings.py`. Extension limits live in
`extension/constants.js`.

| Setting | Value |
|---|---|
| Bridge port | 8765 |
| HTTP mode port (`--http --port N`) | 8000 |
| Request timeout | 40 seconds |
| Archive size | 500 items |
| Items per restore | 50 |
| Tabs per details request | 20 |
| Page load check timeout | 8 seconds |
| Minimum timer | 1 minute |

## Testing
```bash
pip install -e ".[dev]"
python -m pytest                       # Server and bridge
node --test                            # Extension logic
python tests/check_server.py           # Read-only end-to-end check
```
The last command needs the browser running with the extension loaded.
The same tests run on every push through GitHub Actions.

## Security and Privacy
- The bridge listens on localhost only and requires a browser extension origin and a pairing code.
- Several servers can run at once: the first owns the port and relays for the others, which must send the same pairing code. Web pages are rejected.
- Never commit `extension/config.js`.
- Tab titles and URLs are sent to the AI assistant you use.
- Private (incognito) tabs are excluded.
- `--http` mode has no authentication. Do not expose it to the internet.

## Troubleshooting
| Problem | Solution |
|---|---|
| "The browser extension did not respond" | Check that the extension is enabled, then reload it |
| `ModuleNotFoundError: mcp_server` | Run `pip install -e .` with the same Python that the client uses |
| "The bridge port is used by another program or an older TabWise server" | Fully restart the AI client. If it continues, close the program that uses port 8765 |
| Extension fails to load | Run the server once to create `config.js` |
| Changes not applied | Reload the extension and restart the AI client |

## Design Decisions
Each decision lists the options, what was chosen and why.

### 1. Python MCP server plus a separate extension
- **Options:** everything inside the extension, or a separate MCP server.
- **Chosen:** a Python server and a browser extension.
- **Why:** MCP clients start servers as local processes. A browser extension cannot be
  such a server, but only it can access the tabs. Each part does what only it can do.

### 2. WebSocket between the server and the extension
- **Options:** local WebSocket, Native Messaging, or HTTP polling.
- **Chosen:** WebSocket on `127.0.0.1`.
- **Why:** it is two-way, so the server can send requests without polling. Native
  Messaging needs a separate registration on each operating system, which makes
  installation harder.

### 3. Origin check and pairing code
- **Options:** no check, origin check only, or origin check and a pairing code.
- **Chosen:** both.
- **Why:** any web page can try to connect to localhost. The random code is created on
  first run, and `config.js` is not committed to Git.

### 4. Archive separate from workspaces
- **Options:** one storage mechanism, or two.
- **Chosen:** two.
- **Why:** a workspace is a named topic that tabs are added to. An archive item is a
  single tab with a note and its original group, can be filtered by age, and returns to
  its group. The archive is limited to 500 items.

### 5. Second check before closing duplicates
- **Options:** trust the list from the AI, or check again in the extension.
- **Chosen:** the extension checks every id again.
- **Why:** the AI can make mistakes. The check guarantees that a unique tab is never
  closed, even if a wrong id is sent.

### 6. Errors returned as `{"ok": false}`
- **Options:** raise an MCP error, or return a normal answer with an error field.
- **Chosen:** a normal answer.
- **Why:** the AI reads the message and explains it to the user, instead of receiving a
  generic failure.

### 7. Packaging with `pyproject.toml`
- **Options:** change `sys.path` in the code, or install the package properly.
- **Chosen:** `pip install -e .` and `python -m mcp_server.server`.
- **Why:** it is the standard way. The code stays clean and imports work from any folder.

### 8. Errors that inherit from built-in errors
- **Options:** completely new exceptions, or exceptions that also inherit from
  `TimeoutError` and `ConnectionError`.
- **Chosen:** multiple inheritance with a common `TabWiseError`.
- **Why:** all errors can be caught at once through `TabWiseError`, and existing code and
  tests keep working.

## Known Limitations
- Web chats and remote MCP connections are not supported (see [Compatibility](#compatibility)).
- Only Chromium browsers (Chrome, Edge) are supported.
- Timers and the archive depend on the browser running; timers are rebuilt after a restart.
- Responses from the extension are plain dictionaries and are not validated by the server.