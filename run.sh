#!/usr/bin/env sh
set -eu
cd "$(dirname "$0")"

if [ ! -x .venv/bin/python ]; then
    python3 -m venv .venv
fi

if ! .venv/bin/python -c '
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path

from pip._vendor.packaging.requirements import Requirement

try:
    for line in Path("requirements.txt").read_text().splitlines():
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        requirement = Requirement(line)
        if version(requirement.name) not in requirement.specifier:
            raise SystemExit(1)
except PackageNotFoundError:
    raise SystemExit(1)
'; then
    .venv/bin/python -m pip install -r requirements.txt
fi

.venv/bin/python -m pytest -q
exec .venv/bin/python -m uvicorn app:app --host 127.0.0.1 --port 8000
