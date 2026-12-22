"""
What the screen is worth, from the out-of-fold predictions of the labelled lots (evaluation only, simulated data).

  * process: what happens to each part over the whole 168 hours. The 24 h screen flags some; the parts it passes stay
    in burn-in and are judged by the fixed 168 h rule (evaluation/rules.py).
  * budget: how many defects an inspector finds by checking only the worst k parts of each lot.
  * cost_range: the saving against the best trivial policy (flag every part or none) for several prices of a missed
    defect. For each price the thresholds are chosen again on the other folds' parts, never on the scored ones.
    A defect missed at 24 h is not yet an escape: `recall_168h` adds what the 168 h rule catches.
"""

from __future__ import annotations

import threading
from typing import Any, Dict, List

import numpy as np
import pandas as pd
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from backend.app.core.config import settings
from backend.app.models import BurnInReading, Component, ModelPrediction, ScreeningRun
from evaluation.cost import CostConfig
from evaluation.rules import RULE_ID, apply_rule
from evaluation.thresholds import choose_thresholds
from ml_engine.features import PARAMETERS

COST_RATIOS = (1, 2, 5, 10, 15, 20, 25, 30, 50)
BUDGETS = (5, 10, 20, 30)
DRIFT_LABELS = ("STEEP_DRIFT", "LATE_DRIFT")
FORCED_PREFIXES = ("RULE_STATIC", "RULE_PRED")
_CACHE: Dict[str, Any] = {"key": None, "value": None}
_LOCK = threading.Lock()


def _parts(session: Session) -> pd.DataFrame:
    rows = session.execute(
        select(Component.id.label("component_id"), Component.lot_id, Component.ground_truth_flag.label("y"),
               Component.ground_truth_label.label("label"), ModelPrediction.module_a_score.label("a"),
               ModelPrediction.module_b_score.label("b"), ModelPrediction.threshold_a.label("ta"),
               ModelPrediction.threshold_b.label("tb"), ModelPrediction.cv_fold.label("fold"),
               ModelPrediction.verdict, ModelPrediction.verdict_reason.label("reason"))
        .join(ModelPrediction, ModelPrediction.component_id == Component.id)
        .where(Component.ground_truth_flag.is_not(None), ModelPrediction.cv_fold.is_not(None))
        .order_by(Component.id)
    ).all()
    df = pd.DataFrame([r._asdict() for r in rows])
    if df.empty:
        return df
    for c in ("label", "verdict"):
        df[c] = df[c].map(lambda x: getattr(x, "value", x))
    return df.set_index("component_id")


def _severity(q: pd.DataFrame, forced: np.ndarray) -> pd.Series:
    """The review queue's order: how far a part is over a decision threshold; a limit breach comes first."""
    a = q["a"] / q["ta"].fillna(np.inf)
    b = q["b"] / q["tb"].fillna(np.inf)
    return np.maximum(a, b) + 1000.0 * forced


def _cost_range(q: pd.DataFrame, y: np.ndarray, forced: np.ndarray, late: np.ndarray) -> List[Dict[str, Any]]:
    a, b, fold = q["a"].to_numpy(float), q["b"].to_numpy(float), q["fold"].to_numpy(int)
    drift = q["label"].isin(DRIFT_LABELS).to_numpy()
    out = []
    for ratio in COST_RATIOS:
        cfg = CostConfig(fn_cost=float(ratio), fp_cost=1.0)
        flag = np.zeros(len(q), bool)
        for f in np.unique(fold):
            train, test = fold != f, fold == f
            t = choose_thresholds(a[train], b[train], y[train], cfg, forced[train], settings.THRESHOLD_STRATEGY,
                                  (drift | ~y)[train], drift[train])
            flag[test] = forced[test] | (a[test] >= t["threshold_a"]) | (b[test] >= t["threshold_b"])
        fn, fp = int((~flag & y).sum()), int((flag & ~y).sum())
        cost, trivial = ratio * fn + fp, min(int((~y).sum()), ratio * int(y.sum()))
        out.append({"ratio": ratio, "recall": round(1 - fn / y.sum(), 4),
                    "recall_168h": round(float(((flag | late) & y).sum() / y.sum()), 4), "flagged_share": round(float(flag.mean()), 4),
                    "saving": round(1 - cost / trivial, 4), "current": ratio == settings.FN_COST / settings.FP_COST})
    return out


def compute_operating(session: Session) -> Dict[str, Any]:
    q = _parts(session)
    if q.empty or not q["y"].any():
        return {"available": False}
    y = q["y"].to_numpy(bool)
    forced = q["reason"].str.startswith(FORCED_PREFIXES).to_numpy(bool)
    passed = (q["verdict"] == "PASS").to_numpy()

    readings = pd.DataFrame([r._asdict() for r in session.execute(
        select(BurnInReading.component_id, Component.lot_id, BurnInReading.interval_hours,
               *[getattr(BurnInReading, p) for p in PARAMETERS])
        .join(Component, Component.id == BurnInReading.component_id)
        .where(Component.ground_truth_flag.is_not(None), BurnInReading.interval_hours.in_((24, 168)))).all()])
    late = apply_rule(readings, PARAMETERS)["ground_truth_flag"].reindex(q.index).fillna(False).to_numpy(bool)
    caught_late, released = passed & late, passed & ~late

    rank = _severity(q, forced).groupby(q["lot_id"]).rank(ascending=False, method="first").to_numpy()
    n_lots = int(q["lot_id"].nunique())
    budget = [{"k": k, "recall": round(float((y & (rank <= k)).sum() / y.sum()), 4),
               "precision": round(float((y & (rank <= k)).sum() / (rank <= k).sum()), 4)} for k in BUDGETS]
    costs = _cost_range(q, y, forced, late)
    useful = [c["ratio"] for c in costs if c["saving"] >= 0.05]
    return {
        "available": True, "n_parts": len(q), "n_lots": n_lots, "n_defective": int(y.sum()),
        "process": {
            "flagged_24h": int((~passed).sum()), "caught_24h": int((~passed & y).sum()),
            "passed_24h": int(passed.sum()), "missed_24h": int((passed & y).sum()),
            "caught_168h": int((caught_late & y).sum()), "false_alarms_168h": int((caught_late & ~y).sum()),
            "released": int(released.sum()), "released_defective": int((released & y).sum()),
            "recall_24h": round(float((~passed & y).sum() / y.sum()), 4),
            "recall_168h": round(float(1 - (released & y).sum() / y.sum()), 4), "rule": RULE_ID,
        },
        "budget": budget, "flagged_per_lot": round(float((~passed).sum() / n_lots), 1),
        "cost_range": costs, "worth_using_up_to": max(useful) if useful else None,
    }


def operating_summary(session: Session) -> Dict[str, Any]:
    """compute_operating, kept until the next screening run (it re-chooses thresholds, which takes seconds)."""
    run = session.scalars(select(ScreeningRun.id).order_by(ScreeningRun.created_at.desc()).limit(1)).first()
    key = (run, session.scalar(select(func.count()).select_from(ModelPrediction).where(ModelPrediction.cv_fold.is_not(None))),
           settings.FN_COST, settings.FP_COST)
    with _LOCK:
        if _CACHE["key"] != key:
            _CACHE["value"], _CACHE["key"] = compute_operating(session), key
        return _CACHE["value"]
