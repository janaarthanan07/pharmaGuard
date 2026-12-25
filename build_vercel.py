"""Prepare static frontend assets for Vercel Python deployment."""

import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent
FRONTEND = ROOT / "front end"
PUBLIC = ROOT / "public"
BACKEND_FRONTEND = ROOT / "back end" / "front end"

for target in (PUBLIC, BACKEND_FRONTEND):
    if target.exists():
        shutil.rmtree(target)
    shutil.copytree(FRONTEND, target)
    print(f"Copied {FRONTEND} -> {target}")
