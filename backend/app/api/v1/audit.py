"""Audit log API (append-only events: ingest, screening runs, inspector decisions)."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy import or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.core.database import get_async_db
from backend.app.models import AuditEvent

router = APIRouter(prefix="/audit", tags=["Audit"])


class AuditEventItem(BaseModel):
    id: uuid.UUID
    created_at: datetime
    category: str
    actor: str
    action: str
    details: str
    lot_id: Optional[uuid.UUID] = None
    component_id: Optional[uuid.UUID] = None
    payload: Optional[Dict[str, Any]] = None
    seq: int
    hash: str


class AuditVerification(BaseModel):
    """`head_hash` depends on every row before it. A copy kept outside the database (it is printed on the lot report)
    also reveals a log that was rewritten or cut short by someone with full database rights."""
    intact: bool
    events: int
    head_seq: Optional[int] = None
    head_hash: Optional[str] = None
    first_broken_seq: Optional[int] = None


VERIFY_SQL = text("""
    SELECT count(*) AS events, max(seq) AS head_seq, (array_agg(hash ORDER BY seq DESC))[1] AS head_hash,
           min(seq) FILTER (WHERE NOT ok) AS first_broken_seq
    FROM (SELECT seq, hash, hash = audit_event_hash(e) AND prev_hash = lag(hash, 1, repeat('0', 64)) OVER w
                 AND seq = lag(seq, 1, 0::bigint) OVER w + 1 AS ok
          FROM audit_events e WINDOW w AS (ORDER BY seq)) x
""")


@router.get("/verify", response_model=AuditVerification, summary="Recompute the hash chain of the audit log")
async def verify_audit_log(db: AsyncSession = Depends(get_async_db)) -> AuditVerification:
    row = (await db.execute(VERIFY_SQL)).mappings().one()
    return AuditVerification(intact=row["first_broken_seq"] is None, **row)


@router.get("", response_model=List[AuditEventItem], summary="Audit events, newest first")
async def list_audit_events(
    lot_id: Optional[uuid.UUID] = Query(None, description="Only events for this lot (plus global events)"),
    limit: int = Query(200, ge=1, le=2000),
    db: AsyncSession = Depends(get_async_db),
) -> List[AuditEventItem]:
    stmt = select(AuditEvent).order_by(AuditEvent.seq.desc()).limit(limit)
    if lot_id:
        stmt = stmt.where(or_(AuditEvent.lot_id == lot_id, AuditEvent.lot_id.is_(None)))
    rows = (await db.execute(stmt)).scalars().all()
    return [AuditEventItem.model_validate(r, from_attributes=True) for r in rows]
