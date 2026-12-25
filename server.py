"""Vercel root entrypoint for INTERACTX."""

from __future__ import annotations

import importlib.util
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent
SERVER_PATH = ROOT_DIR / "back end" / "server.py"

spec = importlib.util.spec_from_file_location("interactx_server", SERVER_PATH)
if spec is None or spec.loader is None:
    raise RuntimeError(f"Unable to load backend server module from {SERVER_PATH}")

_server = importlib.util.module_from_spec(spec)
spec.loader.exec_module(_server)

handler = _server.handler

if __name__ == "__main__":
    _server.main()
