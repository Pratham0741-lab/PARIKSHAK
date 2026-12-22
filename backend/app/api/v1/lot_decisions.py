"""Whole-lot actions: late readings, the accept/hold/reject decision, and deleting a lot uploaded by mistake."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from backend.app.core.auth import require_inspector, require_lead
from backend.app.core.database import SessionLocal
from backend.app.models import Component, InspectorAccount, InspectorReview, Lot, LotDecision, LotOutcome
from backend.app.services import alerts
from backend.app.services.later_readings import ReadingsError, add_later_readings
from backend.app.services.lot_review import CLOSED, latest_decision, lot_state
from backend.app.services.screening_service import audit
from data_engine.tabular import TableError

router = APIRouter(prefix="/lots", tags=["Lots"])


class LotDecisionItem(BaseModel):
    outcome: LotOutcome
    decided_by: str
    verified: bool
    notes: str
    decided_at: datetime


class LotStateResponse(BaseModel):
    """`state` = the counts of services/lot_review.lot_state: what blocks acceptance now, and why."""
    lot_id: uuid.UUID
    lot_number: str
    state: Dict[str, Any]
    decision: Optional[LotDecisionItem] = None
    history: List[LotDecisionItem] = []


class LotDecisionRequest(BaseModel):
    outcome: LotOutcome
    notes: str = Field(..., min_length=5, max_length=2000)
    inspector_id: Optional[str] = Field(None, min_length=2, max_length=64, description=(
        "Badge ID. Needed only while no inspector account exists"))


class ReadingsRequest(BaseModel):
    csv: str = Field(..., min_length=1, description="CSV with the lot's part IDs and 96 h and/or 168 h readings")
    filename: Optional[str] = Field(None, max_length=255)
    units: Optional[Dict[str, str]] = Field(None, description="unit overrides, e.g. {'leakage': 'nA'}")
    actor: str = Field("QA Inspector", max_length=64)


class ReadingsResponse(BaseModel):
    readings: Dict[str, Any]
    lot: LotStateResponse


class DeleteRequest(BaseModel):
    reason: str = Field(..., min_length=5, max_length=500)
    confirm_lot_number: str = Field(..., description="The lot number, typed again")
    inspector_id: Optional[str] = Field(None, min_length=2, max_length=64)


def _locked(session: Session, lot_id: uuid.UUID) -> Lot:
    """The lot, locked until commit, so a decision, a review and a deletion cannot pass each other."""
    lot = session.scalars(select(Lot).where(Lot.id == lot_id).with_for_update()).one_or_none()
    if lot is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Lot {lot_id} not found")
    return lot


def _badge(inspector: Optional[InspectorAccount], typed: Optional[str]) -> str:
    badge = inspector.badge_id if inspector else typed
    if not badge:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="inspector_id is required")
    return badge


def _response(session: Session, lot: Lot) -> LotStateResponse:
    history = [LotDecisionItem.model_validate(d, from_attributes=True) for d in session.scalars(
        select(LotDecision).where(LotDecision.lot_id == lot.id).order_by(LotDecision.decided_at.desc()))]
    return LotStateResponse(lot_id=lot.id, lot_number=lot.lot_number, state=lot_state(session, lot),
                            decision=history[0] if history else None, history=history)


@router.get("/{lot_id}/decision", response_model=LotStateResponse,
            summary="What still blocks accepting the lot, and the recorded decision")
def get_lot_decision(lot_id: uuid.UUID) -> LotStateResponse:
    with SessionLocal() as session:
        lot = session.get(Lot, lot_id)
        if lot is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Lot {lot_id} not found")
        return _response(session, lot)


@router.post("/{lot_id}/decision", response_model=LotStateResponse, status_code=status.HTTP_201_CREATED,
             summary="Accept, hold or reject the whole lot (lead inspector)")
def decide_lot(lot_id: uuid.UUID, req: LotDecisionRequest,
               inspector: Optional[InspectorAccount] = Depends(require_lead)) -> LotStateResponse:
    badge = _badge(inspector, req.inspector_id)
    with SessionLocal() as session:
        lot = _locked(session, lot_id)
        previous = latest_decision(session, lot_id)
        if previous is not None and previous.outcome in CLOSED and req.outcome != LotOutcome.HELD:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=(
                f"the lot is already {previous.outcome.lower()}; put it on hold first to change that"))
        state = lot_state(session, lot)
        if req.outcome == LotOutcome.ACCEPTED and not state["can_accept"]:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=(
                "the lot cannot be accepted yet: " + "; ".join(b["text"] for b in state["blockers"])))
        facts = {k: v for k, v in state.items() if k not in ("final_failures", "can_accept")}
        session.add(LotDecision(lot_id=lot.id, outcome=req.outcome.value, decided_by=badge, verified=inspector is not None,
                                notes=req.notes, facts=facts))
        audit(session, "DECISION", badge, "Lot decision",
              f"{lot.lot_number}: {req.outcome.value.lower()}: {req.notes}", lot_id=lot.id, payload=facts)
        session.commit()
        return _response(session, lot)


@router.post("/{lot_id}/readings", response_model=ReadingsResponse, status_code=status.HTTP_201_CREATED,
             summary="Add the 96 h / 168 h readings of a lot that is already stored")
async def add_readings(lot_id: uuid.UUID, req: ReadingsRequest,
                       inspector: Optional[InspectorAccount] = Depends(require_inspector)) -> ReadingsResponse:
    actor = inspector.badge_id if inspector else req.actor
    return await run_in_threadpool(_add_readings, lot_id, req, actor)


def _add_readings(lot_id: uuid.UUID, req: ReadingsRequest, actor: str) -> ReadingsResponse:
    with SessionLocal() as session:
        lot = _locked(session, lot_id)
        previous = latest_decision(session, lot_id)
        if previous is not None and previous.outcome in CLOSED:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"the lot is already {previous.outcome.lower()}")
        try:
            done = add_later_readings(session, lot, req.csv, req.filename, req.units)
        except (ReadingsError, TableError, ValueError) as exc:
            session.rollback()
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc
        if done["added"]:
            hours = " and ".join(f"{h} h" for h in done["hours"])
            audit(session, "INGEST", actor, "Later readings added",
                  f"{lot.lot_number}: {done['added']} readings at {hours} from {done['file']}", lot_id=lot.id,
                  payload={k: v for k, v in done.items() if k != "issues"})
        session.commit()
        out = _response(session, lot)
    if done["added"] and 168 in done["hours"]:
        alerts.final_check_failed(out.lot_number, out.lot_id, len(out.state["final_failures"]))
    return ReadingsResponse(readings=done, lot=out)


@router.delete("/{lot_id}", status_code=status.HTTP_204_NO_CONTENT, response_model=None,
               summary="Delete a lot uploaded by mistake (lead inspector; only before any decision)")
def delete_lot(lot_id: uuid.UUID, req: DeleteRequest,
               inspector: Optional[InspectorAccount] = Depends(require_lead)) -> None:
    badge = _badge(inspector, req.inspector_id)
    with SessionLocal() as session:
        lot = _locked(session, lot_id)
        if lot.source != "CSV_INGEST":
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="only an uploaded lot can be deleted")
        if req.confirm_lot_number.strip() != lot.lot_number:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                                detail="the typed lot number does not match")
        decided = session.scalar(select(func.count()).select_from(InspectorReview).join(
            Component, Component.id == InspectorReview.component_id).where(Component.lot_id == lot_id))
        if decided or latest_decision(session, lot_id) is not None:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=(
                "decisions were already recorded on this lot, so it stays; reject the lot instead"))
        n = session.scalar(select(func.count()).select_from(Component).where(Component.lot_id == lot_id))
        audit(session, "INGEST", badge, "Lot deleted", f"{lot.lot_number}: {n} parts deleted: {req.reason}", lot_id=lot.id,
              payload={"lot_number": lot.lot_number, "parts": n, "reason": req.reason, "verified": inspector is not None,
                       "source_detail": lot.source_detail})
        session.delete(lot)
        session.commit()
