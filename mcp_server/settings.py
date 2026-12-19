"""Server settings and limits for tool arguments."""

HOST = "127.0.0.1"
BRIDGE_PORT = 8765  # Must match BRIDGE_URL in extension/constants.js
HTTP_PORT = 8000
REQUEST_TIMEOUT = 40  # Seconds to wait for the extension to answer
HELLO_TIMEOUT = 5  # Seconds the extension has to send its pairing code
RELAY_MARGIN = 5  # Extra seconds for an answer relayed by another TabWise server
MAX_MESSAGE_SIZE = 10 * 1024 * 1024

# Limits for tool arguments
MAX_NAME_LENGTH = 80
MAX_GROUP_TITLE_LENGTH = 40
MAX_DETAIL_TABS = 20  # Must match MAX_DETAIL_TABS in extension/constants.js
MAX_ARCHIVE_LIMIT = 200
MAX_RESTORE_ITEMS = 50