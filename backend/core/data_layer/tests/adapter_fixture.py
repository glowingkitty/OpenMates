"""Load specific legacy adapters without initializing the application service."""

import importlib.util
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]


def load_adapter(module: str, class_name: str):
    """Load a single adapter from the exact checkout used for parity."""
    source = ROOT / f"backend/core/api/app/services/directus/{module}_methods.py"
    spec = importlib.util.spec_from_file_location(f"{module}_adapter", source)
    instance = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(instance)
    return getattr(instance, class_name)
