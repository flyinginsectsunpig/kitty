"""Phase 5e: the k6 load test's shape — one pinned k6 version, a local runner that always tears the E2E stack down,
nothing aimed at production. Design: docs/superpowers/specs/2026-11-29-kitty-phase5e-k6-design.md"""

import re

from helpers import REPO

LOAD = REPO / "load"
RUN = LOAD / "run.sh"


def test_k6_version_is_pinned_once():
    version = (LOAD / "K6_VERSION").read_text(encoding="utf-8").strip()
    assert re.fullmatch(r"v?\d+\.\d+\.\d+", version), version
    run = RUN.read_text(encoding="utf-8")
    assert "K6_VERSION" in run
    assert not re.search(r"grafana/k6:v?\d", run)  # the tag comes from the file, never a literal


def test_local_run_always_tears_down():
    run = RUN.read_text(encoding="utf-8")
    assert "e2e-up.sh" in run and "e2e-down.sh" in run
    assert re.search(r"trap .*e2e-down\.sh.* EXIT", run)  # down on every path, including Ctrl-C and failures
    assert "kitty-e2e_default" in run  # k6 joins the E2E stack's network, nothing else


def test_load_targets_only_the_e2e_stack():
    for path in [p for p in LOAD.rglob("*") if p.is_file() and "out" not in p.parts]:
        text = path.read_text(encoding="utf-8")
        assert "duckdns" not in text, path.name
        assert "https://" not in text, path.name
