import json
import pathlib

import pytest

from kitty_ai.wrapped.lines import builtin, format_day


def _fixture() -> list[dict]:
    for parent in pathlib.Path(__file__).resolve().parents:
        path = parent / "contracts" / "fixtures" / "wrapped-lines.json"
        if path.exists():
            return json.loads(path.read_text(encoding="utf-8"))
    raise FileNotFoundError("contracts/fixtures/wrapped-lines.json")


@pytest.mark.parametrize("case", _fixture(), ids=lambda c: c["name"])
def test_builtin_matches_shared_fixture(case):
    words = builtin(case["facts"])
    assert words.title == case["expected"]["title"]
    assert words.lines == case["expected"]["lines"]


def test_format_day():
    assert format_day("2026-11-30") == "30 Nov 2026"
    assert format_day("2026-01-05") == "5 Jan 2026"
