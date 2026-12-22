"""
What has to be true before a whole lot can be accepted.

The 24 h screen only decides where to look first: parts that pass it stay in burn-in. Their 168 h readings are then
judged by a fixed rule, not by the model: LFR-1 (evaluation/rules.py) compares each part with its own lot and with the
datasheet limit. A lot can be accepted when
  * every flagged part has a final decision (none open, none waiting for a second signature or a re-test),
  * every part that is not rejected has measured 168 h readings and passed that rule, or an inspector cleared it after
    those readings were known, and
  * no more than LOT_PDA_PERCENT of the parts were rejected.
Holding or rejecting a lot is always possible.
"""

from __future__ import annotations

import uuid
from typing import Any, Dict, List, Optional

import pandas as pd
from sqlalchemy import select
from sqlalchemy.orm import Session

from backend.app.core.config import settings
from backend.app.models import (
    BurnInReading,
    Component,
    InspectorReview,
    Lot,
    LotDecision,
    LotOutcome,
    ModelPrediction,
    ReviewDisposition,
)
from evaluation.rules import RULE_ID, apply_rule
from ml_engine.features import PARAMETERS

FINAL_HOUR = 168
MISSING, OK, FAILED = "MISSING", "OK", "FAILED"
CLOSED = (LotOutcome.ACCEPTED.value, LotOutcome.REJECTED.value)


def monitored_parameters(session: Session, lot_id: uuid.UUID) -> List[str]:
    """Parameters the lot was measured on (an absent parameter is NULL everywhere)."""
    rows = session.execute(
        select(*[getattr(BurnInReading, p) for p in PARAMETERS]).join(Component, Component.id == BurnInReading.component_id)
        .where(Component.lot_id == lot_id, BurnInReading.interval_hours.in_((0, 24)))
    ).all()
    return [p for i, p in enumerate(PARAMETERS) if any(r[i] is not None for r in rows)]


def final_check(session: Session, lot: Lot) -> pd.DataFrame:
    """One row per part: serial_number, status (MISSING | OK | FAILED), reason (LIMIT | DRIFT | LEVEL), parameter, known_since.

    Imputed values are for display only, so a part whose 168 h value was filled in counts as MISSING."""
    params = monitored_parameters(session, lot.id)
    comps = pd.DataFrame(session.execute(select(Component.id, Component.serial_number).where(Component.lot_id == lot.id)
                                         .order_by(Component.serial_number)).all(), columns=["component_id", "serial_number"])
    comps = comps.set_index("component_id")
    comps["status"], comps["reason"], comps["parameter"], comps["known_since"] = MISSING, None, None, None
    rows = session.execute(
        select(BurnInReading.component_id, BurnInReading.interval_hours, BurnInReading.imputed_fields,
               BurnInReading.recorded_at, *[getattr(BurnInReading, p) for p in PARAMETERS])
        .join(Component, Component.id == BurnInReading.component_id)
        .where(Component.lot_id == lot.id, BurnInReading.interval_hours.in_((24, FINAL_HOUR)))
    ).all()
    if not rows or not params:
        return comps
    df = pd.DataFrame([r._asdict() for r in rows])
    for p in params:
        df[p] = df[p].astype(float).mask(df["imputed_fields"].apply(lambda f, p=p: bool(f) and p in f))
    df["lot_id"] = str(lot.id)
    last = df[(df["interval_hours"] == FINAL_HOUR) & df[params].notna().all(axis=1)].set_index("component_id")
    if last.empty:
        return comps
    limits = {lot.test_parameter: lot.static_limit} if lot.static_limit and lot.test_parameter in params else None
    # Only measured parts take part, so their lot statistics come from real 168 h values.
    res = apply_rule(df[df["component_id"].isin(last.index)], params, limits)
    failed = res["ground_truth_flag"].astype(bool)
    comps.loc[res.index, "status"] = failed.map({True: FAILED, False: OK})
    comps.loc[res.index[failed], "reason"] = res.loc[failed, "ground_truth_label"]
    comps.loc[res.index[failed], "parameter"] = res.loc[failed, "rule_detail"].str.split(" on ").str[-1]
    # Seeded lots carry simulated timestamps; their readings were all known when the lot was stored.
    comps.loc[last.index, "known_since"] = last["recorded_at"] if lot.source == "CSV_INGEST" else lot.created_at
    return comps


def latest_reviews(session: Session, lot_id: uuid.UUID) -> Dict[uuid.UUID, InspectorReview]:
    rows = session.scalars(select(InspectorReview).join(Component, Component.id == InspectorReview.component_id)
                           .where(Component.lot_id == lot_id).order_by(InspectorReview.reviewed_at)).all()
    return {r.component_id: r for r in rows}


def latest_decision(session: Session, lot_id: uuid.UUID) -> Optional[LotDecision]:
    return session.scalars(select(LotDecision).where(LotDecision.lot_id == lot_id)
                           .order_by(LotDecision.decided_at.desc()).limit(1)).first()


def _parts(n: int) -> str:
    return "1 part" if n == 1 else f"{n} parts"


def lot_state(session: Session, lot: Lot) -> Dict[str, Any]:
    """Counts, what still blocks acceptance, and the parts that failed the 168 h check without a decision."""
    check = final_check(session, lot)
    reviews = latest_reviews(session, lot.id)
    verdicts = dict(session.execute(select(ModelPrediction.component_id, ModelPrediction.verdict).join(
        Component, Component.id == ModelPrediction.component_id).where(Component.lot_id == lot.id)).all())
    n = {k: 0 for k in ("flagged", "undecided", "second_signature", "retest", "rejected", "pulled_early", "missing",
                        "failed", "failed_after_pass")}
    failures: List[Dict[str, Any]] = []
    for row in check.itertuples():
        v = verdicts.get(row.Index)
        flagged = getattr(v, "value", v) != "PASS"  # a part without a prediction was not screened: treat it as open
        r = reviews.get(row.Index)
        n["flagged"] += flagged
        failed = row.status == FAILED
        n["failed"] += failed
        n["failed_after_pass"] += failed and not flagged
        if r is not None and r.state == "PENDING":
            n["second_signature"] += 1
        elif r is not None and r.disposition == ReviewDisposition.RE_TEST:
            n["retest"] += 1
        elif r is not None and r.disposition == ReviewDisposition.QUARANTINED:
            n["rejected"] += 1
            n["pulled_early"] += row.status == MISSING  # left burn-in before its 168 h reading
            continue
        elif r is None and flagged:
            n["undecided"] += 1
        elif failed and (r is None or r.reviewed_at < row.known_since):
            failures.append({"component_id": str(row.Index), "serial_number": row.serial_number,
                             "reason": row.reason, "parameter": row.parameter,
                             "cleared_before": r is not None})
        n["missing"] += row.status == MISSING

    total = len(check)
    limit = settings.LOT_PDA_PERCENT
    percent = 100.0 * n["rejected"] / total if total else 0.0
    blockers = [{"code": code, "count": count, "text": text} for code, count, text in (
        ("UNDECIDED", n["undecided"], f"{_parts(n['undecided'])} flagged at 24 hours without a decision"),
        ("SECOND_SIGNATURE", n["second_signature"], f"{_parts(n['second_signature'])} waiting for a second signature"),
        ("RETEST", n["retest"], f"{_parts(n['retest'])} waiting for a re-test"),
        ("FINAL_READINGS", n["missing"], f"{_parts(n['missing'])} without measured {FINAL_HOUR}-hour readings"),
        ("FINAL_CHECK", len(failures), f"{_parts(len(failures))} failed the {FINAL_HOUR}-hour check, no decision since"),
        ("PDA", n["rejected"] if percent > limit else 0,
         f"{percent:.1f}% of the lot was rejected; this site allows {limit:g}%"),
    ) if count]
    return {"n_parts": total, **n, "checked": total - int((check["status"] == MISSING).sum()),
            "rejected_percent": round(percent, 2), "limit_percent": limit, "rule": RULE_ID,
            "blockers": blockers, "can_accept": total > 0 and not blockers, "final_failures": failures}
