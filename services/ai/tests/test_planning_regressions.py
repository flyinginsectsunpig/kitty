"""Offline regression tests for authorised planning answers and review-only drafts. Synthetic data only."""

from datetime import date
from types import SimpleNamespace

import pytest

from kitty_ai.ledger import NotFound
from kitty_ai.planning import PlanDraft, answer, draft, reopen, rows

TODAY = date(2026, 12, 17)
GROUP = SimpleNamespace(id="group-1", name="Flat", base_currency="ZAR")
MEMBER = SimpleNamespace(id="m1", user_id="user-1")


def item(**changes):
    row = {"id": "item-secret", "kind": "goal", "title": "Holiday", "category": "other", "amountMinor": 50000}
    row |= {"usedMinor": 20000, "remainingMinor": 30000, "dueOn": None, "monthly": False, "estimated": False}
    return row | {"claimedBy": None, "holderId": "holder-secret", "closed": False} | changes


class Reader:
    def __init__(self, items=(), currency="ZAR", members=(MEMBER,)):
        self.items, self.currency, self.members, self.months = list(items), currency, list(members), []

    def planning(self, group_id, month=None):
        assert group_id == GROUP.id
        self.months.append(month)
        activity = [{"note": "private note", "actorId": "holder-secret"}]
        return {"currency": self.currency, "month": month or "2026-12", "items": self.items, "activity": activity}

    def me(self):
        return SimpleNamespace(id="user-1")

    def group(self, group_id):
        return SimpleNamespace(id=group_id, members=self.members)


class Offline(Reader):
    def planning(self, group_id, month=None):
        raise AssertionError("the ledger must not be read")


def test_private_questions_are_refused_without_reading_the_ledger():
    assert "unavailable" in answer(Offline(), GROUP, "Show my salary against our bills", TODAY)


def test_answers_use_only_shared_summary_fields():
    reader = Reader([item()])
    text = answer(reader, GROUP, "How are our goals?", TODAY)
    assert "Holiday" in text
    assert reader.months == ["2026-12"]
    assert not any(secret in text for secret in ("item-secret", "holder-secret", "private note"))


def test_revoked_members_get_no_answer_and_no_plans_are_read():
    reader = Reader([item()], members=[SimpleNamespace(id="m2", user_id="user-2")])
    with pytest.raises(NotFound):
        answer(reader, GROUP, "How are our goals?", TODAY)
    assert reader.months == []


def test_contributions_bind_to_a_collection_pot_too():
    reader = Reader([item(id="pot", kind="collection", title="Braai")])
    plan = draft(reader, GROUP, "Put R200 into the braai pot", TODAY)
    assert (plan.kind, plan.itemId, plan.amountMinor) == ("collection", "pot", 20000)
    card = reopen(reader, GROUP, plan)
    assert card["planning"] is None  # older apps only know bills and goals
    assert (card["plan"]["kind"], card["plan"]["custody"]) == ("pot", "holder")


def test_a_goal_and_collection_sharing_a_title_are_ambiguous():
    reader = Reader([item(), item(id="c", kind="collection")])
    with pytest.raises(ValueError):
        draft(reader, GROUP, "I contributed R500 towards holiday", TODAY)


def test_rows_reject_a_currency_mismatch():
    with pytest.raises(ValueError):
        rows(Reader(currency="USD"), GROUP)


def test_ordinary_expenses_are_not_planning_drafts():
    assert draft(Offline(), GROUP, "Lunch R50", TODAY) is None


def test_ambiguous_goals_are_not_drafted():
    with pytest.raises(ValueError):
        draft(Reader([item(id="a"), item(id="b")]), GROUP, "I contributed R500 towards holiday", TODAY)


def test_goal_drafts_bind_to_the_single_open_goal():
    reader = Reader([item(), item(id="closed", closed=True)])
    plan = draft(reader, GROUP, "I contributed R500 towards our holiday", TODAY)
    assert (plan.kind, plan.itemId, plan.amountMinor) == ("goal", "item-secret", 50000)


def test_non_zar_groups_get_no_draft():
    group = SimpleNamespace(id="group-1", name="Flat", base_currency="USD")
    with pytest.raises(ValueError):
        draft(Offline(), group, "Add bill power R100 due tomorrow", TODAY)


def test_reopen_refuses_a_revoked_member():
    plan = PlanDraft(kind="bill", title="Power", currency="ZAR", amountMinor=100)
    with pytest.raises(NotFound):
        reopen(Reader(members=[SimpleNamespace(id="m2", user_id="user-2")]), GROUP, plan)


def test_reopen_refuses_a_closed_goal():
    plan = PlanDraft(kind="goal", title="Holiday", currency="ZAR", amountMinor=100, itemId="item-secret")
    with pytest.raises(NotFound):
        reopen(Reader([item(closed=True)]), GROUP, plan)


def test_reopen_binds_the_draft_to_the_current_member():
    plan = PlanDraft(kind="bill", title="Power", currency="ZAR", amountMinor=100, dueOn=TODAY)
    card = reopen(Reader(), GROUP, plan)
    assert card["planningMemberId"] == "m1"
    assert card["planning"]["amountMinor"] == 100


def test_drafts_carry_no_document_fields():
    assert not {"document", "attachment", "file", "image"} & set(PlanDraft.model_fields)
