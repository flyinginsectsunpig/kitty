import json

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from kitty_ai.ask.agent import ModelTurn
from kitty_ai.auth import TokenVerifier
from kitty_ai.receipts.extract import ModelUnavailable
from kitty_ai.settings import Settings
from kitty_ai.wrapped.routes import CALLS_PER_HOUR, cache_key, make_wrapped_router
from tests.test_wrapped_lines import _fixture
from tests.tokens import ISSUER, TestIssuer

G = "11111111-1111-4111-8111-111111111111"
YOU = {"share": {"currency": "ZAR", "minor": 77777, "text": "R 777,77"}, "count": 3}
AI = {"title": "The Great Durban Braai Tour", "lines": {"total": "Durban, done."}}


def facts(case: int = 0) -> dict:
    return {**_fixture()[case]["facts"], "you": YOU}


class FakeChat:
    def __init__(self, text: str = json.dumps(AI), error: Exception | None = None):
        self.text, self.error, self.seen = text, error, []

    def turn(self, system, steps, tools):
        self.seen.append((system, steps, tools))
        if self.error:
            raise self.error
        return ModelTurn(self.text, [])


def ledger(body: dict | None = None, seen: list | None = None) -> httpx.Client:
    def handle(request: httpx.Request) -> httpx.Response:
        if seen is not None:
            seen.append(request)
        if request.url.path == f"/groups/{G}/wrapped" and body is not None:
            return httpx.Response(200, json=body)
        return httpx.Response(404, json={"code": "not_found"})

    return httpx.Client(transport=httpx.MockTransport(handle))


@pytest.fixture
def keys():
    return TestIssuer()


def client_for(chat, http: httpx.Client, keys: TestIssuer, sub: str = "user-1") -> tuple[TestClient, FastAPI]:
    app = FastAPI()
    settings = Settings(ledger_url="http://ledger.test", auth_issuer=ISSUER)
    app.include_router(make_wrapped_router(settings, TokenVerifier(ISSUER, "kitty-ai", keys.jwks), chat, http))
    c = TestClient(app)
    c.headers["Authorization"] = f"Bearer {keys.token(sub=sub)}"
    return c, app


def as_user(app: FastAPI, keys: TestIssuer, sub: str) -> TestClient:
    c = TestClient(app)
    c.headers["Authorization"] = f"Bearer {keys.token(sub=sub)}"
    return c


def test_no_token_is_401(keys):
    c, _ = client_for(FakeChat(), ledger(facts()), keys)
    r = c.post("/wrapped", json={"groupId": G}, headers={"Authorization": ""})
    assert (r.status_code, r.json()) == (401, {"code": "unauthorized"})


def test_bad_body_is_400(keys):
    c, _ = client_for(FakeChat(), ledger(facts()), keys)
    assert c.post("/wrapped", json={"groupId": G, "from": "not a date"}).status_code == 400
    assert c.post("/wrapped", json={}).status_code == 400


def test_ai_words_with_dates_passed_on(keys):
    seen: list[httpx.Request] = []
    c, _ = client_for(FakeChat(), ledger(facts(), seen), keys)
    r = c.post("/wrapped", json={"groupId": G, "from": "2026-07-01", "to": "2026-07-31"})
    assert r.status_code == 200
    body = r.json()
    assert (body["title"], body["lines"]["total"], body["source"]) == (
        "The Great Durban Braai Tour",
        "Durban, done.",
        "ai",
    )
    assert "you" not in body["lines"]
    assert dict(seen[0].url.params) == {"from": "2026-07-01", "to": "2026-07-31"}
    assert seen[0].headers["authorization"].startswith("Bearer ")


def test_model_down_gives_builtin(keys):
    c, _ = client_for(FakeChat(error=ModelUnavailable("down")), ledger(facts()), keys)
    r = c.post("/wrapped", json={"groupId": G})
    assert r.status_code == 200
    assert (r.json()["title"], r.json()["source"]) == ("Durban trip Wrapped", "built-in")


def test_same_facts_share_one_model_call(keys):
    chat = FakeChat()
    first, app = client_for(chat, ledger(facts()), keys, sub="user-1")
    a = first.post("/wrapped", json={"groupId": G}).json()
    b = as_user(app, keys, "user-2").post("/wrapped", json={"groupId": G}).json()
    assert len(chat.seen) == 1
    assert a == b


def test_cache_key_ignores_who_is_asking():
    other_you = {**facts(), "you": {"share": {"currency": "ZAR", "minor": 1, "text": "R 0,01"}, "count": 1}}
    assert cache_key(facts()) == cache_key(other_you)
    assert cache_key(facts()) != cache_key(facts(1))


def per_range_ledger() -> httpx.Client:
    """A different story for every range, so each request needs its own words."""

    def handle(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={**facts(), "groupName": f"Trip {request.url.params.get('from')}"})

    return httpx.Client(transport=httpx.MockTransport(handle))


def test_limit_reached_gives_builtin(keys):
    chat = FakeChat()
    c, _ = client_for(chat, per_range_ledger(), keys)
    for i in range(CALLS_PER_HOUR):
        c.post("/wrapped", json={"groupId": G, "from": f"2026-01-{i + 1:02d}"})
    r = c.post("/wrapped", json={"groupId": G, "from": "2026-02-01"})
    assert r.json()["source"] == "built-in"
    assert len(chat.seen) == CALLS_PER_HOUR


def test_cache_hit_does_not_spend_limit(keys):
    chat = FakeChat()
    c, _ = client_for(chat, ledger(facts()), keys)
    for _ in range(CALLS_PER_HOUR + 5):
        assert c.post("/wrapped", json={"groupId": G}).json()["source"] == "ai"
    assert len(chat.seen) == 1


def test_you_is_never_sent_to_the_model(keys):
    chat = FakeChat()
    c, _ = client_for(chat, ledger(facts()), keys)
    c.post("/wrapped", json={"groupId": G})
    system, steps, _ = chat.seen[0]
    assert "777" not in system + json.dumps([s.text for s in steps])


def test_empty_range_skips_the_model(keys):
    empty = {**facts(), "empty": True}
    empty["group"] = {
        **empty["group"],
        "count": 0,
        "bigOne": None,
        "banker": None,
        "topCategory": None,
        "busiestDay": None,
    }
    chat = FakeChat()
    c, _ = client_for(chat, ledger(empty), keys)
    r = c.post("/wrapped", json={"groupId": G})
    assert (r.status_code, r.json()["source"]) == (200, "built-in")
    assert chat.seen == []


@pytest.mark.parametrize("group_id", ["x/../../me", "not-a-uuid", ""])
def test_group_id_must_be_a_uuid(keys, group_id):
    seen: list[httpx.Request] = []
    c, _ = client_for(FakeChat(), ledger(facts(), seen), keys)
    r = c.post("/wrapped", json={"groupId": group_id})
    assert (r.status_code, r.json()) == (400, {"code": "validation_failed"})
    assert seen == []


def test_ledger_404_is_404(keys):
    c, _ = client_for(FakeChat(), ledger(None), keys)
    r = c.post("/wrapped", json={"groupId": G})
    assert (r.status_code, r.json()) == (404, {"code": "not_found"})


def test_all_lines_rejected_is_built_in(keys):
    made_up = json.dumps({"title": "x" * 99, "lines": {"total": "R 9 999 999 spent!"}})
    c, _ = client_for(FakeChat(made_up), ledger(facts()), keys)
    assert c.post("/wrapped", json={"groupId": G}).json()["source"] == "built-in"


@pytest.mark.parametrize(("status", "code"), [(400, "validation_failed"), (401, "unauthorized"), (403, "unauthorized")])
def test_ledger_refusals_are_passed_on(keys, status, code):
    def handle(request: httpx.Request) -> httpx.Response:
        return httpx.Response(status, json={"code": "whatever"})

    c, _ = client_for(FakeChat(), httpx.Client(transport=httpx.MockTransport(handle)), keys)
    r = c.post("/wrapped", json={"groupId": G})
    assert (r.status_code, r.json()) == (status if status != 403 else 401, {"code": code})


def test_ledger_down_is_ai_unavailable(keys):
    def handle(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("down")

    c, _ = client_for(FakeChat(), httpx.Client(transport=httpx.MockTransport(handle)), keys)
    r = c.post("/wrapped", json={"groupId": G})
    assert (r.status_code, r.json()) == (503, {"code": "ai_unavailable"})
