# contract-test-file: infrastructure
"""Worker memory guard: skill classes load on first use, not at registry build."""

import subprocess
import sys
import textwrap

from backend.apps.lazy_skill_classes import LazySkillClasses, normalize_class_path


def test_normalize_legacy_class_path():
    assert normalize_class_path("ai.skills.ask_skill.AskSkill") == "backend.apps.ai.skills.ask_skill.AskSkill"
    assert normalize_class_path("backend.apps.x.Y") == "backend.apps.x.Y"


def test_imports_on_first_access_and_caches():
    skills = LazySkillClasses("demo", {"parse": "backend.apps.lazy_skill_classes.LazySkillClasses"})
    assert "parse" in skills and len(skills) == 1
    assert skills.resolved_count == 0
    first = skills["parse"]
    assert first is LazySkillClasses
    assert skills.get("parse") is first
    assert skills.resolved_count == 1


def test_failed_import_makes_only_that_skill_unavailable():
    skills = LazySkillClasses("demo", {"ok": "backend.apps.lazy_skill_classes.LazySkillClasses", "bad": "backend.apps.no_such.Skill"})
    assert skills.get("bad") is None
    assert "bad" not in skills and len(skills) == 1
    assert skills.get("ok") is not None
    assert skills.get("unknown") is None


def test_worker_registry_build_imports_no_skill_modules():
    """Idle worker budget (production regression 30 Nov: +40 MiB per child, x2 children x ~15 workers)."""
    code = textwrap.dedent(
        """
        import sys
        from backend.core.api.app.services.skill_registry import build_skill_registry
        registry, meta = build_skill_registry(server_environment="development")
        skill_modules = [m for m in sys.modules if m.startswith("backend.apps.") and ".skills." in m]
        print("SKILL_MODULES", len(skill_modules))
        print("MODULES", len(sys.modules))
        """
    )
    # build_skill_registry builds BaseApps without HTTP routes (worker mode).
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=300)
    assert out.returncode == 0, out.stderr[-2000:]
    values = dict(line.split() for line in out.stdout.splitlines() if line.startswith(("SKILL_MODULES", "MODULES")))
    assert int(values["SKILL_MODULES"]) == 0, "workers must not import skill modules while building the registry"
    # Measured 2139 with lazy skills; the eager import of every skill reached 3803.
    assert int(values["MODULES"]) < 2800, "worker startup imports grew past the idle-memory budget"
