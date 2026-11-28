# Kitty Phase 5c: security scanning (design)

Approved by the owner 2026-11-28. A small change: one workflow changed, one added, one config extended.
Parent: `2026-11-15-kitty-design.md` §CI/CD ("build image, Trivy scan, push to GHCR … CodeQL, Dependabot, secret
scanning on the repo"); phase split in `2026-11-27-kitty-phase5a-k3s-design.md` §1.

## Why

Supply-chain security scanning is one of the skills Kitty exists to show (parent §1), and Kitty is a real app friends
use. Today `images.yml` pushes every image and deploys it straight away. Nothing looks at what the images contain or
at the code's security, so a known, fixable vulnerability would ship and run unnoticed.

## Goals

- **No fixable critical or high vulnerability reaches the server.** Trivy scans each built image before it is
  deployed. A finding that is CRITICAL or HIGH **and has a fix available** fails the scan, and that image isn't
  tagged `latest` or deployed. The server keeps running the previous images.
- **Every finding is visible** in GitHub's Security tab (SARIF uploads), whether or not it blocks.
- **CodeQL** analyses the code (C#, Python, Go, JavaScript/TypeScript, and the GitHub Actions workflows) on PRs, on
  `main` and weekly. It reports to the Security tab and annotates PRs.
- **Dependabot** also covers Python (uv, `services/ai`) and the Dockerfiles' base images, and opens security-fix PRs.

## Non-goals

- Scanning Helm charts, Terraform or Dockerfiles for misconfiguration (Trivy `config`).
- SBOMs, image signing or provenance attestations.
- Blocking merges on CodeQL findings (it reports only for now).
- Scanning images on every PR (that would need four multi-arch builds per PR).

## Anti-goals

- A gate that blocks on things nobody can fix (unfixed CVEs in a base image). That would teach everyone to bypass it.
- Accepting a finding silently. Every exception is a line in `.trivyignore` with a reason and a review date, made in
  a PR.

## Approaches considered

1. **Block deploys on fixable CRITICAL/HIGH, report everything (chosen).** It's actionable: a blocked finding is
   almost always a base-image or package bump. It shows a real gate, with a visible, reviewed escape hatch.
2. **Report only.** It never gets in the way, but nothing is stopped and a Security tab nobody watches protects
   nothing. Rejected.
3. **Scan per PR, before merge.** It catches problems earliest, but each PR would need four multi-arch image builds,
   which is slow, and the gate before deploy already protects the server. Rejected.

For CodeQL, a **workflow file in the repo (advanced setup)** was chosen over GitHub's one-click default setup. It's
versioned, reviewable and explainable (parent §3: the owner can explain every line).

## Design

**`images.yml` (main only):**
1. `build` (matrix of four images) pushes only `:sha-<7>`, no longer `:latest`.
2. `scan` (same matrix, needs `build`) runs Trivy on `ghcr.io/<owner>/<image>:sha-<7>` for platform `linux/arm64`
   (what the Oracle A1 server runs), with vulnerability scanning only:
   - a SARIF upload of all severities to code scanning, one category per image;
   - a gating run with `--severity CRITICAL,HIGH --ignore-unfixed --exit-code 1`, honouring the repo's
     `.trivyignore`.
3. `latest` (needs `scan`) re-tags each `:sha-<7>` as `:latest` without rebuilding (`docker buildx imagetools
   create`).
4. `deploy-tag` needs `scan` (and `latest`). A failed scan stops it, so Argo CD never sees the new tag.

The Trivy version and its action are pinned by commit SHA, like every other action in the repo.

**`.trivyignore`** at the repo root starts empty, apart from a header comment explaining the format: one CVE per line,
each with a comment giving the reason and a review date.

**`codeql.yml` (new):** languages `csharp`, `python`, `go`, `javascript-typescript` and `actions`. Triggers are
pull requests to `main`, pushes to `main`, and weekly. Use `build-mode: none` wherever CodeQL supports it, and the
lightest build otherwise. It needs `security-events: write`; permissions stay minimal.

**`dependabot.yml`:** add `uv` for `/services/ai`, and `docker` for each Dockerfile directory (`/services/ledger`,
`/services/ai`, `/services/pulse`, `/apps/web`), weekly like the rest.

**Repo setting:** turn on Dependabot security updates. This is the owner's setting, changed only with their OK.

**Runbook:** a short section covering what blocks a deploy, where findings show up, and how to accept one through
`.trivyignore`.

## Left to the builder

- The exact Trivy action or CLI invocation, and how the SARIF upload and the gating run share one scan (for example,
  scan once to JSON and convert, or run twice from the cache).
- CodeQL's build mode per language, if `none` isn't supported or gives poor results.
- Whether the first run on `main` blocks because of today's images. If it does, fix those findings (bump the base
  image) as part of this phase rather than ignoring them, unless no fix exists.
- How to test the workflows: workflow lint plus repo tests asserting the gate's flags and job order, in the style of
  `deploy/tests`, plus a real run on `main`.
