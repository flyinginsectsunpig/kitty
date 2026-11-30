"""The model writes Wrapped's title and lines from the group's facts. It never sees the viewer's own numbers ("you"),
and a line is kept only if it's short, one line, and every number in it is one the facts already have; anything else
falls back to Kitty's own line."""

import json
import re

from kitty_ai.ask.agent import ChatModel, Message
from kitty_ai.receipts.extract import UnusableOutput
from kitty_ai.wrapped.lines import MOMENTS, Words, builtin, format_day

MAX_TITLE = 60
MAX_LINE = 140
_DIGITS = re.compile(r"\d+")
_FENCE = re.compile(r"^```(?:json)?\s*|\s*```$")

SYSTEM = """You write Kitty Wrapped: a short, fun recap of what a group of friends spent together, in South African
English. You get the facts as JSON. Write a title for the period (at most 60 characters) and one line (at most 140
characters) for each of these moments that has a fact: total, bigOne, banker, where, busiest.

Rules:
- Playful and warm. Never tease or shame anyone about money, debts or being cheap.
- Use only the numbers and amounts in the facts, written exactly as they appear there. Never invent or change one.
- Plain text, one line each, no emoji, no hashtags.

Answer with JSON only: {"title": "...", "lines": {"total": "...", "bigOne": "...", "banker": "...", "where": "...",
"busiest": "..."}}. Leave out a moment whose fact is null."""


def group_facts(facts: dict) -> dict:
    """What the model may see: everything except the viewer's own part."""
    return {k: v for k, v in facts.items() if k != "you"}


def _known_numbers(facts: dict) -> set[str]:
    text = json.dumps(group_facts(facts), ensure_ascii=False)
    days = " ".join(format_day(d) for d in re.findall(r"\d{4}-\d{2}-\d{2}", text))
    return set(_DIGITS.findall(text + " " + days))


def accept(text: object, facts: dict, limit: int) -> bool:
    if not isinstance(text, str):
        return False
    text = text.strip()
    if not text or len(text) > limit or "\n" in text or "\r" in text:
        return False
    return set(_DIGITS.findall(text)) <= _known_numbers(facts)


def write(chat: ChatModel, facts: dict) -> Words:
    """The model's words where they pass, Kitty's own elsewhere. Raises the model's errors, and UnusableOutput when the
    answer isn't the JSON asked for."""
    turn = chat.turn(SYSTEM, [Message("person", json.dumps(group_facts(facts), ensure_ascii=False))], None)
    try:
        answer = json.loads(_FENCE.sub("", (turn.text or "").strip()))
    except json.JSONDecodeError as e:
        raise UnusableOutput("not JSON") from e
    if not isinstance(answer, dict):
        raise UnusableOutput("not an object")

    own = builtin(facts)
    title = answer.get("title")
    lines = answer.get("lines") if isinstance(answer.get("lines"), dict) else {}
    chosen = {}
    for key in MOMENTS:
        if key not in own.lines:
            continue
        line = lines.get(key)
        chosen[key] = line.strip() if accept(line, facts, MAX_LINE) else own.lines[key]
    return Words(title.strip() if accept(title, facts, MAX_TITLE) else own.title, chosen)
