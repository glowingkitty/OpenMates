"""Lazy skill class resolution for in-process skill dispatch.

Every Celery prefork child builds the skill registry at startup. Importing the
class of every skill of every app there cost each child about 80 MiB and 3,800
modules, multiplied by two children in each of ~15 worker containers. A worker
only runs the few skills its tasks dispatch, so ``LazySkillClasses`` keeps just
the ``class_path`` strings and imports a skill class the first time it is
needed. The API process registers HTTP routes for every skill and keeps the
eager dict (see ``BaseApp._resolve_skill_classes``).

Import failures behave as before: logged at ERROR, the skill is unavailable
(``get`` returns ``None``) and the rest of the app keeps working.
"""

import importlib
import logging
from collections.abc import Iterator, Mapping
from typing import Dict, Optional, Set

logger = logging.getLogger(__name__)


def normalize_class_path(class_path: str) -> str:
    """Return a class_path rooted at ``backend.`` (legacy ``ai.skills.x.Y`` form)."""
    module_path, class_name = class_path.strip().rsplit(".", 1)
    if not module_path.startswith("backend."):
        module_path = f"backend.apps.{module_path}"
    return f"{module_path}.{class_name}"


def resolve_skill_class(app_id: str, skill_id: str, class_path: str) -> Optional[type]:
    """Import one skill class; log ERROR and return None when it cannot be resolved."""
    try:
        module_path, class_name = normalize_class_path(class_path).rsplit(".", 1)
        module = importlib.import_module(module_path)
        skill_class = getattr(module, class_name, None)
        if skill_class is None or not isinstance(skill_class, type):
            logger.error(
                f"Skill '{app_id}.{skill_id}' class_path '{class_path}' "
                f"(resolved to '{module_path}.{class_name}') does not resolve to a class. "
                f"Skipping (skill will be unavailable)."
            )
            return None
        logger.debug(f"Resolved skill '{app_id}.{skill_id}' -> {module_path}.{class_name}")
        return skill_class
    except Exception as e:  # noqa: BLE001 - any import-time failure makes only this skill unavailable
        logger.error(
            f"Failed to import skill '{app_id}.{skill_id}' from '{class_path}': {e}. "
            f"Skill will be unavailable.",
            exc_info=True,
        )
        return None


class LazySkillClasses(Mapping):
    """``skill_id -> class`` mapping that imports each class on first access."""

    def __init__(self, app_id: str, class_paths: Dict[str, str]):
        self._app_id = app_id
        self._class_paths = dict(class_paths)
        self._resolved: Dict[str, type] = {}
        self._failed: Set[str] = set()

    def __getitem__(self, skill_id: str) -> type:
        if skill_id in self._resolved:
            return self._resolved[skill_id]
        if skill_id in self._failed or skill_id not in self._class_paths:
            raise KeyError(skill_id)
        skill_class = resolve_skill_class(self._app_id, skill_id, self._class_paths[skill_id])
        if skill_class is None:
            self._failed.add(skill_id)
            raise KeyError(skill_id)
        self._resolved[skill_id] = skill_class
        return skill_class

    def __contains__(self, skill_id: object) -> bool:
        return skill_id in self._class_paths and skill_id not in self._failed

    def __iter__(self) -> Iterator[str]:
        return (skill_id for skill_id in self._class_paths if skill_id not in self._failed)

    def __len__(self) -> int:
        return len(self._class_paths) - len(self._failed)

    @property
    def resolved_count(self) -> int:
        """Number of skill classes imported so far (used by the memory guard)."""
        return len(self._resolved)
