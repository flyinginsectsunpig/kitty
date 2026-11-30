"""Kitty's own Wrapped lines, for when the model isn't there or isn't trusted. The wording matches the apps' copy in
@kitty/core (packages/core/src/wrapped.ts); contracts/fixtures/wrapped-lines.json keeps the two in step. The viewer's
own line ("you") is only ever written by the apps."""

from dataclasses import dataclass, field

MOMENTS = ("total", "bigOne", "banker", "where", "busiest")
_MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")


@dataclass(frozen=True)
class Words:
    title: str
    lines: dict[str, str] = field(default_factory=dict)


def format_day(iso: str) -> str:
    """'2026-11-30' -> '30 Nov 2026'."""
    y, m, d = (int(part) for part in iso.split("-"))
    return f"{d} {_MONTHS[m - 1]} {y}"


def builtin(facts: dict) -> Words:
    g = facts["group"]
    lines: dict[str, str] = {}
    if g["count"] > 0:
        noun = "expense" if g["count"] == 1 else "expenses"
        lines["total"] = f"{g['count']} {noun}, {g['total']['text']} in all."
        if g["memberCount"] > 1 and g.get("perPerson"):
            lines["total"] += f" That's about {g['perPerson']['text']} each."
    if big := g.get("bigOne"):
        lines["bigOne"] = f"The big one: {big['description']}, {big['amount']['text']}, paid by {big['paidBy']}."
    if banker := g.get("banker"):
        lines["banker"] = f"{banker['name']} covered {banker['percent']}% of everything. Legend."
    if top := g.get("topCategory"):
        lines["where"] = f"Most of it went on {top['category']}: {top['total']['text']}."
    if day := g.get("busiestDay"):
        lines["busiest"] = f"{format_day(day['date'])} was the busiest day, with {day['count']} expenses."
    return Words(f"{facts['groupName']} Wrapped", lines)
