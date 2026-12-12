"""The Kitty theme for Keycloak's sign-in pages (infra/keycloak-theme).

Design: docs/superpowers/specs/2026-12-12-kitty-redesign-3-sign-in-design.md
"""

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
