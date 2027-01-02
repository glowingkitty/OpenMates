"""The two real-inference test models, read from ``real_inference_models.json``.

Every real-inference test picks a tier, ``simple`` or ``complex``; each tier names
the catalog provider, the model and the one host that serves it. In a
real-inference CI stack (``OPENMATES_CI_REAL_INFERENCE=1``) the AI routing pins
these models to that host: no other host and no fallback. A pinned host the model
does not offer is an error, never a silent reroute.

``OPENMATES_TEST_MODELS`` (a JSON object with some or all tiers) overrides the
file for one run. Docs: ``docs/architecture/real-inference-test-models.md``.
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, Optional

CONFIG_PATH = Path(__file__).with_name("real_inference_models.json")
TIERS = ("simple", "complex")


class RealInferenceModelConfigError(RuntimeError):
    """The test-model setting is malformed or names a host the model lacks."""


@dataclass(frozen=True)
class RealInferenceModel:
    tier: str
    provider: str
    model: str
    host: str

    @property
    def model_id(self) -> str:
        """Catalog id, e.g. ``anthropic/claude-haiku-5-5``."""
        return f"{self.provider}/{self.model}"


def load_real_inference_models(environ: Optional[Dict[str, str]] = None) -> Dict[str, RealInferenceModel]:
    """Return both tiers from the file, with ``OPENMATES_TEST_MODELS`` applied."""
    env = os.environ if environ is None else environ
    raw = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    override = (env.get("OPENMATES_TEST_MODELS") or "").strip()
    if override:
        patch = json.loads(override)
        if not isinstance(patch, dict) or set(patch) - set(TIERS):
            raise RealInferenceModelConfigError("OPENMATES_TEST_MODELS must be a JSON object keyed by simple/complex.")
        raw.update(patch)
    models = {}
    for tier in TIERS:
        entry = raw.get(tier)
        if not isinstance(entry, dict) or not all(isinstance(entry.get(k), str) and entry[k] for k in ("provider", "model", "host")):
            raise RealInferenceModelConfigError(f"Test model tier '{tier}' needs provider, model and host.")
        models[tier] = RealInferenceModel(tier, entry["provider"], entry["model"], entry["host"])
    return models


def real_inference_model(tier: str) -> RealInferenceModel:
    """The model of one tier; ``tier`` must be ``simple`` or ``complex``."""
    if tier not in TIERS:
        raise RealInferenceModelConfigError(f"Test model tier must be simple or complex, not {tier!r}.")
    return load_real_inference_models()[tier]


def pinned_real_inference_host(model_id: str, environ: Optional[Dict[str, str]] = None) -> Optional[str]:
    """Host a real-inference CI stack must use for ``model_id``, or None.

    None outside a real-inference CI stack and for models that are not a test tier.
    """
    env = os.environ if environ is None else environ
    if env.get("OPENMATES_CI_REAL_INFERENCE") != "1":
        return None
    for model in load_real_inference_models(env).values():
        if model.model_id == model_id:
            return model.host
    return None
