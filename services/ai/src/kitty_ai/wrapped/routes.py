"""POST /wrapped: the words for a group's Kitty Wrapped (phase 6c). The facts come from the ledger, read as the caller;
the model writes from the group's part only. Answers are kept 24 hours by a hash of those facts, so everyone in the
group sees the same words and reopening costs nothing. When the model is down, over its limit or unusable, Kitty's own
lines are used: Wrapped never fails because of the model. Logs never carry facts or lines."""

import hashlib
import json
import logging
import threading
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


class WordsCache:
    """Words by facts hash for a while, the oldest dropped past its size. Requests run on threads, so a lock guards it."""

    def __init__(self, size: int, seconds: float, now: Callable[[], float]):
        self._size, self._seconds, self._now = size, seconds, now
        self._items: OrderedDict[str, tuple[float, Words, str]] = OrderedDict()
        self._lock = threading.Lock()

    def get(self, key: str) -> tuple[Words, str] | None:
        with self._lock:
            hit = self._items.get(key)
            if hit is None or hit[0] <= self._now():
                return None
            self._items.move_to_end(key)
            return hit[1], hit[2]

    def put(self, key: str, words: Words, source: str) -> None:
        with self._lock:
            self._items[key] = (self._now() + self._seconds, words, source)
            self._items.move_to_end(key)
            while len(self._items) > self._size:
                self._items.popitem(last=False)

    def __len__(self) -> int:
        with self._lock:
            return len(self._items)


def make_wrapped_router(
    settings: Settings,
    verifier: TokenVerifier,
    chat: ChatModel,
    http_client: httpx.Client,
    now: Callable[[], float] = time.monotonic,
) -> APIRouter:
    router = APIRouter()
    limit = RateLimiter(CALLS_PER_HOUR, 3600)
    cache = WordsCache(CACHE_SIZE, CACHE_SECONDS, now)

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
        except httpx.HTTPStatusError as e:  # the ledger answered and refused: say what it said
            status = e.response.status_code
            if status in (401, 403):
                return _error(401, "unauthorized")
            if status == 400:
                return _error(400, "validation_failed")
            return _error(503, "ai_unavailable")
        except httpx.HTTPError:
            return _error(503, "ai_unavailable")  # the ledger couldn't be reached

        if facts.get("empty"):
            return respond(builtin(facts), "built-in")

        key = cache_key(facts)
        if hit := cache.get(key):
            log.info("wrapped: source=%s cache=hit sub=%s", hit[1], caller.sub)
            return respond(*hit)

        if not limit.allow(caller.sub):
            log.info("wrapped: source=built-in reason=limit sub=%s", caller.sub)
            return respond(builtin(facts), "built-in")  # not cached: the model may write it later
        try:
            with model_call("wrapped"):
                words, used = write(chat, facts)
            source = "ai" if used else "built-in"  # every line the model wrote may have been turned away
        except (ModelUnavailable, RateLimited, UnusableOutput) as e:
            log.warning("wrapped: model gave nothing usable: %s", type(e).__name__)
            return respond(builtin(facts), "built-in")

        cache.put(key, words, source)
        log.info("wrapped: source=%s cache=miss sub=%s ms=%d", source, caller.sub, (time.monotonic() - started) * 1000)
        return respond(words, source)

    return router
