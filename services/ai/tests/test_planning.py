from datetime import date
from time import perf_counter

import httpx
import pytest

from kitty_ai import planning
from kitty_ai.ledger import LedgerReader
from kitty_ai.mcp import tools
from kitty_ai.mcp.drafts import InMemoryDraftStore
from tests.test_ask_routes import FakeChat, G, app_with, ask
from tests.tokens import TestIssuer

TODAY = date(2026, 11, 25)
GOAL = dict(
    id="g",
    kind="goal",
    title="Holiday",
    usedMinor=3200,
    remainingMinor=6800,
    amountMinor=10000,
    closed=False,
    monthly=False,
    estimated=False,
    dueOn=None,
    claimedBy="secret",
)
BILL = GOAL | dict(id="b", title="Rent", kind="bill", dueOn="2026-11-30", estimated=True)
BUDGET = GOAL | dict(id="c", title="Electricity", kind="budget", remainingMinor=-100)
GROUP = {"id": G, "name": "Home", "baseCurrency": "ZAR", "createdAt": "2026-11-01"}


def connection(items, status=200):
    def transport(request):
        assert request.method == "GET"
        assert request.headers["Authorization"].startswith("Bearer ")
        if request.url.path == "/groups":
            return httpx.Response(200, json=[GROUP])
        if request.url.path == "/me":
            return httpx.Response(200, json={"id": "me", "displayName": "Ana"})
        if request.url.path == f"/groups/{G}":
            members = [{"id": "m-ana", "displayName": "Ana", "userId": "me"}]
            return httpx.Response(status, json={"id": G, "name": "Home", "baseCurrency": "ZAR", "members": members})
        if request.url.path == f"/groups/{G}/plans":
            return httpx.Response(status, json={"currency": "ZAR", "month": "2026-11", "plans": [], "missingRates": 0})
        assert request.url.path == f"/groups/{G}/planning"
        return httpx.Response(
            status,
            json={
                "currency": "ZAR",
                "month": "2026-11",
                "items": items,
                "activity": [{"note": "secret"}],
                "missingRates": 1,
            },
        )

    return httpx.Client(transport=httpx.MockTransport(transport))


def test_ask_answers_from_ledger_only():
    chat = FakeChat()
    client = app_with(chat, connection([GOAL, BILL, BUDGET]), TestIssuer())
    result = client.post("/ask", json=ask("What bills are still outstanding?", groupId=G)).json()["answer"]
    assert "68,00 estimated remaining" in result and "due 2026-11-30" in result
    assert "Holiday" not in result and "secret" not in result
    budget = client.post("/ask", json=ask("Show my budget", groupId=G)).json()["answer"]
    assert "1,00 over budget" in budget and "incomplete" in budget
    assert not chat.seen


def test_collection_and_bill_labels():
    items = [GOAL | {"kind": "collection"}, BILL | {"remainingMinor": -100}]
    r = LedgerReader("http://ledger.test", "token", connection(items))
    result = planning.answer(r, r.groups()[0], "What bills and collections are there?", TODAY)
    assert "held" in result and "above estimate" in result


def test_ask_and_mcp_respect_revocation():
    client = app_with(FakeChat(), connection([], 404), TestIssuer())
    assert client.post("/ask", json=ask("List goals", groupId=G)).status_code == 404
    r = LedgerReader("http://ledger.test", "token", connection([], 404))
    assert tools.group_plans(r, G, None) == {"error": "not_found"}


def test_mcp_share_only_summary_and_owner_draft():
    r = LedgerReader("http://ledger.test", "token", connection([GOAL]))
    result = tools.group_plans(r, G, "2026-11")
    assert "secret" not in str(result) and "32,00" in result["items"][0]["used"]
    assert tools.group_plans(r, G, "2026-13")["error"] == "bad_arguments"
    store = InMemoryDraftStore()
    out = tools.draft_plan(r, store, "me", "https://kitty.test", G, "I contributed R 25,50 towards our Holiday", TODAY)
    assert "Holiday" not in out["link"]
    draft_id = out["link"].split("/")[-1]
    assert store.get(draft_id, "another") is None
    assert store.get(draft_id, "me").parsed.amountMinor == 2550


@pytest.mark.parametrize("items", [[], [GOAL, GOAL], [GOAL | {"closed": True}]])
def test_no_match_or_ambiguous_goal(items):
    r = LedgerReader("http://ledger.test", "token", connection(items))
    with pytest.raises(ValueError):
        planning.draft(r, r.groups()[0], "Contribute R25 to Holiday", TODAY)


def test_monthly_bill_answer_excludes_other_periods_and_labels_undated():
    items = [
        BILL,
        BILL | {"id": "later", "title": "Later", "dueOn": "2026-12-01"},
        BILL | {"id": "unknown", "title": "Repairs", "dueOn": None},
    ]
    r = LedgerReader("http://ledger.test", "token", connection(items))
    result = planning.answer(r, r.groups()[0], "What bills are due this month?", TODAY)
    assert "Rent" in result and "Later" not in result and "undated" in result


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("add milk to the list", ("milk", None)),
        ("Please PUT Oat Milk onto Our Weekly Shop LIST", ("Oat Milk", "Weekly Shop")),
        ("add milk on my shopping list please", ("milk", "shopping")),
        ("add milk to the list, please", ("milk", None)),
        # The first "to the" ends the item, and only the last "list" ends the name.
        ("add a card to the teacher to the school list", ("a card", "teacher to the school")),
        ("add milk to the list please list", ("milk", "list please")),
        ("add milk to the list list", ("milk", "list")),
        ("add to the to the list", ("to the", None)),
    ],
)
def test_list_command_reads_the_item_and_the_list(text, expected):
    assert planning._list_command(text) == expected
    assert planning.is_command(text)


@pytest.mark.parametrize(
    "text",
    [
        "",
        "please",
        "add",
        "add list",
        "add to the list",
        "add milk to list",
        "add milk to a list",
        "add milk the list",
        "add milk to the wishlist",
        "add milk to the list,",
        "add milk to the list , please",
        "add milk to the list now",
        "add milk to the please",
        "please please add milk to the list",
        "can you add milk to the list",
        "remove milk from the list",
    ],
)
def test_other_sentences_are_not_list_commands(text):
    assert planning._list_command(text) is None
    assert not planning.is_command(text)


def test_long_near_miss_is_read_in_linear_time():
    """CodeQL py/polynomial-redos: every "to the" used to restart a scan of the rest of the message."""
    r = LedgerReader("http://ledger.test", "token", connection([]))
    text = "add " + "milk to the " * 20_000 + "end"
    started = perf_counter()
    assert not planning.is_command(text)
    assert planning.draft(r, r.groups()[0], text, TODAY) is None
    assert perf_counter() - started < 5
