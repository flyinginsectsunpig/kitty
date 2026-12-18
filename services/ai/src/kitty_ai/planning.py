"""Grounded planning answers and review-only drafts. No private records or evidence enter model prompts."""

import re
from datetime import date, timedelta
from typing import Literal

from pydantic import BaseModel, Field

from kitty_ai.entry.money import to_minor
from kitty_ai.ledger import GroupSummary, LedgerReader, NotFound
from kitty_ai.money_text import money_text

MONTH = re.compile(r"\b[0-9]{4}-(?:0[1-9]|1[012])\b")
TOPICS = {
    "budget": r"\bbudgets?\b",
    "goal": r"\b(?:goals?|savings?|saved|school trip|holiday fund)\b",
    "collection": r"\b(?:collections?|rent advances?)\b",
    "bill": r"\b(?:bills?|instalments?|installments?|upcoming|outstanding bills)\b",
}
DAYS = "monday tuesday wednesday thursday friday saturday sunday".split()
VALUE = r"(?:R|ZAR)\s*([0-9]+(?:[ ,][0-9]{3})*(?:[.,][0-9]{1,2})?)"
BILL = re.compile(
    r"(?:add|plan|create)\s+(?:a\s+)?(?:bill\s+(?:for\s+)?)?(.+?)\s+" + VALUE + r"(?:\s+due\s+(.+))?", re.I
)
GOAL = re.compile(r"(?:i\s+)?(?:contribute[d]?|put|add|saved)\s+" + VALUE + r"\s+(?:towards?|to|for)\s+(.+)", re.I)


class PlanDraft(BaseModel):
    intent: Literal["planning"] = "planning"
    kind: Literal["bill", "goal"]
    title: str = Field(min_length=1, max_length=120)
    currency: str
    amountMinor: int = Field(gt=0, le=10_000_000_000)
    dueOn: date | None = None
    itemId: str | None = None

    def card(self, group_id: str) -> dict:
        return {
            "groupId": group_id,
            "intent": "planning",
            "issues": [],
            "members": [],
            "planning": self.model_dump(mode="json", exclude={"intent"}),
        }


def rows(reader: LedgerReader, group: GroupSummary, month: str | None = None) -> dict:
    if month is not None and not MONTH.fullmatch(month):
        raise ValueError("month")
    response = reader.planning(group.id, month)
    if response["currency"] != group.base_currency:
        raise ValueError("currency")
    fields = ("title", "kind", "amountMinor", "usedMinor", "remainingMinor", "dueOn", "monthly", "estimated", "closed")
    items = [{key: row[key] for key in fields} for row in response["items"] if row["kind"] in TOPICS]
    return {
        "currency": group.base_currency,
        "month": response["month"],
        "items": items,
        "missingRates": response.get("missingRates", 0),
    }


def is_command(text: str) -> bool:
    text = " ".join(text.rstrip(".!").split())
    return bool(GOAL.fullmatch(text) or BILL.fullmatch(text) and re.search(r"\b(?:bill|due)\b", text, re.I))


def is_question(text: str) -> bool:
    return bool(
        re.search(r"\b(?:what|how|show|which|when|list|any|are|check|is)\b|\?", text, re.I)
        and any(re.search(pattern, text, re.I) for pattern in TOPICS.values())
    )


def answer(reader: LedgerReader, group: GroupSummary, text: str, today: date) -> str:
    topics = {k for k, pattern in TOPICS.items() if re.search(pattern, text, re.I)}
    if re.search(r"\b(?:salary|payday|bank|proof|attachment|personal)\b", text, re.I):
        return "I can show shared plans here. Private details and payment evidence are unavailable."
    month = MONTH.search(text)
    when = today.replace(day=1)
    if "next month" in text.lower():
        when += timedelta(days=32)
    elif "last month" in text.lower():
        when -= timedelta(days=1)
    data = rows(reader, group, month[0] if month else when.strftime("%Y-%m"))
    lines = [f"{group.name} · {data['month']} · Shared plans"]
    matches = [i for i in data["items"] if i["title"].casefold() in text.casefold() and i["kind"] in topics]
    for item in matches or data["items"]:
        if item["kind"] not in topics or item["closed"]:
            continue
        kind = item["kind"]
        if kind == "bill" and item["remainingMinor"] == 0 and not item["estimated"]:
            continue
        if kind == "bill" and item["dueOn"] and item["dueOn"][:7] != data["month"]:
            continue
        used = money_text(item["usedMinor"], group.base_currency)
        left = item["remainingMinor"]
        label = {"bill": "paid", "goal": "reported saved", "budget": "spent", "collection": "held"}[kind]
        remaining = "over budget" if kind == "budget" and left < 0 else "remaining"
        due = f" · due {item['dueOn']}" if item["dueOn"] else (" · undated" if kind == "bill" else "")
        estimate = "estimated " if item["estimated"] else ""
        if kind == "bill" and item["estimated"] and left < 0:
            estimate, remaining = "", "above estimate"
        amount = money_text(abs(left), group.base_currency)
        line = f"{item['title']} · {used} {label} · {amount} {estimate}{remaining}{due}"
        if sum(map(len, lines)) + len(line) > 3600:
            lines.append("See the full list in Planning.")
            break
        lines.append(line)
    if len(lines) == 1:
        lines.append("No matching open plans for this month.")
    if "budget" in topics and data["missingRates"]:
        lines.append("Budget figures are incomplete. Some currency conversions are unavailable.")
    return "\n".join(lines)


def due_date(value: str, today: date) -> date:
    value = value.casefold().strip()
    if value in DAYS:
        return today + timedelta(days=(DAYS.index(value) - today.weekday()) % 7)
    if value in ("today", "tomorrow"):
        return today + timedelta(days=int(value == "tomorrow"))
    return date.fromisoformat(value)


def draft(reader: LedgerReader, group: GroupSummary, text: str, today: date) -> PlanDraft | None:
    """Conservative grammar so ordinary completed expenses still use the existing parser."""
    text = " ".join(text.rstrip(".!").split())
    goal = GOAL.fullmatch(text)
    bill = BILL.fullmatch(text) if re.search(r"\b(?:bill|due)\b", text, re.I) else None
    if not goal and not bill:
        return None
    if group.base_currency != "ZAR":
        raise ValueError("currency")
    raw = goal[1] if goal else bill[2]
    minor = to_minor(re.sub(r"[ ,](?=\d{3}(?:[ ,.]|$))", "", raw).replace(",", "."), "ZAR")
    if minor is None:
        raise ValueError("amount")
    if goal:
        title = re.sub(r"^(?:our|the|my)\s+", "", goal[2], flags=re.I)
        items = reader.planning(group.id)["items"]
        matches = [
            i for i in items if i["kind"] == "goal" and not i["closed"] and i["title"].casefold() == title.casefold()
        ]
        if len(matches) != 1:
            raise ValueError("goal")
        return PlanDraft(
            kind="goal", title=matches[0]["title"], currency="ZAR", amountMinor=minor, itemId=matches[0]["id"]
        )
    return PlanDraft(
        kind="bill",
        title=bill[1].removesuffix(" to the household board,").strip(" ,"),
        currency="ZAR",
        amountMinor=minor,
        dueOn=due_date(bill[3], today) if bill[3] else None,
    )


def reopen(reader: LedgerReader, group: GroupSummary, plan: PlanDraft) -> dict:
    if plan.currency != group.base_currency:
        raise NotFound(group.id)
    if plan.kind == "goal":
        items = reader.planning(group.id)["items"]
        if not any(
            i["kind"] == "goal" and not i["closed"] and i["id"] == plan.itemId and i["title"] == plan.title
            for i in items
        ):
            raise NotFound(group.id)
    user_id = reader.me().id
    member = next((m for m in reader.group(group.id).members if m.user_id == user_id), None)
    if member is None:
        raise NotFound(group.id)
    return plan.card(group.id) | {"planningMemberId": member.id}
