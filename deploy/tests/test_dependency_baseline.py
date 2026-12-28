"""dependency-baseline.py: a snapshot of GitHub's open alerts becomes a small baseline to review. Offline, made-up alerts."""

import importlib.util
import json

import pytest

from helpers import REPO

spec = importlib.util.spec_from_file_location("dependency_baseline", REPO / "deploy" / "k3s" / "dependency-baseline.py")
baseline = importlib.util.module_from_spec(spec)
spec.loader.exec_module(baseline)

AS_OF = "2026-12-28T09:30:00Z"
SHA, OLDER_SHA = "a" * 40, "b" * 40
GHSA = "GHSA-aaaa-bbbb-cccc"


def trivy(number, cve="CVE-2026-137940", image="ai", package="pillow", installed="13.0.0", severity="MEDIUM", fixed="",
          sha=SHA, **changes):  # fmt: skip
    text = (f"Package: {package}\nInstalled Version: {installed}\nVulnerability {cve}\nSeverity: {severity}\n"
            f"Fixed Version: {fixed}\nLink: [{cve}](https://avd.aquasec.com/nvd/{cve.lower()})")  # fmt: skip
    return {
        "number": number,
        "state": "open",
        "tool": {"name": "Trivy"},
        "rule": {"id": cve, "security_severity_level": "low", "help": "RAW-PAYLOAD"},
        "most_recent_instance": {
            "ref": "refs/heads/main",
            "category": f"trivy-kitty-{image}",
            "commit_sha": sha,
            "message": {"text": text},
            "location": {"path": "usr/lib/kitty-web/METADATA"},
        },
        **changes,
    }


def dependabot(number, manifest="services/ai/uv.lock", patched=None, **changes):
    return {
        "number": number,
        "state": "open",
        "dependency": {"package": {"ecosystem": "pip", "name": "pillow"}, "manifest_path": manifest},
        "security_advisory": {"ghsa_id": GHSA, "cve_id": "CVE-2026-137940", "severity": "medium", "description": "RAW-PAYLOAD"},
        "security_vulnerability": {"first_patched_version": patched and {"identifier": patched}},
        **changes,
    }


def snapshot(cs=(), db=(), as_of=AS_OF):
    return {"asOf": as_of, "cs": list(cs), "db": list(db)}


def saved(path, content):
    path.write_text(json.dumps(content), encoding="utf-8")
    return str(path)


def test_a_trivy_row_comes_from_the_message_the_rule_and_the_category():
    built = baseline.build(snapshot([trivy(7)]))
    assert built["trivy"] == [
        {"alert": 7, "severity": "medium", "id": "CVE-2026-137940", "image": "kitty-ai", "package": "pillow",
         "installed": "13.0.0", "fixed": None}
    ]  # fmt: skip


def test_counts_tell_ids_from_alerts_and_include_unknown_severity_and_fixes():
    built = baseline.build(snapshot([
        trivy(1, "CVE-1", "ai", "libc6", severity="HIGH"),
        trivy(2, "CVE-1", "ledger", "libc6", severity="HIGH"),
        trivy(3, "CVE-1", "ledger", "libc-bin", severity="HIGH"),
        trivy(4, "CVE-2", "ledger", "zlib1g", severity="HIGH", fixed="1.3.2"),
        trivy(5, "CVE-3", "pulse", "stdlib", severity="UNKNOWN", fixed="1.26.9, 1.27.6"),
    ]))  # fmt: skip
    count = built["counts"]["trivy"]
    assert (count["alerts"], count["ids"], count["alertsWithFix"]) == (5, 3, 2)
    assert count["bySeverity"]["high"] == {"alerts": 4, "ids": 2, "alertsWithFix": 1}
    assert count["bySeverity"]["unknown"] == {"alerts": 1, "ids": 1, "alertsWithFix": 1}
    assert count["bySeverity"]["critical"] == {"alerts": 0, "ids": 0, "alertsWithFix": 0}
    assert built["trivy"][-1]["fixed"] == "1.26.9, 1.27.6"


def test_one_advisory_in_two_manifests_is_two_alerts_and_one_id_apart_from_trivy():
    built = baseline.build(snapshot([trivy(1)], [dependabot(1), dependabot(2, "services/ledger/uv.lock", "13.0.1")]))
    assert built["dependabot"] == [
        {"alert": 1, "severity": "medium", "id": GHSA, "cve": "CVE-2026-137940", "package": "pillow",
         "manifest": "services/ai/uv.lock", "fixed": None},
        {"alert": 2, "severity": "medium", "id": GHSA, "cve": "CVE-2026-137940", "package": "pillow",
         "manifest": "services/ledger/uv.lock", "fixed": "13.0.1"},
    ]  # fmt: skip
    count = built["counts"]["dependabot"]
    assert (count["alerts"], count["ids"], count["alertsWithFix"]) == (2, 1, 1)
    assert built["counts"]["trivy"]["alerts"] == 1


def test_provenance_names_the_time_each_images_scanned_commits_and_what_was_left_out():
    codeql = {"number": 9, "state": "open", "tool": {"name": "CodeQL"}}
    built = baseline.build(snapshot([trivy(1), trivy(2, "CVE-2", sha=OLDER_SHA), trivy(3, image="pulse"), codeql]))
    assert built["asOf"] == AS_OF
    assert built["scannedCommits"] == {"kitty-ai": [SHA, OLDER_SHA], "kitty-pulse": [SHA]}
    assert built["codeScanningLeftOut"] == {"CodeQL": 1}
    assert built["counts"]["trivy"]["alerts"] == 3


def test_the_file_is_the_same_whatever_the_alert_order_with_one_line_each_and_no_raw_payload():
    cs = [trivy(1), trivy(2, "CVE-1", severity="HIGH"), trivy(3, "CVE-1", "ledger", severity="HIGH")]
    db = [dependabot(1), dependabot(2, "services/ledger/uv.lock")]
    built = baseline.build(snapshot(cs, db))
    text = baseline.render(built)
    assert text == baseline.render(baseline.build(snapshot(reversed(cs), reversed(db))))
    assert json.loads(text) == built
    assert [r["alert"] for r in built["trivy"]] == [2, 3, 1]  # most severe first
    assert sum('"alert": ' in line for line in text.splitlines()) == 5
    assert "RAW-PAYLOAD" not in text and "avd.aquasec.com" not in text


def test_an_empty_snapshot_is_a_valid_baseline():
    built = baseline.build(snapshot())
    assert json.loads(baseline.render(built)) == built
    assert built["counts"]["trivy"]["alerts"] == built["counts"]["dependabot"]["alerts"] == 0


def on_branch(alert, ref):
    alert["most_recent_instance"]["ref"] = ref
    return alert


def saying(alert, text):
    alert["most_recent_instance"]["message"]["text"] = text
    return alert


@pytest.mark.parametrize("bad, reason", [
    (snapshot(as_of="yesterday"), "yesterday"),
    (snapshot(as_of="2026-12-28T09:30:00"), "time zone"),
    (snapshot([trivy(1), trivy(1)]), "appear twice"),
    (snapshot(db=[dependabot(1), dependabot(1)]), "appear twice"),
    (snapshot([trivy(1, state="fixed")]), "aren't open"),
    (snapshot([on_branch(trivy(1), "refs/pull/5/merge")]), "not main"),
    (snapshot([trivy(1, image="ai/extra")]), "category"),
    (snapshot([trivy(1, severity="SEVERE")]), "severity"),
    (snapshot([saying(trivy(1), "Package: pillow")]), "Installed Version, Severity, Fixed Version"),
])  # fmt: skip
def test_a_snapshot_it_cannot_trust_is_refused(bad, reason):
    with pytest.raises(ValueError, match=reason):
        baseline.build(bad)


def test_compare_reports_new_gone_and_changed_findings_but_not_new_alert_numbers():
    old = baseline.build(snapshot([trivy(1, "CVE-1"), trivy(2, "CVE-2"), trivy(3, "CVE-3")], [dependabot(1)]))
    new = baseline.build(
        snapshot([trivy(11, "CVE-1"), trivy(2, "CVE-2", fixed="13.0.1"), trivy(4, "CVE-4")], [dependabot(1, patched="13.0.1")])
    )
    assert baseline.compare(old, new) == [
        "trivy: 3 alerts, 3 ids -> 3 alerts, 3 ids",
        "~ CVE-2 kitty-ai pillow: medium, 13.0.0, fix none -> medium, 13.0.0, fix 13.0.1",
        "- CVE-3 kitty-ai pillow: medium, 13.0.0, fix none",
        "+ CVE-4 kitty-ai pillow: medium, 13.0.0, fix none",
        "dependabot: 1 alerts, 1 ids -> 1 alerts, 1 ids",
        f"~ {GHSA} pillow services/ai/uv.lock: medium, fix none -> medium, fix 13.0.1",
    ]


def test_the_command_compares_with_the_baseline_it_replaces(tmp_path, capsys):
    out = tmp_path / "baseline.json"
    assert baseline.main([saved(tmp_path / "first.json", snapshot([trivy(1, "CVE-1")])), str(out)]) == 0
    capsys.readouterr()
    second = saved(tmp_path / "second.json", snapshot([trivy(2, "CVE-2")]))
    assert baseline.main([second, str(out), "--compare", str(out)]) == 0
    printed = capsys.readouterr().out
    assert "- CVE-1 " in printed and "+ CVE-2 " in printed
    assert [r["id"] for r in json.loads(out.read_text(encoding="utf-8"))["trivy"]] == ["CVE-2"]
    assert b"\r" not in out.read_bytes()  # the same bytes on Windows


def test_the_command_keeps_the_old_baseline_when_the_snapshot_is_bad(tmp_path, capsys):
    out = tmp_path / "baseline.json"
    out.write_text("old", encoding="utf-8")
    assert baseline.main([saved(tmp_path / "bad.json", {"asOf": AS_OF, "cs": []}), str(out)]) == 1
    assert "no baseline written" in capsys.readouterr().err
    assert out.read_text(encoding="utf-8") == "old"
