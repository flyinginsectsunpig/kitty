"""The npm packages behind Dependabot alerts #33-44 stay on patched releases in pnpm-lock.yaml. These are floors, not
pins: any later release passes, and so does dropping the package. Why: docs/dependency-alerts.md."""

import pytest
import yaml

from helpers import REPO

# The first patched release of each major version in use, oldest first. Majors after the last are newer than the fix.
FLOORS = {
    "glob": ["15.0.14"],
    "js-yaml": ["3.15.3", "4.3.3"],
    "ws": ["7.5.16", "8.23.4"],
}


def order(version: str) -> tuple:
    """Sorts as semver does, as far as a floor needs: a prerelease comes before its release."""
    numbers, prerelease, _ = version.partition("+")[0].partition("-")
    major, minor, patch = map(int, numbers.split("."))
    return major, minor, patch, not prerelease


def patched(name: str, version: str) -> bool:
    found, floors = order(version), [order(floor) for floor in FLOORS[name]]
    return found[0] > floors[-1][0] or any(found[0] == floor[0] and found >= floor for floor in floors)


def resolved(lockfile: str) -> list[tuple[str, str]]:
    """Every (name, version) in the lockfile, which holds two YAML documents: pnpm itself, then the workspace."""
    specs = [spec for doc in yaml.safe_load_all(lockfile) for spec in doc.get("packages", {})]
    return [(name, version) for name, _, version in (spec.rpartition("@") for spec in specs)]


def unpatched(lockfile: str) -> list[str]:
    return [f"{name}@{version}" for name, version in resolved(lockfile) if name in FLOORS and not patched(name, version)]


def test_the_lockfile_has_only_patched_releases():
    lockfile = (REPO / "pnpm-lock.yaml").read_text(encoding="utf-8")
    assert "expo" in {name for name, _ in resolved(lockfile)}  # the workspace's packages were read, not only pnpm's own
    assert unpatched(lockfile) == []


def test_ws_and_js_yaml_overrides_keep_each_callers_major():
    overrides = yaml.safe_load((REPO / "pnpm-workspace.yaml").read_text(encoding="utf-8"))["overrides"]
    for selector, wanted in overrides.items():
        name, _, major = selector.rpartition("@")
        assert selector not in ("ws", "js-yaml"), f"{selector} would put every caller on one major version"
        if name in ("ws", "js-yaml"):
            assert wanted.startswith(f"^{major}."), f"{selector}: {wanted}"


@pytest.mark.parametrize("name, version, ok", [
    ("ws", "7.5.14", False), ("ws", "7.5.16", True), ("ws", "7.6.0", True),
    ("ws", "8.23.0", False), ("ws", "8.23.4", True), ("ws", "8.100.0", True), ("ws", "9.0.0", True),
    ("ws", "6.2.3", False),  # a major version nobody has checked
    ("js-yaml", "3.15.2", False), ("js-yaml", "3.15.3", True),
    ("js-yaml", "4.3.2", False), ("js-yaml", "4.3.3", True), ("js-yaml", "5.0.0", True),
    ("glob", "13.0.7", False), ("glob", "14.9.9", False), ("glob", "15.0.14-rc.1", False),
    ("glob", "15.0.14", True), ("glob", "15.0.21", True), ("glob", "16.0.0", True),
])  # fmt: skip
def test_a_floor_refuses_older_releases_and_takes_newer_ones(name, version, ok):
    assert patched(name, version) is ok


def test_every_resolved_copy_is_checked_in_both_documents():
    lockfile = """---
packages:
  glob@13.0.7: {}
---
packages:
  '@scope/ws@1.0.0': {}
  ws@7.5.14: {}
  ws@8.23.4: {}
"""
    assert unpatched(lockfile) == ["glob@13.0.7", "ws@7.5.14"]
