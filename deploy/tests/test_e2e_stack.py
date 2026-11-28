"""Phase 5d: the local E2E Compose stack (deploy/compose/e2e-*.sh, e2e.override.yml) — its own project, plain HTTP on
kitty.localhost, local images, generated secrets. Design: docs/superpowers/specs/2026-11-29-kitty-phase5d-e2e-design.md"""

import shutil
import subprocess

import pytest
import yaml

from helpers import REPO

COMPOSE = REPO / "deploy" / "compose"
UP, DOWN = COMPOSE / "e2e-up.sh", COMPOSE / "e2e-down.sh"
OVERRIDE = COMPOSE / "e2e.override.yml"
HOST = "http://kitty.localhost"


def override() -> dict:
    return yaml.safe_load(OVERRIDE.read_text(encoding="utf-8"))["services"]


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


def test_e2e_env_is_ignored_and_generated():
    assert "deploy/compose/e2e.env" in (REPO / ".gitignore").read_text(encoding="utf-8").split()
    up = UP.read_text(encoding="utf-8")
    assert "openssl rand" in up
    assert "KITTY_TAG=e2e" in up and "KITTY_IMAGE_PREFIX=local/" in up
