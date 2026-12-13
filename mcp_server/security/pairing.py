"""Pairing code management: ensures only our extension can connect."""

import secrets

from pathlib import Path

import re

CONFIG_FILE = Path(__file__).resolve().parents[2] / "extension" / "config.js"

def load_pairing_code(config_file: Path = CONFIG_FILE) -> str:
    """Return the pairing code, creating it on first use."""
    if not config_file.exists():
        _create_config(config_file)

    content = config_file.read_text(encoding="utf-8")

    match = re.search(r'PAIRING_CODE\s*=\s*"([^"]+)"', content)
    if not match:
        raise ValueError(f"No pairing code in {config_file}. Delete the file and restart.")
    return match.group(1)


def _create_config(config_file: Path) -> None:
    """Generate a random pairing code and save it for the extension."""
    code = secrets.token_hex(16)

    config_file.write_text(f'const PAIRING_CODE = "{code}";\n', encoding="utf-8")