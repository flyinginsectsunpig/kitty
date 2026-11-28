# Kitty Phase 5c: Security Scanning Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Trivy blocks fixable critical/high vulnerabilities from being deployed, CodeQL analyses the code, and
Dependabot covers Python and the Docker base images, with every finding visible in GitHub's Security tab.

**Architecture:** `images.yml` becomes build (push `sha-` only) → scan (Trivy per image, SARIF upload, then gate)
→ `latest` (retag) → `deploy-tag`. A new `codeql.yml` runs advanced-setup CodeQL. `dependabot.yml` gains `uv` and
`docker`. A pytest file in `deploy/tests` pins the workflows' shape, so the CI `charts` job guards it.

**Tech Stack:** GitHub Actions, the Trivy CLI (checksum-verified, no third-party action), `github/codeql-action`
(`init`, `analyze` and `upload-sarif`), Dependabot, pytest + PyYAML.

**Spec:** `docs/superpowers/specs/2026-11-28-kitty-phase5c-security-scanning-design.md`

## Global Constraints

- Every `uses:` is pinned by a full 40-character commit SHA with a `# vX.Y.Z` comment (the repo's convention).
  Reusable local workflows (`./…`) are exempt.
- No third-party action for Trivy. Install the CLI from its GitHub release and verify its sha256 against the
  release's checksums file, the same pattern as helm and kubeconform in `deploy.yml`. Pin the version in `env`.
- The gate is exactly: `--severity CRITICAL,HIGH --ignore-unfixed --exit-code 1`, scanning `--scanners vuln`,
  `--platform linux/arm64`, the image `ghcr.io/<owner>/<image>:sha-<7>`, honouring `.trivyignore`.
- The SARIF upload covers all severities, uploads before the gate step runs, and uses one category per image:
  `trivy-<image>` (for example `trivy-kitty-ledger`).
- Minimal permissions: workflow-level `contents: read`. Jobs widen only what they need (`packages: write`,
  `security-events: write`, `contents: write` for `deploy-tag` as today).
- `.trivyignore` entries: an ID line (`CVE-…` or `GHSA-…`) directly preceded by a comment line of the form
  `# <reason>; review by YYYY-MM-DD`.
- Dependabot security updates are a repo setting. Change it only after the owner's explicit OK in chat.
- No new dependencies in any service. The tests use only pytest and PyYAML (already used by `deploy/tests`).

## Review Focus

1. **Trivy's vulnerability database rate-limits the download** (`TOOMANYREQUESTS` from ghcr.io), failing a scan for
   non-security reasons and blocking a deploy. Expect: pass `--db-repository
   mirror.gcr.io/aquasec/trivy-db,ghcr.io/aquasecurity/trivy-db`, and the same pair for `--java-db-repository`.
   Test in Task 1.
2. **One image's scan fails while the others pass.** Expect: nothing is retagged or deployed, but every image's
   SARIF still uploads. Use matrix `fail-fast: false`, and `latest` needs the whole `scan` matrix. Test in Task 1.
3. **The gate scans a different image than the one deployed** (amd64, or `latest`). Expect: the gate scans the
   arm64 platform of the exact `sha-` tag that `deploy-tag` will write. Test in Task 1.
4. **Findings vanish exactly when they matter**, because the SARIF upload is skipped once the gate fails. Expect:
   the upload step comes before the gate step in the job. Test in Task 1.
5. **A `.trivyignore` entry without a reason or review date** (silent acceptance). Expect: the test rejects it.
   Test in Task 1.

---

### Task 1: Trivy gate in `images.yml`, with its tests

**Files:**
- Create: `deploy/tests/test_security_workflows.py`, `.trivyignore`
- Modify: `.github/workflows/images.yml` (`build` tags, new `scan` and `latest` jobs, `deploy-tag.needs`),
  `.github/workflows/deploy.yml` (the `paths` filters on push and pull_request add `.github/workflows/images.yml`,
  `.github/workflows/codeql.yml`, `.github/dependabot.yml` and `.trivyignore`, so these tests run when those change)

**Interfaces:**
- Produces: `deploy/tests/test_security_workflows.py` helpers `workflow(name: str) -> dict` (parsed
  `.github/workflows/<name>`; note that PyYAML parses the key `on` as `True`) and `steps(job: dict) -> list[dict]`.
  Tasks 3 and 4 add their tests to this file.
- Produces: job ids `build`, `scan`, `latest`, `deploy-tag` in `images.yml`, and the env var `TRIVY_VERSION`.

- [ ] **Step 1: Write the failing tests** in `deploy/tests/test_security_workflows.py`:
  - `test_build_pushes_only_the_sha_tag`: the `build` job's build-push step's `tags` mention the `sha` output and do
    not contain `:latest`.
  - `test_scan_gates_fixable_critical_and_high`: job `scan` has `needs: build`, `strategy.fail-fast` is `False`,
    and its matrix image names equal `build`'s. A step's `run` contains all of `--severity CRITICAL,HIGH`,
    `--ignore-unfixed`, `--exit-code 1`, `--scanners vuln`, `--platform linux/arm64`, `:sha-` and
    `mirror.gcr.io/aquasec/trivy-db`.
  - `test_findings_upload_before_the_gate`: in `scan`, the step using `github/codeql-action/upload-sarif` comes
    before the gating step, and its `category` contains `trivy-` and the matrix name. `scan.permissions` includes
    `security-events: write`.
  - `test_trivy_is_pinned_and_verified`: `images.yml` env has `TRIVY_VERSION`, and the install step's `run`
    contains `sha256sum -c`.
  - `test_only_scanned_images_are_deployed`: `latest.needs` includes `scan`; `deploy-tag.needs` includes `latest`;
    `latest`'s run uses `docker buildx imagetools create`.
  - `test_every_action_is_pinned_by_sha`: for every file in `.github/workflows/`, each `uses:` that doesn't start
    with `./` matches `@[0-9a-f]{40}`.
  - `test_trivyignore_entries_have_a_reason_and_review_date`: each non-blank, non-comment line of `.trivyignore`
    matches `^(CVE|GHSA)-` and is directly preceded by a line matching
    `^# .+; review by \d{4}-\d{2}-\d{2}$`. Also check the helper against an inline bad sample (an ID with no comment
    is rejected), so an empty file can't make the test vacuous.

- [ ] **Step 2: Run them to verify they fail**

  Run: `uv run -q --with pytest --with pyyaml pytest deploy/tests/test_security_workflows.py -q`
  Expected: FAIL. No `scan` or `latest` job, `build` still tags `:latest`, and `.trivyignore` is missing. The SHA
  pinning test should already pass (it's a regression guard).

- [ ] **Step 3: Implement.**
  - Create `.trivyignore` with a header comment that explains the entry format from Global Constraints, and no
    entries.
  - In `images.yml`:
    - `build`: push only `:sha-<7>`, and expose the image and sha tag as job outputs, or recompute them in `scan`.
    - Add `scan`: the same matrix, `fail-fast: false`, permissions `contents: read`, `packages: read`,
      `security-events: write`. Steps:
      1. Install Trivy `${TRIVY_VERSION}` (`trivy_<ver>_Linux-64bit.tar.gz` plus `trivy_<ver>_checksums.txt`,
         `sha256sum -c`).
      2. Run 1 writes SARIF of all severities (`--exit-code 0`).
      3. `upload-sarif` with category `trivy-${{ matrix.name }}`.
      4. Run 2 is the gate.

      Both runs set `TRIVY_USERNAME=${{ github.actor }}` and `TRIVY_PASSWORD=${{ secrets.GITHUB_TOKEN }}`, plus the
      `--db-repository` and `--java-db-repository` mirror pairs. Run 2 reuses run 1's cache.
    - Add `latest`: the same matrix, needs `scan`, logs in to GHCR,
      `docker buildx imagetools create -t <image>:latest <image>:sha-<7>`.
    - `deploy-tag.needs: [latest]`, which transitively needs `scan`.
  - Use `github/codeql-action/upload-sarif` at the latest v4 release's commit SHA. Look it up with
    `gh api repos/github/codeql-action/git/ref/tags/<tag>` and dereference annotated tags. Use the same SHA in
    Task 3.
  - Update the comment at the top of `build` ("Only images whose tests passed are published…") to say that
    `latest` and deploys also need a clean scan.

- [ ] **Step 4: Run the tests to verify they pass**

  Run: `uv run -q --with pytest --with pyyaml pytest deploy/tests -q` (with helm on PATH)
  Expected: all pass (210 plus the new ones).

- [ ] **Step 5: Commit**

  `git add .trivyignore deploy/tests/test_security_workflows.py .github/workflows/images.yml .github/workflows/deploy.yml`
  `git commit -m "feat(ci): trivy scans each image and blocks fixable critical and high findings from deploying"`

### Task 2: Baseline today's images so the first gate doesn't block

**Files:**
- Modify (only if findings require it): the `FROM` lines in `services/{ledger,ai,pulse}/Dockerfile` and
  `apps/web/Dockerfile`, or a package pin in a service. Possibly `.trivyignore`, only for findings with no fix.

**Interfaces:**
- Consumes: Task 1's exact gate flags and `TRIVY_VERSION`.

- [ ] **Step 1: Scan the images running in production** (the current tags in
  `deploy/values/production/kitty-*.yaml`) locally, with the same gate flags. Use Docker with the official image
  `aquasec/trivy:<TRIVY_VERSION>`, pinned by version, and docker's credentials for GHCR if needed. Save each
  result to the workspace.
  Expected: a list of fixable CRITICAL/HIGH findings per image, or none.
- [ ] **Step 2: For each fixable finding**, take the smallest fix: a newer patch tag of the same base image, or a
  bumped package version.
  - Rebuild that image locally for `linux/arm64` (buildx) and rescan it with the gate. Expected: exit 0.
  - Run that service's test suite. Expected: green.
  - Commit each fix separately: `fix(<service>): <base image or package> to <version> for <CVE ids>`.
  - A finding with no fix never blocks, so it needs no entry. An ignore entry is only for a fixable finding the
    owner decides to accept, and it needs a ledger ruling plus the dated comment.
- [ ] **Step 3: Record** each image's result (clean, or fixed by which commit) in the ledger. If nothing needed
  fixing, this task is a ledger line with no commit.

### Task 3: CodeQL workflow

**Files:**
- Create: `.github/workflows/codeql.yml`
- Modify: `deploy/tests/test_security_workflows.py`

**Interfaces:**
- Consumes: Task 1's `workflow()` helper and the `github/codeql-action` SHA.

- [ ] **Step 1: Write the failing test**
  `test_codeql_covers_every_language_and_runs_on_prs_main_and_weekly`:
  - the matrix languages equal `{"csharp", "python", "go", "javascript-typescript", "actions"}`;
  - `on` has `pull_request` (branches `[main]`), `push` (branches `[main]`) and `schedule`;
  - the job's permissions include `security-events: write`;
  - it uses `github/codeql-action/init` and `/analyze`.
- [ ] **Step 2: Run it.** Expected: FAIL (no `codeql.yml`).
- [ ] **Step 3: Implement** `codeql.yml`:
  - Matrix entries pair a language with a build mode: `none` for csharp, python, javascript-typescript and actions;
    `autobuild` for go, after `actions/setup-go` with `go-version-file: services/pulse/go.mod` and the same pinned
    SHA as `pulse.yml`.
  - `fail-fast: false`.
  - Weekly cron at `"23 3 * * 1"`.
  - `analyze` with `category: "/language:${{ matrix.language }}"`.
  - Workflow-level `contents: read`.
- [ ] **Step 4: Run the deploy tests.** Expected: all pass.
- [ ] **Step 5: Commit.** `feat(ci): codeql analyses every language on prs, main and weekly`

### Task 4: Dependabot covers Python and the base images

**Files:**
- Modify: `.github/dependabot.yml`, `deploy/tests/test_security_workflows.py`

- [ ] **Step 1: Write the failing test** `test_dependabot_covers_python_and_base_images`:
  - entries exist for `("uv", "/services/ai")` and `("docker", d)` for each `d` in `["/services/ledger",
    "/services/ai", "/services/pulse", "/apps/web"]`;
  - every entry's schedule interval is `weekly`.
- [ ] **Step 2: Run it.** Expected: FAIL.
- [ ] **Step 3: Implement**, matching the file's existing entry style (grouping, labels, limits, if it uses any).
- [ ] **Step 4: Run the tests.** Expected: all pass.
- [ ] **Step 5: Commit.** `feat(ci): dependabot updates python and docker base images`
- [ ] **Step 6 (owner's OK in chat first):** check `gh api repos/<repo>/vulnerability-alerts` (204 means on), then
  turn on security updates with `gh api -X PUT repos/<repo>/automated-security-fixes`. Verify with a GET. Ledger
  the result.

### Task 5: Runbook, PR and the first real gate

**Files:**
- Modify: `deploy/k3s/RUNBOOK.md`: "How a change reaches the server" (step 1 gains the scan), and a new section
  "Security scanning" (what blocks a deploy, where findings are, how to accept one in `.trivyignore`, how to re-run
  a blocked deploy after a fix).

- [ ] **Step 1: Write the runbook changes.** Run the full deploy suite. Expected: all pass. Commit:
  `docs(deploy): runbook covers the security scans`.
- [ ] **Step 2: Push, open a PR** with a full description, and wait for CI on the PR. CodeQL runs on the PR here
  for the first time. Expected: all checks green, and CodeQL results visible. Record CodeQL's alert count by
  severity in the ledger; any findings are triaged in the PR description, not fixed here unless trivial and
  in-scope.
- [ ] **Step 3: After the owner merges** (their "Merge" or "Merge when green" only), watch the `images` run on
  `main`. Expected:
  - `scan` passes for all four images, with SARIF in the Security tab under four `trivy-kitty-*` categories;
  - `latest` retags;
  - `deploy-tag` commits;
  - Argo CD rolls out (read-only `kubectl` check).
  - If `scan` blocks, the deploy correctly didn't happen: fix through Task 2's process in a follow-up PR.
