"""Grounded planning answers and review-only drafts. No private records or evidence enter model prompts: answers are
built here from the ledger's shared summaries, never by the model, and list item text only goes back to the member who
asked. Every answer, draft and reopened draft first checks the person is still a member of the group."""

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
    "goal": r"\b(?:goals?|savings?|saved|school trip|holiday fund|pots?)\b",
    "collection": r"\b(?:collections?|rent advances?|pots?)\b",
    "bill": r"\b(?:bills?|instalments?|installments?|upcoming|outstanding bills)\b",
    "list": r"\b(?:shopping|grocery)\s+lists?\b|\blists\b|\b(?:the|our|my)\s+(?:[\w'-]+\s+)?list\b(?!\s+of\b)",
}
# The kinds /planning has. Lists hold no money and only the typed /plans routes show them.
MONEY_KINDS = ("budget", "goal", "collection", "bill")
SHAPES = ("bill", "budget", "pot", "list")
MONEY_FIELDS = ("targetMinor", "usedMinor", "remainingMinor", "dueOn", "monthly", "estimated")
PRIVATE = re.compile(r"\b(?:salary|payday|bank|proof|attachments?|personal|documents?|invoices?|files?)\b", re.I)
DAYS = "monday tuesday wednesday thursday friday saturday sunday".split()
VALUE = r"(?:R|ZAR)\s*([0-9]+(?:[ ,][0-9]{3})*(?:[.,][0-9]{1,2})?)"
BILL = re.compile(
    r"(?:add|plan|create)\s+(?:a\s+)?(?:bill\s+(?:for\s+)?)?(.+?)\s+" + VALUE + r"(?:\s+due\s+(.+))?", re.I
)
GOAL = re.compile(
    r"(?:i\s+)?(?:contribute[d]?|put|add|saved)\s+"
    + VALUE
    + r"\s+(?:(?:towards?|to|for)\s+(.+)|in(?:to)?\s+(.+\bpot))",
    re.I,
)
# "Add milk to the shopping list" names no list of that title in most groups: with one open list, it's that one.
GENERIC_LISTS = {"shopping", "grocery", "groceries"}
PLAN_ID = re.compile(r"[A-Za-z0-9-]{1,64}")
MAX_ITEM, MAX_LIST_LINES = 120, 25


class PlanDraft(BaseModel):
    intent: Literal["planning"] = "planning"
    kind: Literal["bill", "goal", "collection"]
    title: str = Field(min_length=1, max_length=120)
    currency: str
    amountMinor: int = Field(gt=0, le=10_000_000_000)
    dueOn: date | None = None
    itemId: str | None = None

    def card(self, group_id: str) -> dict:
        # Older apps know only bills and goals and show anything else as a bill, so a collection has no legacy card.
        legacy = self.model_dump(mode="json", exclude={"intent"}) if self.kind in ("bill", "goal") else None
        plan = {
            "kind": "bill" if self.kind == "bill" else "pot",
            "action": "create" if self.kind == "bill" else "contribute",
            "planId": self.itemId,
            "title": self.title,
            "currency": self.currency,
            "amountMinor": self.amountMinor,
            "dueOn": self.dueOn.isoformat() if self.dueOn else None,
            "custody": {"goal": "members", "collection": "holder"}.get(self.kind),
            "item": None,
        }
        return _card(group_id, legacy, plan)


class ListItemDraft(BaseModel):
    """One item to add to an open list. A list holds no money, so there is no amount or currency."""

    intent: Literal["planning"] = "planning"
    kind: Literal["list_item"]
    planId: str = Field(pattern=PLAN_ID.pattern)
    title: str = Field(min_length=1, max_length=120)
    text: str = Field(min_length=1, max_length=MAX_ITEM)
    quantity: int | None = Field(default=None, ge=1, le=9999)

    def card(self, group_id: str) -> dict:
        plan = {
            "kind": "list",
            "action": "add_item",
            "planId": self.planId,
            "title": self.title,
            "currency": None,
            "amountMinor": None,
            "dueOn": None,
            "custody": None,
            "item": {"text": self.text, "quantity": self.quantity},
        }
        return _card(group_id, None, plan)


DRAFT_TYPES = (PlanDraft, ListItemDraft)


def _card(group_id: str, legacy: dict | None, plan: dict) -> dict:
    return {"groupId": group_id, "intent": "planning", "issues": [], "members": [], "planning": legacy, "plan": plan}


def member_id(reader: LedgerReader, group: GroupSummary) -> str:
    """The person's member id in the group, read afresh: NotFound once they've left, been removed or never belonged."""
    user_id = reader.me().id
    member = next((m for m in reader.group(group.id).members if m.user_id == user_id), None)
    if member is None:
        raise NotFound(group.id)
    return member.id


def rows(reader: LedgerReader, group: GroupSummary, month: str | None = None) -> dict:
    if month is not None and not MONTH.fullmatch(month):
        raise ValueError("month")
    response = reader.planning(group.id, month)
    if response["currency"] != group.base_currency:
        raise ValueError("currency")
    fields = ("title", "kind", "amountMinor", "usedMinor", "remainingMinor", "dueOn", "monthly", "estimated", "closed")
    periods = ("budgetPeriod", "budgetEndsOn")  # newer ledgers only
    items = [
        {key: row[key] for key in fields} | {key: row.get(key) for key in periods}
        for row in response["items"]
        if row["kind"] in MONEY_KINDS
    ]
    return {
        "currency": group.base_currency,
        "month": response["month"],
        "items": items,
        "missingRates": response.get("missingRates", 0),
    }


def shapes(reader: LedgerReader, group: GroupSummary, month: str | None = None) -> list[dict]:
    """The typed plans as shared summaries: no ids, people, pledgers, activity or list item text."""
    if month is not None and not MONTH.fullmatch(month):
        raise ValueError("month")
    response = reader.plans(group.id, month)
    if response["currency"] != group.base_currency:
        raise ValueError("currency")
    out = []
    for p in response["plans"]:
        if p["kind"] not in SHAPES:
            continue
        row = {"title": p["title"], "kind": p["kind"], "closed": p["closed"]}
        if p["kind"] == "list":
            row |= {"itemCount": p.get("itemCount") or 0, "itemsLeft": p.get("itemsLeft") or 0}
        else:
            row |= {k: p.get(k) for k in MONEY_FIELDS}
        if p["kind"] == "pot":
            row |= {"custody": p.get("custody"), "pledgedMinor": p.get("pledgedMinor") or 0}
        if p["kind"] == "budget":
            row |= {"budgetPeriod": p.get("budgetPeriod"), "budgetEndsOn": p.get("budgetEndsOn")}
        out.append(row)
    return out


def _list_command(text: str) -> tuple[str, str | None] | None:
    """The item and the list's name (None for just "the list") in "[please] add milk to the shopping list[, please]",
    or None for any other sentence. Read word by word: a regex with two free-text gaps is quadratic on long messages."""
    words = text.split()
    said = [word.casefold() for word in words]
    start = 1 if said[:1] == ["please"] else 0
    if said[start : start + 1] not in (["add"], ["put"]):
        return None
    if said[-2:] in (["list", "please"], ["list,", "please"]):
        end = len(said) - 2
    elif said[-1] == "list":
        end = len(said) - 1
    else:
        return None
    # The item is at least one word, and ends at the first "to the".
    for i in range(start + 2, end - 1):
        if said[i] in ("to", "on", "onto") and said[i + 1] in ("the", "our", "my"):
            return " ".join(words[start + 1 : i]), " ".join(words[i + 2 : end]) or None
    return None


def is_command(text: str) -> bool:
    text = " ".join(text.rstrip(".!").split())
    return bool(
        GOAL.fullmatch(text)
        or _list_command(text)
        or BILL.fullmatch(text)
        and re.search(r"\b(?:bill|due)\b", text, re.I)
    )


def is_question(text: str) -> bool:
    return bool(
        not is_command(text)
        and re.search(r"\b(?:what|how|show|which|when|list|any|are|check|is)\b|\?", text, re.I)
        and any(re.search(pattern, text, re.I) for pattern in TOPICS.values())
    )


def _plain(value) -> str:
    """Member-typed text on one line, without control characters, at most MAX_ITEM long."""
    return " ".join("".join(ch for ch in str(value) if ch.isprintable() or ch.isspace()).split())[:MAX_ITEM]


def _money_lines(group: GroupSummary, data: dict, text: str, topics: set[str]) -> list[str]:
    lines = []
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
        if kind == "collection" and item["amountMinor"] == 0:  # a collection without a target has nothing remaining
            lines.append(f"{item['title']} · {used} held · no target")
            continue
        left = item["remainingMinor"]
        label = {"bill": "paid", "goal": "reported saved", "budget": "spent", "collection": "held"}[kind]
        remaining = "over budget" if kind == "budget" and left < 0 else "remaining"
        due = f" · due {item['dueOn']}" if item["dueOn"] else (" · undated" if kind == "bill" else "")
        if kind == "budget" and item.get("budgetPeriod") == "until" and item.get("budgetEndsOn"):
            due = f" · until {item['budgetEndsOn']}"
        estimate = "estimated " if item["estimated"] else ""
        if kind == "bill" and item["estimated"] and left < 0:
            estimate, remaining = "", "above estimate"
        amount = money_text(abs(left), group.base_currency)
        lines.append(f"{item['title']} · {used} {label} · {amount} {estimate}{remaining}{due}")
    return lines


def _list_lines(reader: LedgerReader, group: GroupSummary, text: str) -> list[str]:
    """Each open list's count; the items still to get only for the list named, or the only one."""
    lists = [p for p in reader.plans(group.id)["plans"] if p["kind"] == "list" and not p["closed"]]
    named = [p for p in lists if _plain(p["title"]).casefold() in text.casefold()]
    chosen = named or (lists if len(lists) == 1 else [])
    lines = []
    for p in chosen or lists:
        lines.append(f"{_plain(p['title'])} · {p.get('itemsLeft') or 0} of {p.get('itemCount') or 0} items left")
        if not chosen or not PLAN_ID.fullmatch(str(p["id"])):
            continue
        left = [i for i in reader.plan(group.id, p["id"]).get("items") or [] if not i["ticked"]]
        for i in left[:MAX_LIST_LINES]:
            lines.append(f"- {_plain(i['text'])}" + (f" ×{i['quantity']}" if i.get("quantity") else ""))
        if len(left) > MAX_LIST_LINES:
            lines.append(f"- and {len(left) - MAX_LIST_LINES} more in Plans")
    if lists and not chosen:
        lines.append("Name a list to see its items.")
    return lines


def answer(reader: LedgerReader, group: GroupSummary, text: str, today: date) -> str:
    if PRIVATE.search(text):
        return "I can show shared plans here. Private details and payment evidence are unavailable."
    topics = {k for k, pattern in TOPICS.items() if re.search(pattern, text, re.I)}
    member_id(reader, group)
    month = MONTH.search(text)
    when = today.replace(day=1)
    if "next month" in text.lower():
        when += timedelta(days=32)
    elif "last month" in text.lower():
        when -= timedelta(days=1)
    shown, lines, missing = month[0] if month else when.strftime("%Y-%m"), [], 0
    if topics & set(MONEY_KINDS):
        data = rows(reader, group, shown)
        shown, missing = data["month"], data["missingRates"]
        lines = _money_lines(group, data, text, topics)
    if "list" in topics:
        lines += _list_lines(reader, group, text)
    out = [f"{group.name} · {shown} · Shared plans"]
    for line in lines or ["No matching open plans for this month."]:
        if sum(map(len, out)) + len(line) > 3600:
            out.append("See the full list in Planning.")
            break
        out.append(line)
    if "budget" in topics and missing:
        out.append("Budget figures are incomplete. Some currency conversions are unavailable.")
    return "\n".join(out)


def due_date(value: str, today: date) -> date:
    value = value.casefold().strip()
    if value in DAYS:
        return today + timedelta(days=(DAYS.index(value) - today.weekday()) % 7)
    if value in ("today", "tomorrow"):
        return today + timedelta(days=int(value == "tomorrow"))
    return date.fromisoformat(value)


def _same(title: str, said: str, suffix: str) -> bool:
    """A plan named as said, with or without its kind after it: "holiday pot" is the pot Holiday."""
    return title.casefold().strip().removesuffix(suffix) == said.casefold().strip().removesuffix(suffix)


def _list_item(reader: LedgerReader, group: GroupSummary, said: str, name: str | None) -> ListItemDraft:
    said, quantity = said.strip(" ,"), None
    if (counted := re.fullmatch(r"(\d{1,4})\s*[x×]?\s+(.+)", said)) and int(counted[1]) > 0:
        quantity, said = int(counted[1]), counted[2]
    if not 1 <= len(said) <= MAX_ITEM or re.fullmatch(VALUE, said, re.I):
        raise ValueError("item")
    lists = [p for p in reader.plans(group.id)["plans"] if p["kind"] == "list" and not p["closed"]]
    matches = [p for p in lists if name and _same(p["title"], name, " list")]
    if not matches and (name is None or name.casefold() in GENERIC_LISTS):
        matches = lists if len(lists) == 1 else []
    if len(matches) != 1:
        raise ValueError("list")
    return ListItemDraft(
        kind="list_item", planId=matches[0]["id"], title=matches[0]["title"], text=said, quantity=quantity
    )


def draft(reader: LedgerReader, group: GroupSummary, text: str, today: date) -> PlanDraft | ListItemDraft | None:
    """Conservative grammar so ordinary completed expenses still use the existing parser."""
    text = " ".join(text.rstrip(".!").split())
    goal = GOAL.fullmatch(text)
    listed = None if goal else _list_command(text)
    bill = BILL.fullmatch(text) if not goal and not listed and re.search(r"\b(?:bill|due)\b", text, re.I) else None
    if not goal and not listed and not bill:
        return None
    member_id(reader, group)
    if listed:
        return _list_item(reader, group, *listed)
    if group.base_currency != "ZAR":
        raise ValueError("currency")
    raw = goal[1] if goal else bill[2]
    minor = to_minor(re.sub(r"[ ,](?=\d{3}(?:[ ,.]|$))", "", raw).replace(",", "."), "ZAR")
    if minor is None:
        raise ValueError("amount")
    if goal:
        title = re.sub(r"^(?:our|the|my)\s+", "", goal[2] or goal[3], flags=re.I)
        items = reader.planning(group.id)["items"]
        matches = [
            i
            for i in items
            if i["kind"] in ("goal", "collection") and not i["closed"] and _same(i["title"], title, " pot")
        ]
        if len(matches) != 1:
            raise ValueError("goal")
        pot = matches[0]
        return PlanDraft(kind=pot["kind"], title=pot["title"], currency="ZAR", amountMinor=minor, itemId=pot["id"])
    return PlanDraft(
        kind="bill",
        title=bill[1].removesuffix(" to the household board,").strip(" ,"),
        currency="ZAR",
        amountMinor=minor,
        dueOn=due_date(bill[3], today) if bill[3] else None,
    )


def reopen(reader: LedgerReader, group: GroupSummary, plan: PlanDraft | ListItemDraft) -> dict:
    """The draft's card for the person, only while they're a member and what it targets is still open as drafted."""
    member = member_id(reader, group)
    if isinstance(plan, ListItemDraft):
        if not any(
            p["kind"] == "list" and not p["closed"] and p["id"] == plan.planId and p["title"] == plan.title
            for p in reader.plans(group.id)["plans"]
        ):
            raise NotFound(group.id)
        return plan.card(group.id) | {"planningMemberId": member}
    if plan.currency != group.base_currency:
        raise NotFound(group.id)
    if plan.kind != "bill":
        items = reader.planning(group.id)["items"]
        if not any(
            i["kind"] == plan.kind and not i["closed"] and i["id"] == plan.itemId and i["title"] == plan.title
            for i in items
        ):
            raise NotFound(group.id)
    return plan.card(group.id) | {"planningMemberId": member}
