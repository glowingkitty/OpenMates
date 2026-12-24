# contract-test-file: tooling
"""Every per-area Python data-layer switch must be in an area, or production loses it.

Production switches Directus off from the area catalog built from AREAS; a
switch missing there falls back to the stopped Directus.
"""

import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import data_layer_dev  # noqa: E402

REPO = Path(__file__).resolve().parents[2]
SWITCH = re.compile(r"""["'](OPENMATES_[A-Z0-9_]+_BACKEND)["']""")
# Not per-area switches: the items gateway selector is set by the "chat"/"reads" areas under other keys.
EXEMPT = {
    "OPENMATES_DATA_BACKEND",
}


def _used_switches() -> dict[str, str]:
    found: dict[str, str] = {}
    for root in ("backend/core/api", "backend/shared", "backend/apps"):
        for path in (REPO / root).rglob("*.py"):
            if "tests" in path.parts or "test_" in path.name:
                continue
            for name in SWITCH.findall(path.read_text(errors="ignore")):
                found.setdefault(name, str(path.relative_to(REPO)))
    return found


# contract-test: tooling
def test_every_backend_switch_belongs_to_an_area():
    covered = {key for config in data_layer_dev.AREAS.values() for key in config["rust"]}
    missing = {n: f for n, f in _used_switches().items() if n not in covered and n not in EXEMPT}
    assert not missing, f"switches in no data-layer area: {missing}"
