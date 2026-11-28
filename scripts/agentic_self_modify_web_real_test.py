#!/usr/bin/env python3
# contract-test-file: infrastructure
"""Opt-in dev-only real-inference browser proof that OpenMates can modify OpenMates.

Runs frontend/apps/web_app/tests/agentic-self-modify-web-real.spec.ts without mocks against
https://app.dev.openmates.org with the personal dev test account: in the Project of the OpenMates
repository on the dev server (hosted with `openmates remote-access --publish-landed`), one chat adds
a small test message at the bottom of the Settings menu, checks, commits and applies it after
approval, so it is pushed to dev and visible there; a follow-up removes it the same way.
The remote-access host serving the repository must be running and connected.
Same harness, leases and draft guard as scripts/design_embroidery_web_real_test.py.

Example (after deployment; paid inference requires explicit opt-in):
  python3 scripts/agentic_self_modify_web_real_test.py --session ID --revision FULL_SHA \\
    --output-dir /tmp/agentic-self-modify-proof/run-1 \\
    --personal-dev-test-account --allow-paid-dev-inference

Never run in CI.
"""
from __future__ import annotations

import os

from design_embroidery_web_real_test import main

SPEC = "tests/agentic-self-modify-web-real.spec.ts"

if __name__ == "__main__":
    # Passed into the E2B sandbox (OPENMATES_PROOF_* prefix); only this dev harness sets it.
    os.environ["OPENMATES_PROOF_REAL_DEV"] = "1"
    raise SystemExit(main(spec=SPEC, title="Self-modify web", doc=__doc__))
