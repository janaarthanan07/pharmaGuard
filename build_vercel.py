"""Prepare public/ static assets and data.js for Vercel Python deployment."""

import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent
FRONTEND = ROOT / "front end"
PUBLIC = ROOT / "public"
BACKEND_DATA = ROOT / "back end" / "front end" / "data.js"

if PUBLIC.exists():
    shutil.rmtree(PUBLIC)
shutil.copytree(FRONTEND, PUBLIC)

BACKEND_DATA.parent.mkdir(parents=True, exist_ok=True)
shutil.copy2(FRONTEND / "data.js", BACKEND_DATA)
print(f"Copied {FRONTEND} -> {PUBLIC} and {BACKEND_DATA}")
