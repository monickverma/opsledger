"""Supervised dual-role Saga Worker for `202 Accepted` async approvals & expired-lease sweeping.

Implements ChatGPT's dual-role worker pattern cleanly for both:
  1. Single-container demo mode: runs as a lightweight supervised background asyncio task
     inside FastAPI's lifespan (zero extra infrastructure required).
  2. Scale-out deployment (SQLite or PostgreSQL): reclaims expired `leased` jobs via
     `lease_expires_at < now`, respects PostgreSQL `SKIP LOCKED`, and avoids FD leaks by
     preferring active cached workspaces (disposing cold swept SQLite engines cleanly).
"""

from __future__ import annotations

import asyncio
import json
import logging
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import or_, select, update

from app.config import format_utc_iso, get_settings, parse_utc_iso
from app.db.models import SagaJob
from app.db.session import (
    dispose_workspace_engine,
    list_cached_workspace_ids,
    workspace_tx,
)
from app.execution.saga import execute_approved_proposal, recover_in_flight_sagas

logger = logging.getLogger("opsledger.worker")


def process_queued_jobs_once(
    workspace_id: str,
    *,
    max_jobs: int = 10,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Claim and execute up to `max_jobs` queued OR expired-lease `saga_jobs` for `workspace_id`."""
    clock = now if now is not None else datetime.now(timezone.utc)
    now_iso = format_utc_iso(clock)
    lease_iso = format_utc_iso(clock + timedelta(seconds=get_settings().IDEMPOTENCY_LEASE_SECONDS))

    claimed: list[dict[str, Any]] = []
    with workspace_tx(workspace_id) as conn:
        stmt = (
            select(SagaJob)
            .where(or_(SagaJob.status == "queued", SagaJob.status == "leased"))
            .order_by(SagaJob.created_at.asc())
            .limit(max_jobs * 2)
        )
        dialect_name = getattr(getattr(conn, "dialect", None), "name", "sqlite")
        if dialect_name != "sqlite":
            stmt = stmt.with_for_update(skip_locked=True)

        rows = conn.execute(stmt).mappings().all()
        for r in rows:
            if len(claimed) >= max_jobs:
                break
            row_status = str(r["status"])
            if row_status == "leased":
                lease_str = r["lease_expires_at"]
                if lease_str and clock <= parse_utc_iso(str(lease_str)):
                    continue  # Active lease owned by another worker; never steal!

            current_fence = int(r["fence_token"] or 0)
            next_fence = current_fence + 1
            upd = conn.execute(
                update(SagaJob)
                .where(
                    SagaJob.job_id == r["job_id"],
                    SagaJob.status == row_status,
                    SagaJob.fence_token == current_fence,
                )
                .values(
                    status="leased",
                    fence_token=next_fence,
                    lease_expires_at=lease_iso,
                    attempts=int(r["attempts"] or 0) + 1,
                    updated_at=now_iso,
                )
            )
            if upd.rowcount == 1:
                claimed.append({**dict(r), "fence_token": next_fence})

    processed: list[dict[str, Any]] = []
    for job in claimed:
        job_id = str(job["job_id"])
        proposal_id = str(job["proposal_id"])
        job_fence = int(job["fence_token"])
        try:
            outcome = execute_approved_proposal(
                workspace_id,
                proposal_id,
                emit_trace=True,
            )
            status_map = {
                "succeeded": "completed",
                "reconciled": "completed",
                "deduplicated": "completed",
                "needs_ops_review": "needs_ops_review",
            }
            final_job_status = status_map.get(str(outcome.get("status")), "failed")
            done_iso = format_utc_iso(datetime.now(timezone.utc))
            with workspace_tx(workspace_id) as conn:
                conn.execute(
                    update(SagaJob)
                    .where(SagaJob.job_id == job_id, SagaJob.fence_token == job_fence)
                    .values(
                        status=final_job_status,
                        result_json=json.dumps(outcome, default=str),
                        lease_expires_at=None,
                        updated_at=done_iso,
                    )
                )
            processed.append({"job_id": job_id, "proposal_id": proposal_id, "status": final_job_status})
        except Exception as exc:
            err_iso = format_utc_iso(datetime.now(timezone.utc))
            with workspace_tx(workspace_id) as conn:
                conn.execute(
                    update(SagaJob)
                    .where(SagaJob.job_id == job_id, SagaJob.fence_token == job_fence)
                    .values(
                        status="failed",
                        last_error=str(exc),
                        lease_expires_at=None,
                        updated_at=err_iso,
                    )
                )
            processed.append({"job_id": job_id, "proposal_id": proposal_id, "status": "failed", "error": str(exc)})

    return {"claimed": len(claimed), "processed": processed}


def sweep_all_workspaces_once(
    *,
    force_recovery: bool = False,
    scan_disk_workspaces: bool = False,
) -> dict[str, int]:
    """Process queued async jobs and sweep expired leases safely across SQLite and PostgreSQL.

    In Postgres mode (`DATABASE_URL` non-SQLite), sweeps `"default"` directly.
    In SQLite mode, sweeps actively cached workspaces by default (preventing FD leaks and
    Windows file-handle locks on idle/ephemeral test DBs); set `scan_disk_workspaces=True`
    on cold startup to also check persisted `ws_*.db` files and dispose idle ones immediately.
    """
    cfg = get_settings()
    if cfg.DATABASE_URL.strip() and not cfg.DATABASE_URL.strip().startswith("sqlite"):
        jr = process_queued_jobs_once("default")
        rr = recover_in_flight_sagas("default", force=force_recovery)
        return {"jobs": int(jr["claimed"]), "recovered": int(rr["recovered"])}

    cached_ids = set(list_cached_workspace_ids())
    target_ids: list[str] = sorted(cached_ids)
    cold_ids: set[str] = set()

    if scan_disk_workspaces and cfg.WORKSPACES_DIR.exists():
        for db_file in sorted(cfg.WORKSPACES_DIR.glob("ws_*.db")):
            ws_id = db_file.stem.removeprefix("ws_")
            if ws_id and ws_id not in cached_ids:
                target_ids.append(ws_id)
                cold_ids.add(ws_id)

    total_jobs = 0
    total_recovered = 0
    for ws_id in target_ids:
        try:
            jr = process_queued_jobs_once(ws_id)
            total_jobs += int(jr["claimed"])
            rr = recover_in_flight_sagas(ws_id, force=force_recovery)
            total_recovered += int(rr["recovered"])
        except Exception as exc:  # pragma: no cover - defensive worker guard
            logger.debug("Worker sweep skipped workspace '%s': %s", ws_id, exc)
        finally:
            if ws_id in cold_ids:
                dispose_workspace_engine(ws_id)

    return {"jobs": total_jobs, "recovered": total_recovered}


async def run_supervised_worker(stop_event: asyncio.Event, *, poll_interval_sec: float = 1.5) -> None:
    """Background asyncio loop that executes queued `202 Accepted` jobs & sweeps expired leases."""
    while not stop_event.is_set():
        try:
            await asyncio.to_thread(
                sweep_all_workspaces_once,
                force_recovery=False,
                scan_disk_workspaces=False,
            )
        except Exception as exc:  # pragma: no cover
            logger.warning("Supervised saga worker cycle error: %s", exc)
        try:
            await asyncio.wait_for(stop_event.wait(), timeout=poll_interval_sec)
        except TimeoutError:
            continue
