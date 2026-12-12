"""The Kitty theme for Keycloak's sign-in pages (infra/keycloak-theme).

Design: docs/superpowers/specs/2026-12-12-kitty-redesign-3-sign-in-design.md
"""

import re

from helpers import REPO

THEME = REPO / "infra" / "keycloak-theme" / "kitty"
LOGIN = THEME / "login"
CAT_PARTS = ["tail", "body", "head", "eyes", "mouth", "worried", "paw-left", "paw-right"]


def test_the_cat_has_every_part_and_is_hidden_from_screen_readers():
    svg = (LOGIN / "cat.ftl").read_text(encoding="utf-8")
    assert re.findall(r'<g id="kitty-([a-z-]+)"', svg) == CAT_PARTS
    assert 'id="kitty-cat"' in svg and 'aria-hidden="true"' in svg
    assert not re.search(r"\$\{|<#(?!--)", svg)  # FreeMarker would run it
