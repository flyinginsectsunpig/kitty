from datetime import UTC, datetime, timedelta

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from kitty_ai.auth import TokenVerifier
from kitty_ai.mcp.draft_routes import make_draft_router
from kitty_ai.mcp.drafts import DRAFT_TTL, InMemoryDraftStore
from kitty_ai.settings import Settings
from tests.test_entry_routes import EXPENSE, G, ledger_client
from tests.tokens import ISSUER, TestIssuer

T0 = datetime(2026, 11, 27, 9, 0, tzinfo=UTC)


class Clock:
    def __init__(self):
        self.now = T0

    def __call__(self) -> datetime:
        return self.now


@pytest.fixture
def rig():
    keys, clock = TestIssuer(), Clock()
    store = InMemoryDraftStore(clock)
    settings = Settings(ledger_url="http://ledger.test", auth_issuer=ISSUER)
    app = FastAPI()
    verifier = TokenVerifier(ISSUER, "kitty-ai", keys.jwks)
    app.include_router(make_draft_router(settings, verifier, store, ledger_client()))
    client = TestClient(app)

    def as_(sub: str) -> dict:
        return {"Authorization": f"Bearer {keys.token(sub=sub)}"}

    return client, store, clock, as_


def test_get_returns_the_resolved_card(rig):
    client, store, _, as_ = rig
    draft_id = store.save("user-1", G, EXPENSE)
    r = client.get(f"/drafts/{draft_id}", headers=as_("user-1"))
    assert r.status_code == 200
    body = r.json()
    assert body["intent"] == "expense"
    assert body["groupId"] == G
    assert body["parsed"]["description"] == "Dinner"
    assert body["groups"] == [{"id": G, "name": "Flat 4B"}]


def test_planning_review_link_opens_only_for_owner(rig):
    from kitty_ai.planning import PlanDraft

    client, store, _, as_ = rig
    plan = PlanDraft(kind="bill", title="Rent", amountMinor=400000, currency="ZAR")
    draft_id = store.save("owner", G, plan)
    url = f"/drafts/{draft_id}"
    assert client.get(url, headers=as_("owner")).json()["planning"]["title"] == "Rent"
    assert client.get(url, headers=as_("other")).status_code == 404


def test_stored_drafts_read_back_as_the_kind_saved():
    from kitty_ai.mcp.drafts import STORED
    from kitty_ai.planning import ListItemDraft, PlanDraft

    item = ListItemDraft(kind="list_item", planId="p-shop", title="Shopping", text="milk", quantity=2)
    plan = PlanDraft(kind="collection", title="Braai", amountMinor=20000, currency="ZAR", itemId="p-braai")
    legacy = {"intent": "planning", "kind": "goal", "title": "Holiday", "currency": "ZAR", "amountMinor": 2550,
              "dueOn": None, "itemId": "g"}  # fmt: skip
    for saved in (EXPENSE, item, plan):
        assert STORED.validate_python(saved.model_dump(mode="json")) == saved
    assert isinstance(STORED.validate_python(legacy), PlanDraft)


def test_other_person_gets_404(rig):
    client, store, _, as_ = rig
    draft_id = store.save("user-1", G, EXPENSE)
    assert client.get(f"/drafts/{draft_id}", headers=as_("user-2")).status_code == 404


def test_expired_gets_404(rig):
    client, store, clock, as_ = rig
    draft_id = store.save("user-1", G, EXPENSE)
    clock.now = T0 + DRAFT_TTL + timedelta(seconds=1)
    assert client.get(f"/drafts/{draft_id}", headers=as_("user-1")).status_code == 404


def test_delete_then_get_404(rig):
    client, store, _, as_ = rig
    draft_id = store.save("user-1", G, EXPENSE)
    assert client.delete(f"/drafts/{draft_id}", headers=as_("user-1")).status_code == 204
    assert client.get(f"/drafts/{draft_id}", headers=as_("user-1")).status_code == 404
    assert client.delete(f"/drafts/{draft_id}", headers=as_("user-1")).status_code == 204


def test_someone_else_cannot_delete(rig):
    client, store, _, as_ = rig
    draft_id = store.save("user-1", G, EXPENSE)
    assert client.delete(f"/drafts/{draft_id}", headers=as_("user-2")).status_code == 204
    assert client.get(f"/drafts/{draft_id}", headers=as_("user-1")).status_code == 200


def test_needs_token(rig):
    client, store, _, _ = rig
    draft_id = store.save("user-1", G, EXPENSE)
    assert client.get(f"/drafts/{draft_id}").status_code == 401
    assert client.delete(f"/drafts/{draft_id}").status_code == 401


def test_ids_are_unguessable(rig):
    _, store, _, _ = rig
    a, b = store.save("user-1", G, EXPENSE), store.save("user-1", G, EXPENSE)
    assert a != b
    assert len(a) >= 22


@pytest.mark.slow
def test_postgres_store_round_trip():
    from testcontainers.postgres import PostgresContainer

    from kitty_ai.mcp.drafts import PostgresDraftStore
    from tests.conftest import POSTGRES

    clock = Clock()
    with PostgresContainer(POSTGRES, driver=None) as pg:
        store = PostgresDraftStore(pg.get_connection_url(), clock)
        draft_id = store.save("user-1", G, EXPENSE)
        got = store.get(draft_id, "user-1")
        assert got is not None and got.group_id == G and got.parsed == EXPENSE
        assert store.get(draft_id, "user-2") is None
        clock.now = T0 + DRAFT_TTL + timedelta(seconds=1)
        assert store.get(draft_id, "user-1") is None
        clock.now = T0
        store.delete(draft_id, "user-1")
        assert store.get(draft_id, "user-1") is None


def test_a_draft_keeps_the_day_it_was_made(rig):
    client, store, clock, as_ = rig
    clock.now = datetime(2026, 11, 26, 21, 50, tzinfo=UTC)  # 23:50 on the 26th in South Africa
    draft_id = store.save("user-1", G, EXPENSE)
    # Opened the morning after: the card still says the 26th.
    body = client.get(f"/drafts/{draft_id}", headers=as_("user-1")).json()
    assert body["expense"]["occurredOn"] == "2026-11-26"
