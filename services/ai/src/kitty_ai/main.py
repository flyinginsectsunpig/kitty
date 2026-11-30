"""The ai service process: a small HTTP app (health; plain-language entry when a Keycloak issuer is configured) that
runs the receipt worker in the background when Kafka is configured.
Run with: uvicorn kitty_ai.main:create_app --factory"""

import logging
from collections.abc import Callable
from contextlib import AbstractAsyncContextManager, AsyncExitStack, asynccontextmanager

import httpx
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from starlette.routing import Route

from kitty_ai.ask.models import chat_from
from kitty_ai.ask.routes import make_ask_router
from kitty_ai.auth import TokenVerifier, jwks_fetcher
from kitty_ai.entry.parse import parser_from
from kitty_ai.entry.routes import make_router, south_african_today
from kitty_ai.ledger import LedgerReader
from kitty_ai.mcp.auth import LedgerTokenExchanger
from kitty_ai.mcp.draft_routes import make_draft_router
from kitty_ai.mcp.drafts import DraftStore, InMemoryDraftStore, PostgresDraftStore
from kitty_ai.mcp.metadata import make_metadata_router
from kitty_ai.mcp.server import MCP_PATH, build_mcp
from kitty_ai.receipts.extract import extractor_from
from kitty_ai.receipts.worker import Worker
from kitty_ai.settings import Settings
from kitty_ai.telemetry import setup_telemetry
from kitty_ai.wrapped.routes import make_wrapped_router


def _real_worker(settings: Settings) -> Worker:
    from kitty_ai.receipts.ocr import RapidOcr  # loads the OCR models

    return Worker(settings, RapidOcr(), extractor_from(settings))


def create_app(settings: Settings | None = None, make_worker: Callable[[Settings], Worker] = _real_worker) -> FastAPI:
    settings = settings or Settings()
    state: dict[str, Worker | None] = {"worker": None}
    # Run for the app's lifetime: the MCP SDK's session manager, when MCP is on.
    background: list[Callable[[], AbstractAsyncContextManager]] = []

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        if settings.kafka_bootstrap:
            worker = make_worker(settings)
            worker.start()
            state["worker"] = worker
        try:
            async with AsyncExitStack() as stack:
                for run in background:
                    await stack.enter_async_context(run())
                yield
        finally:
            if state["worker"]:
                state["worker"].stop()

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    # httpx logs every request URL at INFO (and httpcore at DEBUG); /ask lookups carry the question's search text
    # in the query string, which must never reach the logs.
    for noisy in ("httpx", "httpcore"):
        logging.getLogger(noisy).setLevel(logging.WARNING)
    app = FastAPI(title="Kitty AI", lifespan=lifespan)
    setup_telemetry(app)  # only when OTEL_EXPORTER_OTLP_ENDPOINT is set

    @app.get("/health")
    def health() -> JSONResponse:
        worker = state["worker"]
        if worker is not None and not worker.running:
            return JSONResponse({"status": "degraded", "worker": "stopped"}, status_code=503)
        return JSONResponse({"status": "ok", "worker": "off" if worker is None else "running"})

    if settings.auth_issuer:
        # Plain-language entry (/parse, /resolve) and Ask Kitty (/ask): Caddy serves these under /ai/.
        # Keys are fetched on first use.
        http = httpx.Client(timeout=15)
        verifier = TokenVerifier(settings.auth_issuer, settings.auth_audience, jwks_fetcher(settings.auth_issuer, http))
        app.include_router(make_router(settings, verifier, parser_from(settings), http))
        app.include_router(make_ask_router(settings, verifier, chat_from(settings), http))
        app.include_router(make_wrapped_router(settings, verifier, chat_from(settings), http))
        # Drafts an assistant made through MCP, opened from their link in the apps.
        drafts: DraftStore = (
            PostgresDraftStore(settings.postgres_dsn) if settings.postgres_dsn else InMemoryDraftStore()
        )
        app.include_router(make_draft_router(settings, verifier, drafts, http))

        if settings.mcp_public_url:
            # Fail fast: without these the token exchange fails for everyone, or draft links have no host.
            for value, name in ((settings.mcp_client_secret, "AI_MCP_CLIENT_SECRET"), (settings.web_url, "AI_WEB_URL")):
                if not value:
                    raise ValueError(f"{name} must be set when AI_MCP_PUBLIC_URL is.")
            # Kitty for ChatGPT, Claude and other MCP clients: their tokens are meant for kitty-mcp, and are swapped at
            # Keycloak for a ledger token as the same person. Caddy serves /mcp as /ai/mcp.
            mcp_verifier = TokenVerifier(
                settings.auth_issuer, settings.mcp_audience, jwks_fetcher(settings.auth_issuer, http)
            )
            exchanger = LedgerTokenExchanger(
                f"{settings.auth_issuer.rstrip('/')}/protocol/openid-connect/token",
                settings.mcp_audience,
                settings.mcp_client_secret,
                http,
            )
            mcp_app, sessions = build_mcp(
                settings,
                mcp_verifier,
                exchanger,
                lambda token: LedgerReader(settings.ledger_url, token, http),
                drafts,
                south_african_today,
            )
            app.router.routes.append(Route(MCP_PATH, mcp_app, methods=["GET", "POST", "DELETE"]))
            app.include_router(make_metadata_router(settings))
            background.append(sessions)

    return app
