#!/usr/bin/env python3
# contract-test-file: infrastructure
"""Opt-in dev-only real-inference 1080p promo recording of agentic coding in a cloud Project.

DEPRECATED: proof recordings run on isolated CI, not against dev. Use
`python3 scripts/ci_coordinator.py submit --mode e2e --spec tests/real-inference-agentic-coding-promo-web.spec.ts`.
This dev harness stays only for manual checks and is not a proof source.

Runs frontend/apps/web_app/tests/real-inference-agentic-coding-promo-web.spec.ts without mocks against
https://app.dev.openmates.org with the personal dev test account: the web app asks for a trip
expense splitter (Vite + TypeScript with unit tests), the assistant writes it into a new hosted
Project, installs, runs the tests and the build and commits, the app runs in the live preview, a
follow-up changes logic, form and tests and commits again, and the Project Timeline shows both
commits. The spec also writes promo-scenes.json (scene marks on the video clock) for cutting.
Same harness, leases and draft guard as scripts/design_embroidery_web_real_test.py.

Example (after deployment; paid inference requires explicit opt-in):
  python3 scripts/agentic_coding_promo_web_real_test.py --session ID --revision FULL_SHA \\
    --output-dir /tmp/agentic-coding-promo/run-1 \\
    --personal-dev-test-account --allow-paid-dev-inference --timeout-seconds 3600

Never run in CI.
"""
from __future__ import annotations

import os

from design_embroidery_web_real_test import main

SPEC = "tests/real-inference-agentic-coding-promo-web.spec.ts"

if __name__ == "__main__":
    # Passed into the E2B sandbox (OPENMATES_PROOF_* prefix); the spec's CI guard accepts this marker.
    os.environ["OPENMATES_PROOF_REAL_DEV"] = "1"
    raise SystemExit(main(spec=SPEC, title="Agentic coding promo", doc=__doc__))
