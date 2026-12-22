"""Operating points, model health, and learning from decided lots."""

from __future__ import annotations

import uuid

import numpy as np
import pandas as pd
import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import delete, select

from backend.app.core.database import SessionLocal
from backend.app.main import app
from backend.app.models import (
    BurnInReading,
    Component,
    InspectorReview,
    Lot,
    LotDecision,
    ModelPrediction,
    ReviewDisposition,
)
from backend.app.services.model_health import model_health
from backend.app.services.operating import compute_operating
from ml_engine.decided_lots import fetch_decided_lots
from ml_engine.features import PARAMETERS

HOURS = (0, 24, 96, 168)


@pytest.fixture
def client():
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


@pytest.fixture
def upload():
    """Copies a seeded lot (scaled by `factor`) through the real ingest path."""
    from backend.app.api.v1.ingest import IngestRequest, _ingest_sync

    ids = []

    def go(factor=1.0):
        with SessionLocal() as s:
            lot_id = s.scalars(select(Lot.id).where(Lot.source != "CSV_INGEST").order_by(Lot.lot_number).limit(1)).one()
            rows = s.execute(select(Component.serial_number, BurnInReading.interval_hours,
                                    *[getattr(BurnInReading, p) for p in PARAMETERS])
                             .join(Component, Component.id == BurnInReading.component_id).where(Component.lot_id == lot_id)).all()
        df = pd.DataFrame(rows, columns=["part_id", "h", *PARAMETERS]).set_index(["part_id", "h"]) * factor
        wide = df.unstack("h")
        wide.columns = [f"{p}_{h}h" for p, h in wide.columns]
        r = _ingest_sync(IngestRequest(csv=wide.reset_index().to_csv(index=False), units_confirmed=True,
                                       lot_number=f"MV-{uuid.uuid4().hex[:8]}"))
        ids.append(r.lot_id)
        return r.lot_id

    yield go
    with SessionLocal() as s:
        s.execute(delete(Lot).where(Lot.id.in_(ids)))
        s.commit()


@pytest.mark.asyncio
async def test_operating_points_agree_with_the_stored_verdicts(client):
    async with client:
        r = (await client.get("/api/v1/metrics/operating")).json()
        b = (await client.get("/api/v1/metrics/benchmark")).json()
    p = r["process"]
    assert (p["caught_24h"], p["flagged_24h"], p["missed_24h"]) == (b["true_positives"], b["flagged_count"], b["false_negatives"])
    assert p["released"] + p["caught_168h"] + p["false_alarms_168h"] == p["passed_24h"]
    assert p["released_defective"] == p["missed_24h"] - p["caught_168h"]
    recalls = [x["recall"] for x in r["budget"]]
    assert recalls == sorted(recalls)
    assert [c["ratio"] for c in r["cost_range"] if c["current"]] == [20]
    assert all(c["recall_168h"] >= c["recall"] for c in r["cost_range"])


def test_operating_points_never_use_the_scored_fold_to_choose_thresholds(monkeypatch):
    from backend.app.services import operating

    seen = []
    real = operating.choose_thresholds
    monkeypatch.setattr(operating, "choose_thresholds", lambda a, *rest: seen.append(len(a)) or real(a, *rest))
    with SessionLocal() as s:
        r = compute_operating(s)
    assert seen and max(seen) < r["n_parts"]


def test_health_reports_a_lot_outside_the_training_range(upload):
    with SessionLocal() as s:
        assert model_health(s)["status"] == "NO_DATA"
    upload()
    with SessionLocal() as s:
        same = {x["code"]: x for x in model_health(s)["signs"]}
    assert same["READINGS"]["ok"] and same["INTERVALS"]["n"] > 50
    lot_id = upload(factor=3.0)
    with SessionLocal() as s:
        h = model_health(s)
        name = s.get(Lot, lot_id).lot_number
    odd = {x["code"]: x for x in h["signs"]}["READINGS"]
    assert h["status"] == "CHECK" and [x["lot_number"] for x in odd["lots"]] == [name]


def test_decided_lots_become_training_data(upload):
    lot_id = upload()
    with SessionLocal() as s:
        assert fetch_decided_lots(s)[1] == []  # stored, but nobody decided
        lot = s.get(Lot, lot_id)
        parts = s.execute(select(Component.id, ModelPrediction.verdict).join(
            ModelPrediction, ModelPrediction.component_id == Component.id).where(Component.lot_id == lot_id)).all()
        s.add(LotDecision(lot_id=lot_id, outcome="REJECTED", decided_by="T", verified=False, notes="test", facts={}))
        s.commit()
        df, used, skipped = fetch_decided_lots(s)
        assert used == [] and "not settled" in skipped[0]  # flagged parts without a decision
        rejected = {cid for cid, v in parts if v.value == "REJECT"}
        for cid, v in parts:
            s.add(InspectorReview(component_id=cid, inspector_id="T", original_verdict=v, inspector_notes="test",
                                  disposition=ReviewDisposition.QUARANTINED if cid in rejected else ReviewDisposition.ACCEPTED))
        s.commit()
        df, used, skipped = fetch_decided_lots(s)
        assert used == [lot.lot_number]
    labels = df.drop_duplicates("component_id").set_index("component_id")["ground_truth_flag"]
    assert {str(c) for c in rejected} == set(labels[labels].index)
    assert set(df["interval_hours"]) == set(HOURS) and np.isfinite(df[list(PARAMETERS)].to_numpy()).all()
