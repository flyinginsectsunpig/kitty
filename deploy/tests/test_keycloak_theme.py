"""The Kitty theme for Keycloak's sign-in pages (infra/keycloak-theme).

Design: docs/superpowers/specs/2026-12-12-kitty-redesign-3-sign-in-design.md
"""

import hashlib
import json
import re

import pytest
import yaml

from helpers import CHARTS, REPO, compose, container, env, one, pod_spec, render

THEME = REPO / "infra" / "keycloak-theme" / "kitty"
LOGIN = THEME / "login"
CAT_PARTS = ["tail", "body", "head", "eyes", "mouth", "worried", "paw-left", "paw-right"]

PARENTS = {"login": "keycloak.v2", "account": "keycloak.v3", "admin": "keycloak.v2", "email": "keycloak", "welcome": "keycloak"}


def files(root):
    return {p.relative_to(root).as_posix(): p.read_bytes() for p in root.rglob("*") if p.is_file()}


def deployment():
    return one(render("keycloak"), "Deployment", "keycloak")


@pytest.mark.parametrize("kind,parent", PARENTS.items())
def test_every_kind_of_page_has_a_theme(kind, parent):
    """The default theme covers every kind: without these, the account page and admin console return 500."""
    assert f"parent={parent}" in (THEME / kind / "theme.properties").read_text(encoding="utf-8").splitlines()


def test_the_chart_carries_the_same_files():
    assert files(CHARTS / "keycloak" / "files" / "theme" / "kitty") == files(THEME)


def test_the_theme_is_on_in_the_chart_and_compose():
    assert env(container(deployment(), "keycloak"))["KC_SPI_THEME__DEFAULT"]["value"] == "kitty"
    kc = compose()["services"]["keycloak"]
    assert kc["environment"]["KC_SPI_THEME__DEFAULT"] == "kitty"
    assert "../../infra/keycloak-theme/kitty:/opt/keycloak/themes/kitty:ro" in kc["volumes"]


def test_the_pod_mounts_every_file_at_its_own_path():
    mount = next(m for m in container(deployment(), "keycloak")["volumeMounts"] if m["mountPath"] == "/opt/keycloak/themes/kitty")
    assert mount["readOnly"] is True
    volume = next(v for v in pod_spec(deployment())["volumes"] if v["name"] == mount["name"])
    items = [(s["configMap"]["name"], i) for s in volume["projected"]["sources"] for i in s["configMap"]["items"] or []]
    assert {i["path"] for _, i in items} == set(files(THEME))
    for name, i in items:
        cm = one(render("keycloak"), "ConfigMap", name)
        assert i["key"] in {**(cm.get("data") or {}), **(cm.get("binaryData") or {})}


@pytest.mark.parametrize("name", ["keycloak-theme", "keycloak-theme-fonts"])
def test_configmaps_fit_argo_cds_client_side_apply(name):
    assert len(json.dumps(one(render("keycloak"), "ConfigMap", name))) < 262_144


def test_a_theme_change_restarts_keycloak():
    assert "checksum/theme" in deployment()["spec"]["template"]["metadata"]["annotations"]


@pytest.mark.parametrize("workflow", ["deploy.yml", "e2e.yml"])
def test_theme_changes_are_tested_on_prs(workflow):
    wf = yaml.safe_load((REPO / ".github" / "workflows" / workflow).read_text(encoding="utf-8"))
    assert "infra/keycloak-theme/**" in wf[True]["pull_request"]["paths"]  # PyYAML reads the key `on` as True


def test_the_cat_has_every_part_and_is_hidden_from_screen_readers():
    svg = (LOGIN / "cat.ftl").read_text(encoding="utf-8")
    assert re.findall(r'<g id="kitty-([a-z-]+)"', svg) == CAT_PARTS
    assert 'id="kitty-cat"' in svg and 'aria-hidden="true"' in svg
    assert not re.search(r"\$\{|<#(?!--)", svg)  # FreeMarker would run it


def messages():
    lines = (LOGIN / "messages" / "messages_en.properties").read_text(encoding="utf-8").splitlines()
    return dict(line.split("=", 1) for line in lines if line and not line.startswith("#"))


def test_wrong_password_and_locked_account_read_the_same():
    """Keycloak words them alike on purpose, so the page never tells a stranger that an account is locked."""
    m = messages()
    assert m["invalidUserMessage"] == "That email and password don''t match. Try again."
    assert m["accountTemporarilyDisabledMessage"] == m["accountPermanentlyDisabledMessage"] == m["invalidUserMessage"]


def test_apostrophes_are_doubled():
    """Keycloak formats messages with Java's MessageFormat, which swallows a single apostrophe."""
    for key, text in messages().items():
        assert "'" not in text.replace("''", ""), key


def test_links_carry_a_fingerprint_of_the_file():
    """Browsers keep theme files until Keycloak's version changes, so an edit must change the link."""
    props = (LOGIN / "theme.properties").read_text(encoding="utf-8")
    found = re.findall(r"((?:css|js)/kitty\.(?:css|js))\?v=([0-9a-f]{8})", props)
    assert found and {f for f, _ in found} == {p.relative_to(LOGIN / "resources").as_posix() for p in LOGIN.glob("resources/*/kitty.*")}
    for file, v in found:
        assert v == hashlib.sha256((LOGIN / "resources" / file).read_bytes()).hexdigest()[:8], file


def test_nothing_loads_from_another_site():
    for p in [*LOGIN.rglob("*.css"), *LOGIN.rglob("*.js"), *LOGIN.rglob("*.ftl")]:
        assert not re.search(r"(?:src|href|url)\s*[=(]\s*[\"']?(?:https?:)?//", p.read_text(encoding="utf-8")), p
