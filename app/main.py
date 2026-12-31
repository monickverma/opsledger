"""OpsLedger FastAPI application entrypoint with startup crash recovery, supervised worker & static SPA serving."""

from __future__ import annotations

import asyncio
import contextlib
import logging
from contextlib import asynccontextmanager
from pathlib import Path
from typing import AsyncIterator

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.api.routes import metrics_router
from app.api.routes import router as api_router
from app.config import PROJECT_ROOT, get_settings
from app.execution.worker import run_supervised_worker, sweep_all_workspaces_once
from app.rag.retriever import get_retriever

logger = logging.getLogger("opsledger")

FRONTEND_DIST_DIR: Path = PROJECT_ROOT / "frontend" / "dist"


def _recover_existing_workspaces() -> None:
    """Scan existing workspaces on startup and safely recover EXPIRED in-flight leases (force=False).

    Respecting active leases prevents a newly booting replica from stealing in-flight sagas
    from healthy sibling pods during rolling deployments.
    """
    try:
        report = sweep_all_workspaces_once(force_recovery=False, scan_disk_workspaces=True)
        if report.get("recovered", 0) > 0 or report.get("jobs", 0) > 0:
            logger.info(
                "Startup sweep processed %s job(s) and recovered %s expired in-flight saga(s)",
                report.get("jobs", 0),
                report.get("recovered", 0),
            )
    except Exception as exc:  # pragma: no cover - defensive startup guard
        logger.warning("Startup workspace sweep warning: %s", exc)


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    """Warm retrieval index, run cold-startup saga recovery, and supervise background async worker."""
    try:
        get_retriever()
    except Exception as exc:  # pragma: no cover - defensive warmup guard
        logger.warning("Retriever warmup warning: %s", exc)
    _recover_existing_workspaces()

    stop_event = asyncio.Event()
    worker_task = asyncio.create_task(run_supervised_worker(stop_event, poll_interval_sec=1.5))
    try:
        yield
    finally:
        stop_event.set()
        worker_task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await worker_task


def create_app() -> FastAPI:
    cfg = get_settings()
    app = FastAPI(
        title="OpsLedger",
        description="Zero-AI-First Deterministic Financial Support & Refund Operations Platform",
        version=cfg.APP_VERSION,
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    app.include_router(api_router)
    app.include_router(metrics_router)

    # Mount built React SPA bundle at `/` when `frontend/dist` is present.
    assets_dir = FRONTEND_DIST_DIR / "assets"
    if assets_dir.is_dir():
        app.mount("/assets", StaticFiles(directory=assets_dir), name="frontend-assets")

    index_html = FRONTEND_DIST_DIR / "index.html"
    if index_html.is_file():
        dist_root = FRONTEND_DIST_DIR.resolve()
        no_cache_headers = {
            "Cache-Control": "no-cache, no-store, must-revalidate",
            "Pragma": "no-cache",
            "Expires": "0",
        }

        @app.get("/", include_in_schema=False)
        def serve_spa_root() -> FileResponse:
            return FileResponse(index_html, headers=no_cache_headers)

        @app.get("/{full_path:path}", include_in_schema=False)
        def serve_spa_fallback(full_path: str) -> FileResponse:
            if full_path.startswith("api/") or full_path == "api":
                raise HTTPException(status_code=404, detail="API endpoint not found.")
            candidate = (dist_root / full_path).resolve()
            try:
                candidate.relative_to(dist_root)
            except ValueError as exc:
                raise HTTPException(status_code=404, detail="Not found.") from exc
            if candidate.is_file():
                return FileResponse(candidate)
            return FileResponse(index_html, headers=no_cache_headers)

    return app


app = create_app()
