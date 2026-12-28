#!/usr/bin/env python3
"""Turns a snapshot of GitHub's open security alerts into a short baseline to review: stored outside the repository.
It never calls GitHub, blocks nothing and accepts nothing (that's .trivyignore). RUNBOOK.md, "The alert baseline", says
how to take the snapshot:

    {"asOf": "<ISO time>", "cs": [open code-scanning alerts on main], "db": [open Dependabot alerts]}

Trivy's and Dependabot's alerts stay apart, one row per alert. "ids" counts each vulnerability once, however many images,
packages or manifests it's in. A Trivy row's severity is Trivy's own (the one the deploy gate reads), which can differ
from the level GitHub shows. Standard library only.

Usage: python3 deploy/k3s/dependency-baseline.py <snapshot.json> <baseline.json> [--compare <older baseline.json>]
"""

import argparse
import json
import pathlib
import re
import sys
from collections import Counter
from datetime import datetime

SEVERITIES = ["critical", "high", "medium", "low", "unknown"]
MESSAGE_FIELDS = ["Package", "Installed Version", "Severity", "Fixed Version"]
FINDING = {"trivy": ["id", "image", "package"], "dependabot": ["id", "package", "manifest"]}  # what --compare matches on


def known_severity(value: str, number: int) -> str:
    if value.lower() not in SEVERITIES:
        raise ValueError(f"alert {number}: unexpected severity {value!r}")
    return value.lower()


def trivy_row(alert: dict) -> dict:
    number, seen = alert["number"], alert["most_recent_instance"]
    if seen["ref"] != "refs/heads/main":
        raise ValueError(f"alert {number}: on {seen['ref']}, not main")
    image = re.fullmatch(r"trivy-(kitty-[a-z]+)", seen["category"])  # location.path is a file inside the image
    if not image:
        raise ValueError(f"alert {number}: unexpected category {seen['category']!r}")
    lines = (line.partition(":") for line in seen["message"]["text"].splitlines())
    fields = {name: value.strip() for name, colon, value in lines if colon}
    missing = [name for name in MESSAGE_FIELDS if name not in fields]
    if missing:
        raise ValueError(f"alert {number}: no {', '.join(missing)} in its message")
    return {
        "alert": number,
        "severity": known_severity(fields["Severity"], number),
        "id": alert["rule"]["id"],
        "image": image[1],
        "package": fields["Package"],
        "installed": fields["Installed Version"],
        "fixed": fields["Fixed Version"] or None,
    }


def dependabot_row(alert: dict) -> dict:
    number, advisory = alert["number"], alert["security_advisory"]
    patched = alert["security_vulnerability"]["first_patched_version"]
    return {
        "alert": number,
        "severity": known_severity(advisory["severity"], number),
        "id": advisory["ghsa_id"],
        "cve": advisory["cve_id"],
        "package": alert["dependency"]["package"]["name"],
        "manifest": alert["dependency"]["manifest_path"],
        "fixed": patched["identifier"] if patched else None,
    }


def check_alerts(source: str, alerts: list[dict]) -> None:
    repeated = [number for number, times in Counter(a["number"] for a in alerts).items() if times > 1]
    if repeated:  # the list moved while its pages were read, so others may be missing
        raise ValueError(f"{source}: alerts {repeated} appear twice; take the snapshot again")
    closed = [a["number"] for a in alerts if a["state"] != "open"]
    if closed:
        raise ValueError(f"{source}: alerts {closed} aren't open")


def by_urgency(source: str, rows: list[dict]) -> list[dict]:
    return sorted(rows, key=lambda r: (SEVERITIES.index(r["severity"]), *(r[k] for k in FINDING[source]), r["alert"]))


def counts(rows: list[dict]) -> dict:
    def count(some: list[dict]) -> dict:
        return {
            "alerts": len(some),
            "ids": len({r["id"] for r in some}),
            "alertsWithFix": sum(r["fixed"] is not None for r in some),
        }

    return {**count(rows), "bySeverity": {s: count([r for r in rows if r["severity"] == s]) for s in SEVERITIES}}


def build(snapshot: dict) -> dict:
    if datetime.fromisoformat(snapshot["asOf"]).tzinfo is None:
        raise ValueError("asOf has no time zone")
    check_alerts("cs", snapshot["cs"])
    check_alerts("db", snapshot["db"])
    scanned = [a for a in snapshot["cs"] if a["tool"]["name"] == "Trivy"]
    others = Counter(a["tool"]["name"] for a in snapshot["cs"] if a["tool"]["name"] != "Trivy")
    trivy = by_urgency("trivy", [trivy_row(a) for a in scanned])
    dependabot = by_urgency("dependabot", [dependabot_row(a) for a in snapshot["db"]])
    commits = {(a["most_recent_instance"]["category"], a["most_recent_instance"]["commit_sha"]) for a in scanned}
    scans: dict[str, list[str]] = {}
    for category, sha in sorted(commits):
        scans.setdefault(category.removeprefix("trivy-"), []).append(sha)
    return {
        "asOf": snapshot["asOf"],
        "scannedCommits": scans,
        "codeScanningLeftOut": dict(sorted(others.items())),  # CodeQL's alerts are about code, not dependencies
        "counts": {"trivy": counts(trivy), "dependabot": counts(dependabot)},
        "trivy": trivy,
        "dependabot": dependabot,
    }


def render(baseline: dict) -> str:
    """JSON with each alert on one line, so a refresh reads well as a git diff."""
    parts = []
    for name, value in baseline.items():
        if isinstance(value, list) and value:
            text = "[\n" + ",\n".join(f"    {json.dumps(row)}" for row in value) + "\n  ]"
        else:
            text = json.dumps(value, indent=2).replace("\n", "\n  ")
        parts.append(f"  {json.dumps(name)}: {text}")
    return "{\n" + ",\n".join(parts) + "\n}\n"


def findings(source: str, rows: list[dict]) -> dict[tuple, str]:
    """What is known about each finding, whatever its alert numbers."""
    details: dict[tuple, set[str]] = {}
    for r in rows:
        installed = [r["installed"]] if "installed" in r else []
        detail = ", ".join([r["severity"], *installed, f"fix {r['fixed'] or 'none'}"])
        details.setdefault(tuple(r[k] for k in FINDING[source]), set()).add(detail)
    return {key: " | ".join(sorted(some)) for key, some in details.items()}


def compare(old: dict, new: dict) -> list[str]:
    """One line per finding that is new (+), gone (-) or changed (~), under each source's totals."""
    lines = []
    for source in FINDING:
        was, now = old["counts"][source], new["counts"][source]
        lines.append(f"{source}: {was['alerts']} alerts, {was['ids']} ids -> {now['alerts']} alerts, {now['ids']} ids")
        before, after = findings(source, old[source]), findings(source, new[source])
        for key in sorted(before.keys() | after.keys()):
            name = " ".join(key)
            if key not in before:
                lines.append(f"+ {name}: {after[key]}")
            elif key not in after:
                lines.append(f"- {name}: {before[key]}")
            elif before[key] != after[key]:
                lines.append(f"~ {name}: {before[key]} -> {after[key]}")
    return lines


def read(path: pathlib.Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8-sig"))  # -sig: PowerShell may write a byte-order mark


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Writes the dependency alert baseline from a local snapshot.")
    parser.add_argument("snapshot", type=pathlib.Path)
    parser.add_argument("baseline", type=pathlib.Path)
    parser.add_argument("--compare", type=pathlib.Path, help="an older baseline; may be the file being replaced")
    args = parser.parse_args(argv)
    try:
        new = build(read(args.snapshot))
        report = compare(read(args.compare), new) if args.compare else []  # before the write below replaces it
    except (ValueError, KeyError, TypeError) as e:
        print(f"no baseline written: {type(e).__name__}: {e}", file=sys.stderr)
        return 1
    args.baseline.write_text(render(new), encoding="utf-8", newline="\n")
    print("\n".join([*report, f"wrote {args.baseline}"]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
