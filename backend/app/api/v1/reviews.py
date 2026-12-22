"""
Reviews API endpoints: QA human inspector review submission and audit log.
"""

from __future__ import annotations

import uuid
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session, selectinload

from backend.app.core.auth import require_inspector
from backend.app.core.database import get_async_db
from backend.app.models.audit import AuditEvent
from backend.app.models.component import Component
from backend.app.models.inspector import InspectorAccount
from backend.app.models.lot import Lot
from backend.app.models.lot_decision import LotDecision
from backend.app.models.prediction import ScreeningVerdict
from backend.app.models.review import InspectorReview, ReviewDisposition
from backend.app.schemas.review import ReviewActionRequest, ReviewActionResponse
from backend.app.services.lot_review import CLOSED, FAILED, final_check

router = APIRouter(prefix="/reviews", tags=["Reviews"])


def _failed_final_check(session: Session, lot: Lot, component_id: uuid.UUID) -> bool:
    return final_check(session, lot).at[component_id, "status"] == FAILED


@router.post(
    "/{component_id}/action",
    response_model=ReviewActionResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Record QA inspector override or disposition action",
)
async def submit_review_action(
    component_id: uuid.UUID,
    payload: ReviewActionRequest,
    db: AsyncSession = Depends(get_async_db),
    inspector: Optional[InspectorAccount] = Depends(require_inspector),
) -> ReviewActionResponse:
    """
    Submits a human QA inspector review action. Persists an immutable InspectorReview
    audit record associated with the component, capturing badge ID, prior verdict,
    disposition (ACCEPTED, QUARANTINED, RE_TEST), and mandatory engineering notes.
    Releasing a rejected part takes two signed-in inspectors: the first release is stored as PENDING.
    The badge is the signed-in inspector's. Only while no account exists is it the one typed in the request.
    """
    badge = inspector.badge_id if inspector else payload.inspector_id
    if not badge:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="inspector_id is required")

    # Locked: two signatures on one part, or a signature and a lot decision, must not pass each other.
    lot = (await db.execute(select(Lot).join(Component, Component.lot_id == Lot.id).where(Component.id == component_id)
                            .with_for_update(of=Lot))).scalar_one_or_none()
    stmt = (
        select(Component)
        .where(Component.id == component_id)
        .options(selectinload(Component.prediction))
    )
    result = await db.execute(stmt)
    component = result.scalar_one_or_none()

    if not component:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Component with id '{component_id}' not found.",
        )

    # Determine original verdict
    original_verdict = (
        component.prediction.verdict
        if component.prediction
        else ScreeningVerdict.PASS
    )

    closed = (await db.execute(select(LotDecision.outcome).where(LotDecision.lot_id == component.lot_id)
                               .order_by(LotDecision.decided_at.desc()).limit(1))).scalar_one_or_none()
    if closed in CLOSED:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=(
            f"the lot is already {closed.lower()}; a lead has to put it on hold before a part decision can change"))

    # Releasing a part the model rejected, or one that failed its 168 h check, takes two signed-in inspectors.
    state, countersigns = "FINAL", None
    if inspector is not None and payload.disposition == ReviewDisposition.ACCEPTED and (
            original_verdict == ScreeningVerdict.REJECT or await db.run_sync(_failed_final_check, lot, component_id)):
        last = (await db.execute(select(InspectorReview).where(InspectorReview.component_id == component_id)
                                 .order_by(InspectorReview.reviewed_at.desc()).limit(1))).scalar_one_or_none()
        if last is None or last.state != "PENDING":
            state = "PENDING"
        elif last.inspector_id == badge:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=(
                "you signed this release already; a second inspector has to sign it"))
        else:
            countersigns = last.id

    review_record = InspectorReview(
        state=state,
        countersigns=countersigns,
        component_id=component.id,
        inspector_id=badge,
        verified=inspector is not None,
        original_verdict=original_verdict,
        disposition=payload.disposition,
        inspector_notes=payload.inspector_notes,
    )

    db.add(review_record)
    ov = original_verdict.value if hasattr(original_verdict, "value") else str(original_verdict)
    db.add(AuditEvent(
        category="DECISION", actor=badge,
        action="First signature" if state == "PENDING" else "Second signature" if countersigns else "Decision recorded",
        details=f"{component.serial_number}: model verdict {ov} -> {payload.disposition.value}: {payload.inspector_notes}",
        lot_id=component.lot_id, component_id=component.id,
    ))
    await db.commit()
    await db.refresh(review_record)

    return ReviewActionResponse(
        review_id=review_record.id,
        component_id=component.id,
        inspector_id=review_record.inspector_id,
        verified=review_record.verified,
        state=review_record.state,
        original_verdict=original_verdict.value if hasattr(original_verdict, "value") else str(original_verdict),
        disposition=review_record.disposition.value if hasattr(review_record.disposition, "value") else str(review_record.disposition),
        inspector_notes=review_record.inspector_notes,
        reviewed_at=review_record.reviewed_at,
        status="SUCCESS",
    )
