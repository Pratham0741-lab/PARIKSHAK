"""
Is the production model still up to date? Compares the uploaded lots with the labelled lots it was trained on.

Four signs, each only judged when there is enough to judge:
  * readings: a lot's median 0 h level or 24 h growth lies outside the training lots' range, widened by RANGE_MARGIN;
  * flags: the share of flagged parts lies outside the range of the training lots' held-out shares;
  * intervals: too few measured 168 h values fall inside the 90% forecast interval;
  * decisions: inspectors cleared clearly more of the flagged parts than the held-out precision predicts.
The labelled lots are simulated, so for real lots the first sign is expected to show until the model is retrained.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any, Dict, List

import pandas as pd
from sqlalchemy import select
from sqlalchemy.orm import Session

from backend.app.models import BurnInReading, Component, InspectorReview, Lot, ModelPrediction, ScreeningRun
from ml_engine.features import PARAMETERS
from ml_engine.screening import INTERVAL_COVERAGE

RANGE_MARGIN = 0.25
MIN_PARTS = 20            # a smaller lot says little about its medians and shares
MIN_CHECKED = 50          # measured 168 h values needed to judge the intervals
MIN_DECISIONS = 30        # decided flags needed to judge the false-alarm share
COVERAGE_TOLERANCE = 0.05
CLEARED_TOLERANCE = 0.10
UPLOADED = "CSV_INGEST"


def _lot_medians(session: Session) -> pd.DataFrame:
    """Per lot: median 0 h level and median 24 h / 0 h ratio of every parameter, n parts, source."""
    rows = session.execute(
        select(Lot.id.label("lot_id"), Lot.lot_number, Lot.source, Component.id.label("component_id"),
               BurnInReading.interval_hours, *[getattr(BurnInReading, p) for p in PARAMETERS])
        .join(Component, Component.lot_id == Lot.id).join(BurnInReading, BurnInReading.component_id == Component.id)
        .where(BurnInReading.interval_hours.in_((0, 24)), Component.insufficient_data.is_(False))
    ).all()
    df = pd.DataFrame([r._asdict() for r in rows])
    if df.empty:
        return df
    wide = df.pivot_table(index=["lot_id", "component_id"], columns="interval_hours", values=list(PARAMETERS), dropna=False)
    out = df.groupby("lot_id").agg(lot_number=("lot_number", "first"), source=("source", "first"),
                                   n_parts=("component_id", "nunique"))
    for p in PARAMETERS:
        if (p, 0) in wide.columns and (p, 24) in wide.columns:
            out[f"{p}:level"] = wide[(p, 0)].groupby("lot_id").median()
            out[f"{p}:growth"] = (wide[(p, 24)] / wide[(p, 0)]).groupby("lot_id").median()
    return out


def _flag_shares(session: Session) -> pd.Series:
    rows = session.execute(select(Component.lot_id, ModelPrediction.verdict).join(
        ModelPrediction, ModelPrediction.component_id == Component.id).where(Component.insufficient_data.is_(False))).all()
    df = pd.DataFrame([(r[0], getattr(r[1], "value", r[1]) != "PASS") for r in rows], columns=["lot_id", "flag"])
    return df.groupby("lot_id")["flag"].mean()


def _coverage(session: Session) -> Dict[str, int]:
    """Measured 168 h values of the uploaded lots inside their stored forecast interval."""
    rows = session.execute(
        select(ModelPrediction.details["prediction_interval"]["per_parameter"], BurnInReading.imputed_fields,
               *[getattr(BurnInReading, p) for p in PARAMETERS])
        .join(Component, Component.id == ModelPrediction.component_id).join(Lot, Lot.id == Component.lot_id)
        .join(BurnInReading, BurnInReading.component_id == Component.id)
        .where(Lot.source == UPLOADED, BurnInReading.interval_hours == 168)).all()
    n = inside = 0
    for per_parameter, imputed, *values in rows:
        for p, v in zip(PARAMETERS, values, strict=True):
            iv = (per_parameter or {}).get(p)
            if v is None or not iv or p in (imputed or []):
                continue
            n += 1
            inside += iv["lower"] <= v <= iv["upper"]
    return {"n": n, "inside": inside}


def _decisions(session: Session) -> Dict[str, int]:
    """Latest final decisions on parts the model flagged in uploaded lots."""
    rows = session.execute(
        select(InspectorReview.component_id, InspectorReview.disposition, InspectorReview.state, InspectorReview.original_verdict)
        .join(Component, Component.id == InspectorReview.component_id).join(Lot, Lot.id == Component.lot_id)
        .where(Lot.source == UPLOADED).order_by(InspectorReview.reviewed_at)).all()
    latest = {r[0]: r for r in rows}
    kept = [r.disposition.value for r in latest.values()
            if r.state == "FINAL" and r.original_verdict.value != "PASS" and r.disposition.value != "RE_TEST"]
    return {"n": len(kept), "cleared": kept.count("ACCEPTED")}


def model_health(session: Session) -> Dict[str, Any]:
    run = session.scalars(select(ScreeningRun).order_by(ScreeningRun.created_at.desc()).limit(1)).first()
    lots = _lot_medians(session)
    if run is None or lots.empty:
        return {"status": "NO_DATA", "signs": [], "n_uploaded_lots": 0}
    lots["flag_share"] = _flag_shares(session)
    train = lots[lots["source"] != UPLOADED]
    new = lots[(lots["source"] == UPLOADED) & (lots["n_parts"] >= MIN_PARTS)]
    signs: List[Dict[str, Any]] = []

    outside: Dict[str, List[str]] = {}
    for col in [c for c in lots.columns if ":" in c and train[c].notna().any()]:
        lo, hi = train[col].min(), train[col].max()
        pad = RANGE_MARGIN * (hi - lo)
        for name in new.loc[(new[col] < lo - pad) | (new[col] > hi + pad), "lot_number"]:
            outside.setdefault(name, []).append(col)
    if len(new):
        signs.append({"code": "READINGS", "ok": not outside, "n": len(new), "count": len(outside),
                      "lots": [{"lot_number": k, "outside": v} for k, v in list(outside.items())[:20]]})
        lo, hi = float(train["flag_share"].min()), float(train["flag_share"].max())
        odd = new[(new["flag_share"] < lo) | (new["flag_share"] > hi)]
        signs.append({"code": "FLAGS", "ok": odd.empty, "n": len(new), "count": len(odd), "expected": [round(lo, 3), round(hi, 3)],
                      "lots": [{"lot_number": r.lot_number, "share": round(r.flag_share, 3)} for r in odd.head(20).itertuples()]})
    c = _coverage(session)
    if c["n"] >= MIN_CHECKED:
        share = c["inside"] / c["n"]
        signs.append({"code": "INTERVALS", "ok": share >= INTERVAL_COVERAGE - COVERAGE_TOLERANCE, "n": c["n"],
                      "share": round(share, 3), "target": INTERVAL_COVERAGE})
    d = _decisions(session)
    precision = ((run.held_out_metrics or {}).get("detection") or {}).get("precision")
    if d["n"] >= MIN_DECISIONS and precision is not None:
        share = d["cleared"] / d["n"]
        signs.append({"code": "DECISIONS", "ok": share <= 1 - precision + CLEARED_TOLERANCE, "n": d["n"],
                      "share": round(share, 3), "expected": round(1 - precision, 3)})
    return {
        "status": "NO_DATA" if not signs else "OK" if all(s["ok"] for s in signs) else "CHECK",
        "signs": signs, "n_uploaded_lots": int((lots["source"] == UPLOADED).sum()),
        "decided_flags": d["n"], "measured_168h_values": c["n"],
        "trained_at": run.created_at.isoformat(), "age_days": (datetime.now(UTC) - run.created_at).days,
    }
