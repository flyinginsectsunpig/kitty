"""GET and DELETE /drafts/{id}: the apps open an assistant's draft from its link and finish it after Save or Send.
Called with the person's own app token (audience kitty-ai). Only the person the draft was made for can open it."""

import httpx
from fastapi import APIRouter, Request, Response
from fastapi.responses import JSONResponse

from kitty_ai import planning
from kitty_ai.auth import TokenVerifier, Unauthorized
from kitty_ai.entry.drafting import draft_for
from kitty_ai.entry.routes import SOUTH_AFRICA
from kitty_ai.ledger import LedgerReader, NotFound
from kitty_ai.mcp.drafts import DraftStore
from kitty_ai.settings import Settings


def _error(status: int, code: str) -> JSONResponse:
    return JSONResponse({"code": code}, status_code=status)


def make_draft_router(
    settings: Settings,
    verifier: TokenVerifier,
    store: DraftStore,
    http_client: httpx.Client,
) -> APIRouter:
    router = APIRouter()

    def caller_of(request: Request):
        header = request.headers.get("authorization", "")
        if not header.lower().startswith("bearer "):
            raise Unauthorized("no bearer token")
        return verifier.verify(header[7:].strip())

    @router.get("/drafts/{draft_id}")
    def get_draft(draft_id: str, request: Request) -> JSONResponse:
        try:
            caller = caller_of(request)
        except Unauthorized:
            return _error(401, "unauthorized")
        draft = store.get(draft_id, caller.sub)
        if draft is None:
            return _error(404, "not_found")
        reader = LedgerReader(settings.ledger_url, caller.token, http_client)
        try:
            groups = reader.groups()
            # Resolved afresh: balances and open items may have moved since the assistant made it. "Today" is the day it
            # was made, so a draft made late at night and opened the next morning keeps its date.
            made_on = draft.created_at.astimezone(SOUTH_AFRICA).date()
            if isinstance(draft.parsed, planning.DRAFT_TYPES):
                # Membership and the plan it targets are checked again: either may have changed since it was made.
                group = next((g for g in groups if g.id == draft.group_id), None)
                if not group:
                    return _error(404, "not_found")
                card = planning.reopen(reader, group, draft.parsed)
            else:
                card = draft_for(reader, draft.parsed, draft.group_id, made_on)
        except NotFound:
            return _error(404, "not_found")
        except httpx.HTTPError:
            return _error(503, "ai_unavailable")
        card["groups"] = [{"id": g.id, "name": g.name} for g in groups]
        card["parsed"] = draft.parsed.model_dump(mode="json")
        return JSONResponse(card)

    @router.delete("/drafts/{draft_id}")
    def delete_draft(draft_id: str, request: Request) -> Response:
        try:
            caller = caller_of(request)
        except Unauthorized:
            return _error(401, "unauthorized")
        store.delete(draft_id, caller.sub)
        return Response(status_code=204)

    return router
