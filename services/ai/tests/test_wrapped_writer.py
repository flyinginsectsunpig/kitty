import json

import pytest

from kitty_ai.ask.agent import ModelTurn
from kitty_ai.receipts.extract import UnusableOutput
from kitty_ai.wrapped.writer import accept, write
from tests.test_wrapped_lines import _fixture

FACTS = _fixture()[0]["facts"]  # Durban trip


class OneTurn:
    def __init__(self, text: str):
        self.text, self.seen = text, []

    def turn(self, system, steps, tools):
        self.seen.append((system, steps, tools))
        return ModelTurn(self.text, [])


def answer(title="The Great Durban Braai Tour", **lines) -> str:
    return json.dumps({"title": title, "lines": lines})


def test_ai_lines_are_used_when_valid():
    words = write(OneTurn(answer(total="Nine expenses and R 4 120,00 later, Durban was conquered.")), FACTS)
    assert words.title == "The Great Durban Braai Tour"
    assert words.lines["total"] == "Nine expenses and R 4 120,00 later, Durban was conquered."


def test_missing_lines_come_from_kitty():
    words = write(OneTurn(answer(total="Durban, done.")), FACTS)
    assert words.lines["bigOne"] == "The big one: Beach house, R 2 400,00, paid by Thandi."


def test_line_with_unknown_number_falls_back():
    words = write(OneTurn(answer(total="R 9 999 well spent.")), FACTS)
    assert words.lines["total"].startswith("9 expenses, R 4 120,00 in all.")


def test_too_long_title_falls_back():
    assert write(OneTurn(answer(title="x" * 61)), FACTS).title == "Durban trip Wrapped"


def test_line_break_falls_back():
    assert (
        write(OneTurn(answer(banker="Thandi\npaid")), FACTS).lines["banker"]
        == "Thandi covered 64% of everything. Legend."
    )


def test_fenced_json_is_read():
    words = write(OneTurn("```json\n" + answer(where="Mostly a beach house.") + "\n```"), FACTS)
    assert words.lines["where"] == "Mostly a beach house."


def test_not_json_is_unusable():
    with pytest.raises(UnusableOutput):
        write(OneTurn("Here's your recap!"), FACTS)


def test_the_model_gets_only_the_group_facts():
    chat = OneTurn(answer())
    write(chat, {**FACTS, "you": {"share": {"currency": "ZAR", "minor": 77777, "text": "R 777,77"}, "count": 3}})
    system, steps, tools = chat.seen[0]
    assert tools is None
    assert "777" not in system + json.dumps([s.text for s in steps])


@pytest.mark.parametrize(
    ("text", "ok"),
    [
        ("Thandi covered 64% of it all.", True),
        ("4 Jul 2026 went wild.", True),
        ("R 1 million on snacks.", True),  # "1" appears in the facts' amounts
        ("R 8 888 on snacks.", False),
        ("", False),
        ("a" * 141, False),
        ("two\nlines", False),
    ],
)
def test_accept(text, ok):
    assert accept(text, FACTS, 140) is ok
