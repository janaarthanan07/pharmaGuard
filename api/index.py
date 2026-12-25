"""Vercel Serverless Function entrypoint for the INTERACTX Python backend."""

from __future__ import annotations

import importlib.util
import os
import tempfile
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
SERVER_PATH = ROOT_DIR / "back end" / "server.py"

spec = importlib.util.spec_from_file_location("interactx_server", SERVER_PATH)
if spec is None or spec.loader is None:
    raise RuntimeError(f"Unable to load backend server module from {SERVER_PATH}")

_server = importlib.util.module_from_spec(spec)
spec.loader.exec_module(_server)

_server.load_dotenv(_server.ENV_PATH)
if os.environ.get("VERCEL"):
    _server.DB_PATH = Path(tempfile.gettempdir()) / "interactx.db"
_server.init_db()

class handler(_server.InteractxHandler):
    """Vercel Python serverless HTTP handler."""
    pass
