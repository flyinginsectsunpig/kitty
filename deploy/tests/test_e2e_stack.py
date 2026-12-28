"""Phase 5d: the local E2E Compose stack (deploy/compose/e2e-*.sh, e2e.override.yml) — its own project, plain HTTP on
kitty.localhost, local images, generated secrets. Design: docs/superpowers/specs/2026-11-29-kitty-phase5d-e2e-design.md"""

import shutil
import subprocess

import pytest
import yaml

from helpers import REPO, compose

COMPOSE = REPO / "deploy" / "compose"
UP, DOWN = COMPOSE / "e2e-up.sh", COMPOSE / "e2e-down.sh"
OVERRIDE = COMPOSE / "e2e.override.yml"
HOST = "http://kitty.localhost"


class ComposeLoader(yaml.SafeLoader):
    """SafeLoader that also reads Compose's `!override` lists. Registered on this subclass only: yaml.safe_load still
    refuses the tag, and this loader still refuses every other one."""


ComposeLoader.add_constructor("!override", lambda loader, node: loader.construct_sequence(node, deep=True))


def override() -> dict:
    return yaml.load(OVERRIDE.read_text(encoding="utf-8"), Loader=ComposeLoader)["services"]


def test_e2e_stack_uses_its_own_project():
    for script in (UP, DOWN):
        text = script.read_text(encoding="utf-8")
        assert "-p kitty-e2e" in text, script.name
        assert "-p kitty " not in text, script.name  # never the owner's local or trial stack
    assert "down -v" in DOWN.read_text(encoding="utf-8")


def test_e2e_stack_is_plain_http_on_kitty_localhost():
    services = override()
    expected = {
        "keycloak": {"KC_HOSTNAME": f"{HOST}/auth", "KITTY_PUBLIC_URL": HOST},
        "ledger": {"Auth__Authority": f"{HOST}/auth/realms/kitty"},
        "web": {"AUTH_URL": HOST, "AUTH_KEYCLOAK_ISSUER": f"{HOST}/auth/realms/kitty",
                "LEDGER_PUBLIC_URL": f"{HOST}/api"},
        "caddy": {"KITTY_HOST": HOST},  # Caddy's site address: an http:// address serves plain HTTP
    }  # fmt: skip
    for service, env in expected.items():
        for key, value in env.items():
            assert services[service]["environment"][key] == value, (service, key)


def compose_config() -> dict:
    env = COMPOSE / "e2e.test.env"
    keys = ["POSTGRES_PASSWORD", "KEYCLOAK_ADMIN_PASSWORD", "AUTH_SECRET", "KITTY_WEB_CLIENT_SECRET",
            "PULSE_CLIENT_SECRET", "KITTY_MCP_CLIENT_SECRET", "SMTP_FROM", "SMTP_PASSWORD", "BLOB_ACCOUNT_KEY",
            "AI_DB_PASSWORD", "PULSE_DB_PASSWORD"]  # fmt: skip
    env.write_text("KITTY_HOST=kitty.localhost\nKITTY_IMAGE_PREFIX=local/\nKITTY_TAG=e2e\n"
                   + "".join(f"{k}=x\n" for k in keys), encoding="utf-8")  # fmt: skip
    try:
        out = subprocess.run(["docker", "compose", "-p", "kitty-e2e", "-f", str(COMPOSE / "docker-compose.yml"),
                              "-f", str(OVERRIDE), "--env-file", str(env), "config"],
                             check=True, capture_output=True, text=True).stdout  # fmt: skip
    finally:
        env.unlink()
    return yaml.safe_load(out)


@pytest.mark.skipif(shutil.which("docker") is None, reason="needs docker compose")
def test_e2e_images_are_local():
    services = compose_config()["services"]
    for name in ("ledger", "web", "pulse", "ai"):
        assert services[name]["image"] == f"local/kitty-{name}:e2e", name


def test_e2e_override_replaces_caddys_ports():
    assert override()["caddy"]["ports"] == ["127.0.0.1:80:80"]
    assert "    ports: !override\n" in OVERRIDE.read_text(encoding="utf-8")  # untagged, the list is appended instead
    assert "!override" not in yaml.SafeLoader.yaml_constructors  # ComposeLoader's alone
    assert compose()["services"]["caddy"]["ports"] == ["80:80", "443:443"]  # production still serves both


@pytest.mark.skipif(shutil.which("docker") is None, reason="needs docker compose")
def test_e2e_stack_publishes_only_loopback_http_and_keycloak_admin():
    # The merged result, as Compose starts it: port 443 is already taken on GitHub's runners.
    published = {
        name: [(p.get("host_ip"), str(p["published"]), p["target"]) for p in service["ports"]]
        for name, service in compose_config()["services"].items() if service.get("ports")
    }  # fmt: skip
    assert published == {"caddy": [("127.0.0.1", "80", 80)], "keycloak": [("127.0.0.1", "8180", 8080)]}


def test_e2e_env_is_ignored_and_generated():
    assert "deploy/compose/e2e.env" in (REPO / ".gitignore").read_text(encoding="utf-8").split()
    up = UP.read_text(encoding="utf-8")
    assert "openssl rand" in up
    assert "KITTY_TAG=e2e" in up and "KITTY_IMAGE_PREFIX=local/" in up


# ---- CI (.github/workflows/e2e.yml) ----

def e2e_workflow() -> dict:
    return yaml.safe_load((REPO / ".github" / "workflows" / "e2e.yml").read_text(encoding="utf-8"))


def test_e2e_workflow_runs_on_relevant_prs():
    wf = e2e_workflow()
    on = wf[True]  # PyYAML reads the key `on` as True
    paths = on["pull_request"]["paths"]
    for p in ["apps/web/**", "services/ledger/**", "packages/**", "contracts/**", "deploy/compose/**",
              "infra/keycloak/**", "infra/keycloak-theme/**", "e2e/**", ".github/workflows/e2e.yml"]:  # fmt: skip
        assert p in paths, p
    assert "workflow_dispatch" in on
    assert wf["permissions"] == {"contents": "read"}


def test_e2e_workflow_always_tears_down_and_keeps_evidence():
    (job,) = e2e_workflow()["jobs"].values()
    assert job["timeout-minutes"] <= 30
    steps = job["steps"]
    run = lambda s: s.get("run", "")  # noqa: E731
    down = [s for s in steps if "e2e-down.sh" in run(s)]
    assert down and down[-1].get("if") == "always()"
    upload = next(s for s in steps if "actions/upload-artifact" in s.get("uses", ""))
    assert upload.get("if") == "failure()"
    assert "e2e/playwright-report" in upload["with"]["path"] and "e2e/test-results" in upload["with"]["path"]
    logs = [s for s in steps if "-p kitty-e2e" in run(s) and " logs" in run(s)]
    assert logs and logs[0].get("if") == "failure()"
    tests = next(s for s in steps if "pnpm --filter e2e e2e" in run(s))
    assert str(tests.get("env", {}).get("CI", "")) in ("1", "true", "True")


def test_assertions_have_room_for_a_cold_stack():
    # failOnFlakyTests turns one slow first sign-in (Keycloak, Auth.js callback, the ledger's first JWKS fetch) into a
    # red build, so assertions get the same 10 s as actions instead of Playwright's 5 s default.
    import re
    config = (REPO / "e2e" / "playwright.config.ts").read_text(encoding="utf-8")
    m = re.search(r"expect:\s*\{\s*timeout:\s*([\d_]+)", config)
    assert m and int(m.group(1).replace("_", "")) >= 10_000
