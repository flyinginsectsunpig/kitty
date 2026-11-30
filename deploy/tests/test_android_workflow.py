"""The Android build (.github/workflows/android.yml): a branch push proves the app still builds, quickly; a tag or a
run by hand makes the real release. Branch runs took ~31 minutes building four CPU types from scratch."""

import re

import yaml

from helpers import REPO

WORKFLOW = REPO / ".github" / "workflows" / "android.yml"


def android() -> dict:
    return yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))


def steps() -> list[dict]:
    return android()["jobs"]["apk"]["steps"]


def test_branch_runs_only_when_native_build_inputs_change():
    # JS-only changes are already covered by web.yml's mobile bundle export and the mobile tests.
    push = android()[True]["push"]  # PyYAML reads the key `on` as True
    assert push["tags"] == ["mobile-v*"]
    assert set(push["paths"]) == {".github/workflows/android.yml", "apps/mobile/package.json", "apps/mobile/app.config.ts",
                                  "pnpm-lock.yaml"}  # fmt: skip
    assert "workflow_dispatch" in android()[True]


def test_branch_builds_only_arm64_and_releases_build_every_cpu():
    build = next(s for s in steps() if s.get("name") == "Build and sign")["run"]
    assert "reactNativeArchitectures=arm64-v8a" in build
    # Only a branch push narrows it: tags and runs by hand are releases.
    assert re.search(r'GITHUB_EVENT_NAME" = "push".*refs/heads/', build, re.S)
    assert build.count("./gradlew assembleRelease") == 2 and build.count("$ARCHS") == 2


def test_gradle_downloads_are_cached_after_prebuild():
    names = [s.get("name", s.get("uses", "")) for s in steps()]
    cache = next(i for i, s in enumerate(steps()) if "actions/cache@" in s.get("uses", ""))
    assert names.index("Generate the Android project") < cache < names.index("Build and sign")
    with_ = steps()[cache]["with"]
    assert "~/.gradle/caches" in with_["path"] and "~/.gradle/wrapper" in with_["path"]
    for f in ("pnpm-lock.yaml", "apps/mobile/package.json", "apps/mobile/app.config.ts"):
        assert f in with_["key"], f
