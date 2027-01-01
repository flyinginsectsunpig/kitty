"""Phase 5c: the shape of the security scanning in CI (Trivy gate in images.yml, CodeQL, Dependabot), pinned so a
later edit can't quietly weaken it. Design: docs/superpowers/specs/2026-11-28-kitty-phase5c-security-scanning-design.md"""

import re

import yaml

from helpers import REPO

WORKFLOWS = REPO / ".github" / "workflows"
IMAGES = ["kitty-ledger", "kitty-web", "kitty-ai", "kitty-pulse"]
IGNORE_REASON = re.compile(r"^# .+; review by \d{4}-\d{2}-\d{2}$")


def workflow(name: str) -> dict:
    return yaml.safe_load((WORKFLOWS / name).read_text(encoding="utf-8"))


def steps(job: dict) -> list[dict]:
    return job.get("steps", [])


def runs(job: dict) -> str:
    return "\n".join(s.get("run", "") for s in steps(job))


def matrix_names(job: dict) -> list[str]:
    return [m["name"] for m in job["strategy"]["matrix"]["include"]]


def needs(job: dict) -> list[str]:
    n = job.get("needs", [])
    return [n] if isinstance(n, str) else n


def gate_index(job: dict) -> int:
    return next(i for i, s in enumerate(steps(job)) if "--exit-code 1" in s.get("run", ""))


# ---- Trivy gate (images.yml) ----

def test_build_pushes_only_the_sha_tag():
    build = workflow("images.yml")["jobs"]["build"]
    push = next(s for s in steps(build) if "docker/build-push-action" in s.get("uses", ""))
    tags = push["with"]["tags"]
    assert "outputs.sha" in tags
    assert ":latest" not in tags  # latest only after a clean scan


def test_scan_gates_fixable_critical_and_high():
    jobs = workflow("images.yml")["jobs"]
    scan = jobs["scan"]
    assert needs(scan) == ["build"]
    assert scan["strategy"]["fail-fast"] is False  # one image's findings never hide the others'
    assert matrix_names(scan) == matrix_names(jobs["build"]) == IMAGES
    gate = steps(scan)[gate_index(scan)]["run"]
    for flag in ("--severity CRITICAL,HIGH", "--ignore-unfixed", "--exit-code 1", "--scanners vuln",
                 "--platform linux/arm64", ":sha-", "mirror.gcr.io/aquasec/trivy-db"):  # fmt: skip
        assert flag in gate, flag


def test_findings_upload_before_the_gate():
    scan = workflow("images.yml")["jobs"]["scan"]
    upload = next(i for i, s in enumerate(steps(scan)) if "github/codeql-action/upload-sarif" in s.get("uses", ""))
    assert upload < gate_index(scan)
    category = steps(scan)[upload]["with"]["category"]
    assert "trivy-" in category and "matrix.name" in category
    assert scan["permissions"]["security-events"] == "write"


def test_trivy_is_pinned_and_verified():
    images = workflow("images.yml")
    assert re.fullmatch(r"v?\d+\.\d+\.\d+", str(images["env"]["TRIVY_VERSION"]))
    assert "sha256sum -c" in runs(images["jobs"]["scan"])


def test_only_scanned_images_are_deployed():
    jobs = workflow("images.yml")["jobs"]
    assert "scan" in needs(jobs["latest"])
    assert "latest" in needs(jobs["deploy-tag"])
    assert "docker buildx imagetools create" in runs(jobs["latest"])


def test_latest_requires_successful_release_checks():
    jobs = workflow("images.yml")["jobs"]
    checks = jobs["release-checks"]
    assert "scan" in needs(checks)
    assert "release-checks" in needs(jobs["latest"])
    assert "latest" in needs(jobs["deploy-tag"])
    gate = next(s for s in steps(checks) if "check-release.py" in s.get("run", ""))
    assert gate["run"].strip() == "python3 deploy/k3s/check-release.py"  # no `|| true`
    for part in (checks, gate):
        assert "continue-on-error" not in part
    for part in (checks, gate, jobs["latest"], jobs["deploy-tag"]):
        assert "if" not in part  # an `if: always()` would run past a failed check, a false one would skip it


def test_staged_charts_are_promoted_between_the_tag_commit_and_the_push():
    deploy_tag = workflow("images.yml")["jobs"]["deploy-tag"]
    lines = [line.strip() for line in runs(deploy_tag).splitlines()]
    # Whole lines, so a failure of either script can't be swallowed by something added after it.
    tag = lines.index('deploy/k3s/commit-image-tag.sh "$GITHUB_SHA"')
    promote = lines.index('bash deploy/k3s/promote-v2.sh "$GITHUB_SHA"')
    (push,) = [i for i, line in enumerate(lines) if "git push" in line]
    assert tag < promote < push
    assert "set +e" not in lines


def test_staged_charts_are_tested_before_promotion():
    # check-release.py waits for deploy.yml while charts are staged (test_release_gate.py), so deploy.yml must run on
    # them: copied over the live charts before anything is tested.
    deploy = workflow("deploy.yml")
    assert "deploy/**" in deploy[True]["push"]["paths"]  # PyYAML reads the key `on` as True
    tested_by = {"charts": ["pytest deploy/tests", "deploy/tests/validate.sh"], "k3d": ["deploy/tests/k3d-e2e.sh"]}
    for name, commands in tested_by.items():
        scripts = [s.get("run", "") for s in steps(deploy["jobs"][name])]
        copy = next(i for i, run in enumerate(scripts) if "cp -R deploy/pending-v2/. deploy/charts/" in run)
        for command in commands:
            assert copy < next(i for i, run in enumerate(scripts) if command in run), f"{name}: {command}"


def test_every_action_is_pinned_by_sha():
    for path in sorted(WORKFLOWS.glob("*.yml")):
        for uses in re.findall(r"^\s*-?\s*uses:\s*(\S+)", path.read_text(encoding="utf-8"), re.M):
            if not uses.startswith("./"):
                assert re.search(r"@[0-9a-f]{40}$", uses), f"{path.name}: {uses}"


def ignore_problems(text: str) -> list[str]:
    """Entries in a .trivyignore that aren't an ID directly under '# <reason>; review by YYYY-MM-DD'."""
    lines = text.splitlines()
    bad = []
    for i, line in enumerate(lines):
        entry = line.strip()
        if not entry or entry.startswith("#"):
            continue
        if not re.match(r"^(CVE|GHSA)-", entry) or i == 0 or not IGNORE_REASON.match(lines[i - 1].strip()):
            bad.append(entry)
    return bad


def test_trivyignore_entries_have_a_reason_and_review_date():
    assert ignore_problems("CVE-2026-0001\n") == ["CVE-2026-0001"]  # the check itself works
    assert ignore_problems("# no fix upstream; review by 2027-01-31\nCVE-2026-0001\n") == []
    assert ignore_problems((REPO / ".trivyignore").read_text(encoding="utf-8")) == []


# ---- CodeQL (codeql.yml) ----

def test_codeql_covers_every_language_and_runs_on_prs_main_and_weekly():
    codeql = workflow("codeql.yml")
    on = codeql[True]  # PyYAML reads the key `on` as True
    assert on["pull_request"]["branches"] == ["main"]
    assert on["push"]["branches"] == ["main"]
    assert on["schedule"]
    (job,) = codeql["jobs"].values()
    languages = {m["language"] for m in job["strategy"]["matrix"]["include"]}
    assert languages == {"csharp", "python", "go", "javascript-typescript", "actions"}
    assert job["permissions"]["security-events"] == "write"
    used = [s.get("uses", "") for s in steps(job)]
    assert any("github/codeql-action/init@" in u for u in used)
    assert any("github/codeql-action/analyze@" in u for u in used)


# ---- Dependabot (dependabot.yml) ----

def test_dependabot_covers_python_and_base_images():
    updates = yaml.safe_load((REPO / ".github" / "dependabot.yml").read_text(encoding="utf-8"))["updates"]
    covered = {(u["package-ecosystem"], d) for u in updates for d in u.get("directories", [u.get("directory")])}
    assert ("uv", "/services/ai") in covered
    for d in ["/services/ledger", "/services/ai", "/services/pulse", "/apps/web"]:
        assert ("docker", d) in covered, d
    assert all(u["schedule"]["interval"] == "weekly" for u in updates)


# ---- review fix pass ----

def test_accepted_findings_stay_visible_in_the_security_tab():
    # .trivyignore only stops a finding from blocking; the SARIF run must still report it.
    scan = workflow("images.yml")["jobs"]["scan"]
    sarif_run = next(s["run"] for s in steps(scan) if "--format sarif" in s.get("run", ""))
    assert "--ignorefile /dev/null" in sarif_run
    assert "--ignorefile" not in steps(scan)[gate_index(scan)]["run"]  # the gate honours .trivyignore


def assert_ships_only_the_upgraded_runtime_stage(service: str) -> None:
    """no-cache-filters matches a stage by name: `runtime` must be the one that upgrades, and all that ships (the last
    stage) must come from it, so nothing in the image can be older than that build's upgrade."""
    dockerfile = (REPO / "services" / service / "Dockerfile").read_text(encoding="utf-8")
    *_, runtime, image = re.split(r"^(?=FROM )", dockerfile, flags=re.M)
    assert re.match(r"FROM python:\S+ AS runtime\n", runtime)
    assert re.search(r"^RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y\b", runtime, re.M)
    assert image.startswith("FROM scratch AS image\n")
    copies = re.findall(r"^(?:COPY|ADD) .*", image, re.M)
    assert copies and all(copy.startswith("COPY --from=runtime /") for copy in copies), copies


def test_ai_runtime_security_updates_are_never_served_from_cache():
    # The ai runtime stage runs apt-get upgrade: a cached layer would freeze it at the first build's packages.
    build = workflow("images.yml")["jobs"]["build"]
    ai = next(m for m in build["strategy"]["matrix"]["include"] if m["name"] == "kitty-ai")
    assert ai["no-cache-filters"] == "runtime"
    push = next(s for s in steps(build) if "docker/build-push-action" in s.get("uses", ""))
    assert "matrix.no-cache-filters" in push["with"]["no-cache-filters"]
    assert_ships_only_the_upgraded_runtime_stage("ai")


def test_ledger_runtime_security_updates_are_never_served_from_cache():
    # Like ai's: this runtime stage runs apt-get upgrade and installs Poppler; a cached layer would freeze both.
    build = workflow("images.yml")["jobs"]["build"]
    ledger = next(m for m in build["strategy"]["matrix"]["include"] if m["name"] == "kitty-ledger")
    assert ledger.get("no-cache-filters") == "runtime"
    push = next(s for s in steps(build) if "docker/build-push-action" in s.get("uses", ""))
    assert push["with"]["no-cache-filters"] == "${{ matrix.no-cache-filters }}"
    assert_ships_only_the_upgraded_runtime_stage("ledger")


def test_web_runtime_gets_alpine_security_updates_never_from_cache():
    # node:24-alpine lags Alpine's fixes (openssl, zlib): the runtime stage upgrades them, uncached like ai's.
    build = workflow("images.yml")["jobs"]["build"]
    web = next(m for m in build["strategy"]["matrix"]["include"] if m["name"] == "kitty-web")
    assert web.get("no-cache-filters") == "runtime"
    dockerfile = (REPO / "apps" / "web" / "Dockerfile").read_text(encoding="utf-8")
    runtime = dockerfile[re.search(r"^FROM node:\S+ AS runtime$", dockerfile, re.M).end():]
    assert re.search(r"^RUN apk upgrade --no-cache\b", runtime, re.M)


def test_pulse_runtime_is_a_pinned_nonroot_static_image():
    # debian12's tzdata and ca-certificates lack DLA fixes. The digest itself isn't repeated here, so refreshing it
    # (services/pulse/README.md, "Runtime image") only touches the Dockerfile.
    dockerfile = (REPO / "services" / "pulse" / "Dockerfile").read_text(encoding="utf-8")
    lines = [line.strip() for line in dockerfile.splitlines() if line.strip() and not line.strip().startswith("#")]
    build_from, runtime_from = [i for i, line in enumerate(lines) if line.startswith("FROM ")]
    build, runtime = lines[build_from:runtime_from], lines[runtime_from:]
    assert re.fullmatch(r"FROM --platform=\$BUILDPLATFORM golang:\d+\.\d+\.\d+ AS build", build[0]), build[0]
    (compile_step,) = [line for line in build if "go build" in line]
    for setting in ("CGO_ENABLED=0", "GOOS=$TARGETOS", "GOARCH=$TARGETARCH"):  # static, and for both platforms
        assert setting in compile_step, setting
    # No --platform here: the digest is a multi-arch index, and each build takes its own platform from it.
    assert re.fullmatch(r"FROM gcr\.io/distroless/static-debian13:nonroot@sha256:[0-9a-f]{64}", runtime[0]), runtime[0]
    # Nothing else in the stage: no RUN or shell-form entrypoint (there is no shell), no USER undoing nonroot.
    assert runtime[1:] == ["COPY --from=build /out/pulse /pulse", "EXPOSE 5090", 'ENTRYPOINT ["/pulse"]']


def test_dependabot_never_proposes_a_base_image_major():
    # No PR builds an image, so a major (.NET 11 runtime for a net10.0 app) would merge green and break production.
    updates = yaml.safe_load((REPO / ".github" / "dependabot.yml").read_text(encoding="utf-8"))["updates"]
    docker = next(u for u in updates if u["package-ecosystem"] == "docker")
    assert {"dependency-name": "*", "update-types": ["version-update:semver-major"]} in docker.get("ignore", [])


def test_dependabot_leaves_python_minors_and_the_otel_api_to_people():
    # A Python minor (3.13 → 3.15) in ai's Dockerfile is never built on a PR, so it would merge green and could fail on
    # main or crash ai; @opentelemetry/api must stay below what the OpenTelemetry JS SDK under @vercel/otel accepts.
    updates = yaml.safe_load((REPO / ".github" / "dependabot.yml").read_text(encoding="utf-8"))["updates"]
    docker = next(u for u in updates if u["package-ecosystem"] == "docker")
    assert {"dependency-name": "python", "update-types": ["version-update:semver-minor"]} in docker.get("ignore", [])
    npm = next(u for u in updates if u["package-ecosystem"] == "npm")
    assert any(i["dependency-name"] == "@opentelemetry/api" for i in npm.get("ignore", []))


def test_dependabot_leaves_uv_in_dockerfiles_to_people():
    # uv is pinned in ai's Dockerfile and in three workflows (setup-uv); Dependabot's docker updates only see the
    # Dockerfile, so its bumps would leave CI on another uv (#57, #67). uv moves by hand, everywhere at once.
    updates = yaml.safe_load((REPO / ".github" / "dependabot.yml").read_text(encoding="utf-8"))["updates"]
    docker = next(u for u in updates if u["package-ecosystem"] == "docker")
    assert any(i["dependency-name"] == "astral-sh/uv" and "update-types" not in i for i in docker.get("ignore", []))


def test_dependabot_leaves_expo_pinned_mobile_packages_to_expo_upgrades():
    # Expo SDK 58 is built against exact versions of its native modules; a bump outside `npx expo install --fix` (as in
    # #93, async-storage 2 → 3) breaks the app at runtime. Every scope the mobile app takes native modules from is covered.
    updates = yaml.safe_load((REPO / ".github" / "dependabot.yml").read_text(encoding="utf-8"))["updates"]
    npm = next(u for u in updates if u["package-ecosystem"] == "npm")
    ignored = {i["dependency-name"] for i in npm.get("ignore", []) if "update-types" not in i}
    for name in ["expo", "expo-*", "react-native", "react-native-*", "@react-native/*", "@react-native-community/*",
                 "@react-native-async-storage/*"]:
        assert name in ignored, name
