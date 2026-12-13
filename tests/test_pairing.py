import pytest

from mcp_server.security.pairing import load_pairing_code


def test_creates_code_on_first_use(tmp_path):
    config = tmp_path / "config.js"

    code = load_pairing_code(config)

    assert len(code) == 32
    assert load_pairing_code(config) == code


def test_broken_config_raises(tmp_path):
    config = tmp_path / "config.js"
    config.write_text("", encoding="utf-8")

    with pytest.raises(ValueError):
        load_pairing_code(config)