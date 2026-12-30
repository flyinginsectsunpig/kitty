"""Only a manual build can create a signed candidate. Publication is separate."""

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
    assert "tags" not in push and push["branches-ignore"] == ["main"]
    assert set(push["paths"]) == {".github/workflows/android.yml", "apps/mobile/package.json", "apps/mobile/app.config.ts",
                                  "pnpm-lock.yaml", "apps/mobile/modules/**", "apps/mobile/plugins/**", "apps/mobile/scripts/stage-release*.cjs"}  # fmt: skip
    assert "workflow_dispatch" in android()[True]


def test_branch_builds_only_arm64_and_releases_build_every_cpu():
    branch = next(s for s in steps() if s.get("name") == "Check native build")
    assert branch["if"] == "github.event_name == 'push'"
    assert "reactNativeArchitectures=arm64-v8a" in branch["run"]
    signed = next(s for s in steps() if s.get("name") == "Build and sign")
    assert "reactNativeArchitectures" not in signed["run"]
    assert "assembleRelease" in signed["run"]


def test_no_automatic_publication_or_unsigned_fallback():
    assert android()["permissions"] == {"contents": "read"}
    assert "permissions" not in android()["jobs"]["apk"]
    for step in steps():
        if "secrets." in str(step) or "upload-artifact@" in str(step):
            assert step["if"] == "github.event_name == 'workflow_dispatch'"
    firebase = next(s for s in steps() if s.get("name") == "Firebase config for push")
    assert "exit 1" in firebase["run"] and "za.kitty.app" in firebase["run"]
    assert "gh release" not in WORKFLOW.read_text(encoding="utf-8")


def test_gradle_downloads_are_cached_after_prebuild():
    names = [s.get("name", s.get("uses", "")) for s in steps()]
    cache = next(i for i, s in enumerate(steps()) if "actions/cache@" in s.get("uses", ""))
    assert names.index("Generate the Android project") < cache < names.index("Build and sign")
    with_ = steps()[cache]["with"]
    assert "~/.gradle/caches" in with_["path"] and "~/.gradle/wrapper" in with_["path"]
    for f in ("pnpm-lock.yaml", "apps/mobile/package.json", "apps/mobile/app.config.ts"):
        assert f in with_["key"], f
