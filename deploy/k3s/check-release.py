#!/usr/bin/env python3
"""Lets a release continue only when every check on its commit has passed. Used by .github/workflows/images.yml, before
the images become :latest and are deployed.

Waits (up to WAIT_SECONDS) for the workflows that the push of GITHUB_SHA to main started, other than this run itself:
codeql.yml must be among them, and deploy.yml too while deploy/pending-v2 holds charts to promote (promote-v2.sh).
Exits 1 if one ends as anything but a success, a required one never appears, the wait runs out, or main has moved on to
a newer code commit ([skip ci] tag commits don't count, as in commit-image-tag.sh).

Needs GH_TOKEN (actions: read, contents: read) and the variables GitHub Actions sets. Standard library only.
Usage: python3 deploy/k3s/check-release.py
"""

import http.client
import json
import os
import pathlib
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

PENDING = pathlib.Path(__file__).resolve().parents[2] / "deploy" / "pending-v2"
WORKFLOWS = ".github/workflows/"
WAIT_SECONDS = 45 * 60  # deploy.yml's k3d job alone may take 40 minutes
POLL_SECONDS = 30
REQUEST_SECONDS = 30
PAGE = 100


class Blocked(Exception):
    """This commit must not be released."""


def github(base: str, token: str):
    """fetch(path, **query) -> parsed JSON, for paths under `base`."""

    def fetch(path: str, **query) -> dict:
        request = urllib.request.Request(
            f"{base}{path}?{urllib.parse.urlencode(query)}",
            headers={"Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28"},
        )
        request.add_unredirected_header("Authorization", f"Bearer {token}")  # a redirect never carries the token away
        with urllib.request.urlopen(request, timeout=REQUEST_SECONDS) as response:
            return json.load(response)

    return fetch


def check_current(fetch, sha: str) -> None:
    """Raises Blocked unless `sha` is still the newest code commit on main."""
    newer = fetch(f"/compare/{sha}...main", per_page=PAGE)
    commits = newer["commits"]
    if (
        newer["status"] not in ("identical", "ahead")
        or newer["total_commits"] != len(commits)
        or any("[skip ci]" not in c["commit"]["message"] for c in commits)
    ):
        raise Blocked(f"main has moved on from {sha}")


def unfinished(fetch, sha: str, own_run: int, required: set[str]) -> list[str]:
    """What the release still waits for. Raises Blocked if a workflow ended as anything but a success."""
    page = fetch("/actions/runs", head_sha=sha, event="push", branch="main", per_page=PAGE)
    if page["total_count"] > len(page["workflow_runs"]):
        raise Blocked(f"more than {PAGE} workflow runs on {sha}: can't check them all")
    runs = [
        (r["path"].split("@")[0], r["status"], r["conclusion"])
        for r in page["workflow_runs"]
        if r["id"] != own_run and (r["head_sha"], r["event"], r["head_branch"]) == (sha, "push", "main")
    ]
    bad = [f"{path}: {end}" for path, status, end in runs if status == "completed" and end != "success"]
    if bad:
        raise Blocked("; ".join(bad))
    missing = required - {path for path, _, _ in runs}
    return [f"{path}: {status}" for path, status, _ in runs if status != "completed"] + [
        f"{path}: no run yet" for path in sorted(missing)
    ]


def wait_for_checks(fetch, sha: str, own_run: int, required: set[str], clock=time.monotonic, sleep=time.sleep) -> None:
    deadline = clock() + WAIT_SECONDS
    while True:
        try:
            waiting = unfinished(fetch, sha, own_run, required)
            check_current(fetch, sha)
        except urllib.error.HTTPError as e:
            if e.code < 500:
                raise Blocked(f"the GitHub API answered {e.code}") from None
            waiting = [f"the GitHub API answered {e.code}"]
        except (OSError, http.client.HTTPException, json.JSONDecodeError) as e:
            waiting = [f"the GitHub API can't be read ({type(e).__name__})"]
        if not waiting:
            return
        if clock() >= deadline:
            raise Blocked(f"timed out after {WAIT_SECONDS // 60} minutes: {'; '.join(waiting)}")
        print(f"waiting: {'; '.join(waiting)}", flush=True)
        sleep(POLL_SECONDS)


def setting(name: str, pattern: str) -> str:
    value = os.environ.get(name, "")
    if not re.fullmatch(pattern, value):
        raise Blocked(f"{name} is missing or not as expected")  # never the value: it may be the token
    return value


def main() -> int:
    try:
        token = setting("GH_TOKEN", r"[!-~]+")
        api = setting("GITHUB_API_URL", r"https://[\w.-]+(/[\w.-]+)*")
        repository = setting("GITHUB_REPOSITORY", r"[\w.-]+/[\w.-]+")
        sha = setting("GITHUB_SHA", r"[0-9a-f]{40}")
        own_run = int(setting("GITHUB_RUN_ID", r"[0-9]+"))
        setting("GITHUB_REF", r"refs/heads/main")
        required = {WORKFLOWS + "codeql.yml"} | ({WORKFLOWS + "deploy.yml"} if PENDING.exists() else set())
        wait_for_checks(github(f"{api}/repos/{repository}", token), sha, own_run, required)
    except Blocked as e:
        print(f"release blocked: {e}", file=sys.stderr)
        return 1
    print(f"every check on {sha} passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
