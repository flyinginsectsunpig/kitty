"""POST /wrapped: the words for a group's Kitty Wrapped (phase 6c). The facts come from the ledger, read as the caller;
the model writes from the group's part only. Answers are kept 24 hours by a hash of those facts, so everyone in the
group sees the same words and reopening costs nothing. When the model is down, over its limit or unusable, Kitty's own
lines are used: Wrapped never fails because of the model. Logs never carry facts or lines."""

import hashlib
import json
import logging
import time
import uuid
from collections import OrderedDict
from collections.abc import Callable
from datetime import date

import httpx
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ValidationError

from kitty_ai.ask.agent import ChatModel
from kitty_ai.auth import TokenVerifier, Unauthorized
from kitty_ai.ledger import LedgerReader, NotFound
from kitty_ai.limits import RateLimiter
from kitty_ai.receipts.extract import ModelUnavailable, RateLimited, UnusableOutput
from kitty_ai.settings import Settings
from kitty_ai.telemetry import model_call
from kitty_ai.wrapped.lines import Words, builtin
from kitty_ai.wrapped.writer import group_facts, write

log = logging.getLogger(__name__)

CALLS_PER_HOUR = 20
CACHE_SECONDS = 24 * 3600
CACHE_SIZE = 500


class WrappedBody(BaseModel):
    groupId: str
    from_: str | None = None
    to: str | None = None

    model_config = {"populate_by_name": True}


def _error(status: int, code: str) -> JSONResponse:
    return JSONResponse({"code": code}, status_code=status)


def cache_key(facts: dict) -> str:
    return hashlib.sha256(json.dumps(group_facts(facts), sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def _body(raw: dict) -> WrappedBody | None:
    try:
        body = WrappedBody.model_validate({**raw, "from_": raw.get("from")})
        for d in (body.from_, body.to):
            if d is not None:
                date.fromisoformat(d)
    except (ValidationError, ValueError, TypeError):
        return None
    try:
        uuid.UUID(body.groupId)  # it goes into the ledger's path: an id and nothing else
    except (ValueError, TypeError, AttributeError):
        return None
    return body


def make_wrapped_router(
    settings: Settings,
    verifier: TokenVerifier,
    chat: ChatModel,
    http_client: httpx.Client,
    now: Callable[[], float] = time.monotonic,
) -> APIRouter:
    router = APIRouter()
    limit = RateLimiter(CALLS_PER_HOUR, 3600)
    cache: OrderedDict[str, tuple[float, Words, str]] = OrderedDict()

    def respond(words: Words, source: str) -> JSONResponse:
        return JSONResponse({"title": words.title, "lines": words.lines, "source": source})

    @router.post("/wrapped")
    def wrapped(raw: dict, request: Request) -> JSONResponse:
        started = time.monotonic()
        header = request.headers.get("authorization", "")
        try:
            if not header.lower().startswith("bearer "):
                raise Unauthorized("no bearer token")
            caller = verifier.verify(header[7:].strip())
        except Unauthorized:
            return _error(401, "unauthorized")
        body = _body(raw)
        if body is None:
            return _error(400, "validation_failed")

        try:
            facts = LedgerReader(settings.ledger_url, caller.token, http_client).wrapped(
                body.groupId, body.from_, body.to
            )
        except NotFound:
            return _error(404, "not_found")
        except httpx.HTTPError:
            return _error(503, "ai_unavailable")  # the ledger couldn't be reached

        if facts.get("empty"):
            return respond(builtin(facts), "built-in")

        key = cache_key(facts)
        hit = cache.get(key)
        if hit and hit[0] > now():
            cache.move_to_end(key)
            log.info("wrapped: source=%s cache=hit sub=%s", hit[2], caller.sub)
            return respond(hit[1], hit[2])

        if not limit.allow(caller.sub):
            log.info("wrapped: source=built-in reason=limit sub=%s", caller.sub)
            return respond(builtin(facts), "built-in")  # not cached: the model may write it later
        try:
            with model_call("wrapped"):
                words, source = write(chat, facts), "ai"
        except (ModelUnavailable, RateLimited, UnusableOutput) as e:
            log.warning("wrapped: model gave nothing usable: %s", type(e).__name__)
            return respond(builtin(facts), "built-in")

        cache[key] = (now() + CACHE_SECONDS, words, source)
        cache.move_to_end(key)
        while len(cache) > CACHE_SIZE:
            cache.popitem(last=False)
        log.info("wrapped: source=%s cache=miss sub=%s ms=%d", source, caller.sub, (time.monotonic() - started) * 1000)
        return respond(words, source)

    return router
