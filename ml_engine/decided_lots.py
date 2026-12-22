"""
Training data from real lots: uploaded lots whose decision is closed (accepted or rejected) and whose every part is settled.

Labels come from what happened, not from the model: a part is defective if an inspector rejected it, or if it failed the
168 h rule and nobody cleared it afterwards. Everything else in the lot is good. Inspectors looked harder at the parts
the model flagged, so a defect the model and the 168 h rule both missed is learned as good; that bias stays.
"""

from __future__ import annotations

from typing import List, Tuple

import pandas as pd
from sqlalchemy import select
from sqlalchemy.orm import Session

from backend.app.models import BurnInReading, Component, Lot, ReviewDisposition
from backend.app.services.lot_review import (
    CLOSED,
    FAILED,
    MISSING,
    final_check,
    latest_decision,
    latest_reviews,
    lot_state,
    monitored_parameters,
)
from ml_engine.features import PARAMETERS

OPEN_CODES = {"UNDECIDED", "SECOND_SIGNATURE", "RETEST", "FINAL_CHECK"}


def _labels(session: Session, lot: Lot) -> pd.Series:
    """component_id -> label, for the parts with measured 168 h readings."""
    check, reviews = final_check(session, lot), latest_reviews(session, lot.id)
    out = {}
    for row in check[check["status"] != MISSING].itertuples():
        r = reviews.get(row.Index)
        rejected = r is not None and r.disposition == ReviewDisposition.QUARANTINED
        cleared = r is not None and r.disposition == ReviewDisposition.ACCEPTED
        bad = rejected or (row.status == FAILED and not cleared)
        out[row.Index] = "NORMAL" if not bad else "STEEP_DRIFT" if row.reason == "DRIFT" else "LEVEL_OUTLIER"
    return pd.Series(out, dtype=object)


def fetch_decided_lots(session: Session) -> Tuple[pd.DataFrame, List[str], List[str]]:
    """(readings in the format of run_screening.fetch_screening_data, lots used, lots left out with the reason)."""
    frames, used, skipped = [], [], []
    for lot in session.scalars(select(Lot).where(Lot.source == "CSV_INGEST").order_by(Lot.lot_number)):
        d = latest_decision(session, lot.id)
        if d is None or d.outcome not in CLOSED:
            skipped.append(f"{lot.lot_number}: no accept or reject decision")
            continue
        if set(monitored_parameters(session, lot.id)) != set(PARAMETERS):
            skipped.append(f"{lot.lot_number}: not all parameters measured")
            continue
        if OPEN_CODES & {b["code"] for b in lot_state(session, lot)["blockers"]}:
            skipped.append(f"{lot.lot_number}: some parts are not settled")
            continue
        labels = _labels(session, lot)
        rows = session.execute(
            select(Component.id.label("component_id"), Component.lot_id, Component.serial_number, BurnInReading.interval_hours,
                   BurnInReading.imputed_fields, *[getattr(BurnInReading, p) for p in PARAMETERS])
            .join(BurnInReading, BurnInReading.component_id == Component.id)
            .where(Component.id.in_(list(labels.index)), Component.insufficient_data.is_(False))
        ).all() if len(labels) else []
        rows = [r for r in rows if not r.imputed_fields]  # values filled in for display are not measurements
        if not rows:
            skipped.append(f"{lot.lot_number}: no measured 168-hour readings")
            continue
        df = pd.DataFrame([r._asdict() for r in rows]).drop(columns="imputed_fields")
        df["ground_truth_label"] = df["component_id"].map(labels)
        df["ground_truth_flag"] = df["ground_truth_label"] != "NORMAL"
        df["lot_number"], df["temperature_c"] = lot.lot_number, lot.temperature_c
        frames.append(df)
        used.append(lot.lot_number)
    if not frames:
        return pd.DataFrame(), used, skipped
    out = pd.concat(frames, ignore_index=True)
    for c in ("component_id", "lot_id"):
        out[c] = out[c].astype(str)
    return out.sort_values(["component_id", "interval_hours"], ignore_index=True), used, skipped
