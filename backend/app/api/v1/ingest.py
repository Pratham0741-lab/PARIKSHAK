"""
CSV ingest endpoint: validates the readings of one or more new lots, stores them (with imputation flags,
never zero-filled), and screens each lot through Modules A and B with the persisted production model.
A file with several lots is stored as that many lots, all or none (one transaction).
"""

from __future__ import annotations

import uuid
from collections import Counter
from datetime import UTC, datetime
from typing import Any, Dict, List, Optional, Tuple

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import insert, select
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from backend.app.core.auth import require_inspector
from backend.app.core.database import SessionLocal
from backend.app.models import BurnInReading, Component, InspectorAccount, Lot, LotStatus
from backend.app.services import alerts
from backend.app.services.ingest import PARAMETERS, IngestResult, parse_csv
from backend.app.services.screening_service import audit, model_for_parameters, screen_lot
from data_engine.tabular import TO_CANONICAL
from ml_engine.conditions import resolve_conditions
from ml_engine.screening import ScreeningModel
from ml_engine.verdict_engine import ScreeningVerdictEngine

router = APIRouter(prefix="/ingest", tags=["Ingest"])


class IngestRequest(BaseModel):
    csv: str = Field(..., min_length=1, description="CSV text (see backend/app/services/ingest.py for the format)")
    lot_number: Optional[str] = Field(None, max_length=64, description=(
        "Lot number; generated if omitted. For a file with several lots: a prefix for the lot names in the file"))
    wafer_id: Optional[str] = Field(None, max_length=64)
    actor: str = Field("QA Inspector", max_length=64, description="Who performed the ingest (audit log)")
    filename: Optional[str] = Field(None, max_length=255, description="Uploaded file name (provenance)")
    # Burn-in test conditions; these override lot-level CSV columns. Missing values are defaulted
    # (ml_engine/conditions.py) and recorded as assumed.
    temperature_c: Optional[float] = Field(None, ge=-60, le=300)
    test_parameter: Optional[str] = Field(None, description="leakage | iddq | delay")
    unit: Optional[str] = Field(None, max_length=16)
    static_limit: Optional[float] = Field(None, gt=0, description="in the file's unit for the monitored parameter")
    units: Optional[Dict[str, str]] = Field(None, description="unit overrides, e.g. {'leakage': 'nA'}")
    supplier: Optional[str] = Field(None, max_length=128, description="Supplier (optional; else a `supplier` CSV column)")
    units_confirmed: bool = Field(False, description="the user has confirmed the detected units")


class IngestedLot(BaseModel):
    lot_id: uuid.UUID
    lot_number: str
    parts_accepted: int
    screening: Dict[str, Any]


class IngestResponse(BaseModel):
    """`lots` lists every stored lot. `lot_id`/`lot_number` name the first one; `screening` totals all of them."""
    lot_id: Optional[uuid.UUID]
    lot_number: Optional[str]
    validation: Dict[str, Any]
    screening: Optional[Dict[str, Any]] = None
    lots: List[IngestedLot] = []


LOT_NUMBER_MAX = Lot.lot_number.type.length


def _lot_conditions(req: IngestRequest, parsed: IngestResult) -> Tuple[Dict[str, Any], List[str]]:
    """(conditions, names of the assumed ones) of one lot: request values override the file's."""
    supplied = {**parsed.conditions, **{k: getattr(req, k) for k in ("temperature_c", "test_parameter", "unit",
                                                                   "static_limit") if getattr(req, k) is not None}}
    if len(parsed.parameters_used) == 1 and not supplied.get("test_parameter"):
        supplied["test_parameter"] = parsed.parameters_used[0]  # a single-parameter file monitors that parameter
    try:
        conditions, assumed = resolve_conditions({k: v for k, v in supplied.items() if k != "unit"})
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc
    # Readings are stored in canonical units, so the lot's unit is canonical. A static limit given in the
    # file's unit is converted by the same factor as the readings.
    p = conditions["test_parameter"]
    file_units = list(parsed.units.get(p, {}).get("detected", {}))
    if len(file_units) == 1 and supplied.get("static_limit") is not None:
        conditions["static_limit"] = float(supplied["static_limit"]) * TO_CANONICAL[p][file_units[0]]
    if supplied.get("unit") and "unit" in assumed:
        assumed.remove("unit")
    return conditions, assumed


def _lot_numbers(req: IngestRequest, lots: List[IngestResult]) -> List[str]:
    if len(lots) == 1:
        return [req.lot_number or f"INGEST-{datetime.now(UTC):%Y%m%d-%H%M%S}"]
    numbers = [f"{req.lot_number}-{r.lot_name}" if req.lot_number else str(r.lot_name) for r in lots]
    too_long = [n for n in numbers if len(n) > LOT_NUMBER_MAX]
    if too_long:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=(
            f"lot number(s) longer than {LOT_NUMBER_MAX} characters: {', '.join(too_long[:5])}"))
    return numbers


def _total_screening(per_lot: List[Dict[str, Any]], numbers: List[str]) -> Dict[str, Any]:
    if len(per_lot) == 1:
        return per_lot[0]
    verdicts: Counter = Counter()
    for r in per_lot:
        verdicts.update(r["verdicts"])
    by_warning: Dict[str, List[str]] = {}
    for n, r in zip(numbers, per_lot, strict=True):
        if r["warning"]:
            by_warning.setdefault(r["warning"], []).append(n)
    return {"n_screened": sum(r["n_screened"] for r in per_lot),
            "n_insufficient_data": sum(r["n_insufficient_data"] for r in per_lot), "verdicts": dict(verdicts),
            "warning": " ".join(f"{', '.join(ns)}: {w}" for w, ns in by_warning.items()) or None}


def _ingest_sync(req: IngestRequest, parsed=None) -> IngestResponse:
    parsed = parsed or parse_csv(req.csv, req.test_parameter, req.units)
    if not parsed.ok or not parsed.parts:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=parsed.summary())
    if parsed.needs_unit_confirmation and not req.units_confirmed:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail={
            "message": "confirm the detected units (converted or implausible) and resubmit with units_confirmed=true",
            "units": parsed.units})
    lots = parsed.by_lot
    # Everything that can fail is checked for every lot before anything is written.
    conditions = [_lot_conditions(req, r) for r in lots]
    models = [model_for_parameters(r.parameters_used) for r in lots]
    numbers = _lot_numbers(req, lots)
    limits = ScreeningVerdictEngine.datasheet_limits()

    with SessionLocal() as session:
        existing = session.scalars(select(Lot.lot_number).where(Lot.lot_number.in_(numbers))).all()
        if existing:
            verb = "already exists" if len(existing) == 1 else "already exist"
            hint = (" (nothing was stored; enter a lot number to use it as a prefix)" if len(lots) > 1
                    else ". To add its 96 h or 168 h readings, open the lot's report")
            raise HTTPException(status_code=status.HTTP_409_CONFLICT,
                                detail=f"Lot {', '.join(sorted(existing))} {verb}{hint}")
        events: List[Dict[str, Any]] = []
        stored = [_store_lot(session, req, r, n, *c, m, limits, events)
                  for r, n, c, m in zip(lots, numbers, conditions, models, strict=True)]
        # Last, because the audit log lets one writer in at a time: other inspectors wait only for the commit.
        for event in events:
            audit(session, **event)
        session.commit()
    for x in stored:
        alerts.lot_screened(x.lot_number, x.lot_id, x.screening["verdicts"])

    summary = parsed.summary()
    if len(lots) == 1:
        summary["conditions"], summary["conditions_assumed"] = conditions[0]
    for entry, (cond, assumed) in zip(summary["lots"], conditions if parsed.lots else [], strict=True):
        entry["conditions"], entry["conditions_assumed"] = cond, assumed
    return IngestResponse(lot_id=stored[0].lot_id, lot_number=stored[0].lot_number, validation=summary,
                          screening=_total_screening([x.screening for x in stored], numbers), lots=stored)


def _store_lot(session: Session, req: IngestRequest, parsed: IngestResult, lot_number: str,
               conditions: Dict[str, Any], assumed: List[str], model: ScreeningModel,
               limits: Dict[str, float], events: List[Dict[str, Any]]) -> IngestedLot:
    """Adds one lot with its parts and readings to the open transaction, screens it, and appends its audit events."""
    source_units = {q: sorted(u["detected"]) for q, u in parsed.units.items()}
    lot = Lot(lot_number=lot_number, wafer_id=req.wafer_id, status=LotStatus.INGESTED, source="CSV_INGEST",
              **conditions, conditions_assumed=assumed, supplier=req.supplier or parsed.conditions.get("supplier"),
              source_detail={"kind": "UPLOADED", "file": req.filename or "(pasted CSV)", "lot_in_file": parsed.lot_name,
                             "sha256": parsed.sha256, "rows": parsed.rows_total, "layout": parsed.layout,
                             "units_in_file": source_units, "units_confirmed": req.units_confirmed,
                             "parameters_used": parsed.parameters_used})
    session.add(lot)
    session.flush()

    readings, comps = [], []
    for pp in parsed.parts:
        observed_breach = any(
            v is not None and q not in pp.imputed.get(h, []) and v > limits[q]
            for h, vals in pp.values.items() for q, v in vals.items()
        )
        cid = uuid.uuid4()
        comps.append({"id": cid, "lot_id": lot.id, "serial_number": pp.part_id, "ground_truth_label": None,
                      "ground_truth_flag": None, "is_datasheet_breached": observed_breach,
                      "insufficient_data": pp.insufficient_data})
        for h, vals in pp.values.items():
            if all(vals[q] is None for q in PARAMETERS) or any(vals[q] is None for q in parsed.parameters_used):
                continue  # whole optional interval absent
            readings.append({"id": uuid.uuid4(), "component_id": cid, "interval_hours": h,
                             **{q: vals[q] for q in PARAMETERS},
                             "imputed_fields": pp.imputed.get(h) or None})
    for i in range(0, len(comps), 2000):  # bulk insert (10k+ part files)
        session.execute(insert(Component), comps[i: i + 2000])
    for i in range(0, len(readings), 5000):
        session.execute(insert(BurnInReading), readings[i: i + 5000])
    summary = {**parsed.summary(), "conditions": conditions, "conditions_assumed": assumed}
    events.append({"category": "INGEST", "actor": req.actor, "action": "Lot ingested", "details": (
        f"{lot_number}: {summary['parts_accepted']} parts accepted, {summary['rows_rejected']} rows rejected, "
        f"{summary['imputed_cells']} cells imputed, {summary['insufficient_data_parts']} parts with insufficient data"),
        "lot_id": lot.id, "payload": {k: v for k, v in summary.items() if k != "issues"}})

    screening = screen_lot(session, lot.id, model)
    lot.status = LotStatus.SCREENED
    events.append({"category": "MODEL", "actor": "screening-pipeline", "action": "Lot screened", "details": (
        f"{lot_number}: {screening['n_screened']} parts screened with the production model "
        f"(verdicts {screening['verdicts']})"), "lot_id": lot.id, "payload": screening})
    session.flush()
    return IngestedLot(lot_id=lot.id, lot_number=lot_number, parts_accepted=len(parsed.parts), screening=screening)


@router.post("", response_model=IngestResponse, status_code=status.HTTP_201_CREATED,
             summary="Validate, store and screen the lot(s) of a CSV")
async def ingest_csv(req: IngestRequest, inspector: Optional[InspectorAccount] = Depends(require_inspector)) -> IngestResponse:
    if inspector:
        req = req.model_copy(update={"actor": inspector.badge_id})
    try:
        return await run_in_threadpool(_ingest_sync, req)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc


@router.post("/validate", summary="Validate a CSV without storing anything")
async def validate_csv(req: IngestRequest) -> Dict[str, Any]:
    return (await run_in_threadpool(parse_csv, req.csv, req.test_parameter, req.units)).summary()


@router.post("/stream", response_model=IngestResponse, status_code=status.HTTP_201_CREATED,
             summary="Ingest a large CSV sent as the raw request body (text/csv), parsed as a stream")
async def ingest_stream(
    request: Request,
    filename: str = Query("(streamed CSV)", max_length=255),
    lot_number: Optional[str] = Query(None, max_length=64),
    test_parameter: Optional[str] = Query(None),
    units_confirmed: bool = Query(False),
    validate_only: bool = Query(False),
    actor: str = Query("QA Inspector", max_length=64),
    inspector: Optional[InspectorAccount] = Depends(require_inspector),
) -> Any:
    import io
    import tempfile

    spool = tempfile.SpooledTemporaryFile(max_size=8 * 1024 * 1024)  # spills to disk above 8 MB
    async for chunk in request.stream():
        spool.write(chunk)
    spool.seek(0)
    text = io.TextIOWrapper(spool, encoding="utf-8-sig", newline="")
    parsed = await run_in_threadpool(parse_csv, text, test_parameter, None)
    spool.close()
    if validate_only:
        return IngestResponse(lot_id=None, lot_number=None, validation=parsed.summary())
    req = IngestRequest(csv="(streamed)", filename=filename, lot_number=lot_number, test_parameter=test_parameter,
                        units_confirmed=units_confirmed, actor=inspector.badge_id if inspector else actor)
    try:
        return await run_in_threadpool(_ingest_sync, req, parsed)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
