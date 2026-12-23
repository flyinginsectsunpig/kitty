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


# Hosts no deployment can answer on: loopback, *.localhost, and the names RFC 2606 reserves for documentation and tests.
_SAFE_HOST = re.compile(
    r"localhost|[a-z0-9.-]+\.localhost|\[::1\]|127(?:\.\d{1,3}){3}|[a-z0-9.-]+\.(?:example|invalid|test)"
)
_HTTPS_HOST = re.compile(r"https://([^/?#\s\"'`]*)", re.IGNORECASE)


def target_problems(text: str, is_test: bool) -> list[str]:
    """Why a file under load/ could aim at a real deployment. Scripts never use https; a guard's own tests may, but only
    to show it refusing or accepting a host no deployment can answer on."""
    problems = ["names the production DNS provider"] if "duckdns" in text.lower() else []
    for authority in _HTTPS_HOST.findall(text):
        if not is_test:
            problems.append("uses https")
            continue
        host = re.sub(r":\d*$", "", authority.rsplit("@", 1)[-1]).lower()
        if not _SAFE_HOST.fullmatch(host):
            problems.append(f"https to a host that could be real: {host}")
    return problems


def test_load_targets_only_the_e2e_stack():
    files = [p for p in LOAD.rglob("*") if p.is_file() and "out" not in p.parts]
    assert any(p.name.endswith(".test.mjs") for p in files)
    for path in files:
        problems = target_problems(path.read_text(encoding="utf-8"), path.name.endswith(".test.mjs"))
        assert problems == [], f"{path.name}: {problems}"


def test_target_guard_refuses_real_looking_hosts():
    # Scripts: https at all, even to loopback, since the E2E stack is plain http.
    assert target_problems('const BASE = "https://[::1]:443";', is_test=False) == ["uses https"]
    assert target_problems('const BASE = "HTTPS://kitty.localhost";', is_test=False) == ["uses https"]
    # Tests: only loopback and reserved names; documentation IPs, private-use names and credential tricks are refused.
    for text in ['"https://203.0.113.7/me/plans"', '"https://kitty.localhost.internal"', '"https://localhost@203.0.113.7"',
                 '"https://kitty-split"', '"https://128.0.0.1:443"']:  # fmt: skip
        assert len(target_problems(text, is_test=True)) == 1, text
    assert target_problems("see the DuckDNS docs", is_test=True) == ["names the production DNS provider"]
    for text in ['"https://[::1]:443"', '"https://kitty.localhost/"', '"https://127.0.0.1:8443"',
                 '"https://kitty-split.example"', '"https://user:pass@localhost"']:  # fmt: skip
        assert target_problems(text, is_test=True) == [], text
    assert target_problems('"http://kitty.localhost"', is_test=False) == []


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


# ---- review fix pass ----

def test_runner_resolves_kitty_localhost_before_k6_runs():
    # k6 is a static Go binary: it asks DNS for kitty.localhost instead of treating *.localhost as loopback.
    steps = load_workflow()["jobs"]["load"]["steps"]
    run = [s.get("run", "") for s in steps]
    hosts = next(i for i, r in enumerate(run) if "kitty.localhost" in r and "/etc/hosts" in r)
    k6 = next(i for i, r in enumerate(run) if "k6 run" in r)
    assert hosts < k6


def test_every_user_gets_a_fresh_admin_token():
    # Master-realm admin tokens last 60 s; one token for all 52 users can expire mid-setup on a slow runner.
    keycloak = (LOAD / "lib" / "keycloak.js").read_text(encoding="utf-8")
    create = keycloak[keycloak.index("export function createUser"):]
    assert "adminToken()" in create[: create.index("\n}")]


def test_concurrency_is_probed_not_just_summed():
    # Balances are recomputed from rows, so a zero sum alone can't fail: teardown also fires simultaneous writes to
    # one group and an exact duplicate (same id and Idempotency-Key), and checks each landed exactly once, no 5xx.
    script = (LOAD / "kitty.js").read_text(encoding="utf-8")
    teardown = script[script.index("export function teardown"):]
    assert "http.batch" in teardown or "concurrencyProbe" in teardown
    probe = script[script.index("function concurrencyProbe"):]
    assert "http.batch" in probe and "Idempotency-Key" in probe


def test_thresholds_catch_real_slowdowns():
    # Baseline (first CI run, 2026-11-29): p95 6.6 ms reads, 10.6 ms writes at ~31 req/s. The full run's 100/200 ms
    # leaves 15–20x for noisy runners but fails a real slowdown (500/800 only caught disasters). The 20-second smoke
    # profile keeps 500/800: its few writes make p95 the cold start (155 ms measured), not the steady state.
    script = (LOAD / "kitty.js").read_text(encoding="utf-8")
    assert "full: { read: 100, write: 200 }" in script
    assert "smoke: { read: 500, write: 800 }" in script
    for threshold in ['http_req_failed: ["rate<0.01"]', "`p(95)<${limits.read}`", "`p(95)<${limits.write}`",
                      'checks: ["rate>0.99"]']:  # fmt: skip
        assert threshold in script, threshold
