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


# ---- CI (.github/workflows/load.yml) ----

def load_workflow() -> dict:
    import yaml
    return yaml.safe_load((REPO / ".github" / "workflows" / "load.yml").read_text(encoding="utf-8"))


def test_load_workflow_is_on_demand_only():
    wf = load_workflow()
    on = wf[True]  # PyYAML reads the key `on` as True
    assert set(on) == {"workflow_dispatch"}
    profile = on["workflow_dispatch"]["inputs"]["profile"]
    assert profile["default"] == "full" and set(profile["options"]) == {"full", "smoke"}
    assert wf["permissions"] == {"contents": "read"}


def test_load_workflow_verifies_k6_and_keeps_results():
    (job,) = load_workflow()["jobs"].values()
    assert job["timeout-minutes"] <= 30
    steps = job["steps"]
    run = lambda s: s.get("run", "")  # noqa: E731
    install = next(s for s in steps if "k6-" in run(s) and "checksums" in run(s))
    assert "load/K6_VERSION" in run(install) and "sha256sum -c" in run(install)
    assert any("GITHUB_STEP_SUMMARY" in run(s) for s in steps)
    upload = next(s for s in steps if "actions/upload-artifact" in s.get("uses", ""))
    assert upload.get("if") == "always()" and "load/out" in upload["with"]["path"]
    down = [s for s in steps if "e2e-down.sh" in run(s)]
    assert down and down[-1].get("if") == "always()"
