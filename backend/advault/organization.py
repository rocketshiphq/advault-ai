"""Deployment settings (README.md, "Configure your organization").

Each setting comes from its environment variable (backend/deploy.sh sets them on Cloud Run from the
organization configuration). For local runs, an unset variable falls back to the JSON file named by
ADVAULT_ORGANIZATION_FILE, else organization.json at the repository root. Anything still unset is neutral:
no sign-in domain, no web origins and no extra media sources.
"""
from __future__ import annotations

import json
import os
from functools import lru_cache
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


@lru_cache(maxsize=4)
def _load(source: str | None) -> dict:
    if not source:
        return {}
    data = json.loads(Path(source).read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError(f"{source} must contain a JSON object")
    return data


def load() -> dict:
    named = os.environ.get("ADVAULT_ORGANIZATION_FILE")
    if named is not None:
        return _load(named or None)
    candidate = ROOT / "organization.json"
    return _load(str(candidate) if candidate.is_file() else None)


def lookup(key: str, default=None):
    node = load()
    for part in key.split("."):
        if not isinstance(node, dict) or part not in node:
            return default
        node = node[part]
    return default if node in (None, "", []) else node


def setting(env: str, key: str | None = None, default: str = "") -> str:
    """The environment variable, else the organization file's value, else the default."""
    value = os.environ.get(env)
    if value is not None:
        return value
    found = lookup(key) if key else None
    if isinstance(found, list):
        return ",".join(str(x) for x in found)
    return default if found is None else str(found)


def setting_list(env: str, key: str | None = None) -> tuple[str, ...]:
    return tuple(x.strip() for x in setting(env, key).split(",") if x.strip())
