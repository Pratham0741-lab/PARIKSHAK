"""Files with several lots: each lot is parsed, stored and screened on its own (never against another lot)."""

from __future__ import annotations

import uuid

import numpy as np
import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy import delete, func, select

from backend.app.core.database import SessionLocal
from backend.app.main import app
from backend.app.models import AuditEvent, Component, Lot
from backend.app.services.ingest import PARAMETERS, parse_csv
from data_engine.tabular import TableError, read_lots

COLS = [f"{p}_{h}h" for h in (0, 24) for p in PARAMETERS]
HEADER = ",".join(["part_id", "lot_id", *COLS])


def _lot_rows(level: float, n: int = 30, seed: int = 0) -> list[tuple[str, list[float]]]:
    """n nominal parts at `level` uA leakage; both lots use the same part IDs P000..."""
    rng = np.random.default_rng(seed)
    rows = []
    for i in range(n):
        v = level * (1 + 0.04 * rng.standard_normal())
        rows.append((f"P{i:03d}", [round(x, 4) for x in (
            v, 1.5 + 0.02 * rng.standard_normal(), 4.2 + 0.03 * rng.standard_normal(),
            v * 1.01, 1.5 + 0.02 * rng.standard_normal(), 4.2 + 0.03 * rng.standard_normal())]))
    return rows


def _low_and_high():
    """LATENT (24 uA) sits at twice its 12 uA lot, but between the two lots when they are pooled."""
    low = [*_lot_rows(12.0, seed=1), ("LATENT", [24.0, 1.5, 4.2, 24.6, 1.5, 4.2])]
    return {"LOW": low, "HIGH": _lot_rows(36.0, seed=2)}


def _csv(lots: dict, prefix: str = "") -> str:
    lines = [HEADER]
    names = list(lots)
    for i in range(max(len(r) for r in lots.values())):  # lots interleaved, as in a tester log
        for name in names:
            if i < len(lots[name]):
                pid, vals = lots[name][i]
                lines.append(",".join([pid, prefix + name, *map(str, vals)]))
    return "\n".join(lines) + "\n"


# ------------------------------------------------------------------ parsing
def test_same_part_id_in_two_lots_is_two_parts_and_a_repeat_within_a_lot_is_a_duplicate():
    text = _csv(_low_and_high()) + "P000,LOW,99,9,9,99,9,9\n"
    res = parse_csv(text)
    assert res.ok and res.n_lots_in_file == 2 and [r.lot_name for r in res.lots] == ["LOW", "HIGH"]
    assert [len(r.parts) for r in res.lots] == [31, 30] and len(res.parts) == 61
    assert res.duplicate_part_ids == 1 and res.rows_rejected == 1 and res.rows_total == 62
    first = {r.lot_name: next(p for p in r.parts if p.part_id == "P000").values[0]["leakage_current_ua"] for r in res.lots}
    assert first["LOW"] < 20 < first["HIGH"]
    # file lines still point into the uploaded file
    lines = text.splitlines()
    assert all(lines[p.row - 1].startswith(f"{p.part_id},{r.lot_name},") for r in res.lots for p in r.parts)


def test_missing_value_is_imputed_with_its_own_lots_median():
    lots = _low_and_high()
    for name in lots:
        lots[name][0][1][3] = ""
    res = parse_csv(_csv(lots))
    got = {r.lot_name: r.parts[0].values[24]["leakage_current_ua"] for r in res.lots}
    assert got["LOW"] == pytest.approx(12, rel=0.1) and got["HIGH"] == pytest.approx(36, rel=0.1)
    assert res.imputed_cells == 2 and res.insufficient_data_parts == 2


def test_units_and_conditions_are_read_per_lot():
    text = "part,lot,unit,temperature,supplier,I_0,I_24\n" + "".join(
        f"A{i},L1,uA,125,Acme,{12 + i / 10},{12.5 + i / 10}\nA{i},L2,nA,150,Bolt,{12000 + i},{12500 + i}\n" for i in range(12))
    res = parse_csv(text)
    l1, l2 = res.lots
    assert l1.parts[0].values[0]["leakage_current_ua"] == pytest.approx(12.0)
    assert l2.parts[0].values[0]["leakage_current_ua"] == pytest.approx(12.0)  # nA converted for that lot only
    assert (l1.conditions["temperature_c"], l2.conditions["temperature_c"]) == (125, 150)
    assert (l1.conditions["supplier"], l2.conditions["supplier"]) == ("Acme", "Bolt")
    assert not l1.needs_unit_confirmation and l2.needs_unit_confirmation and res.needs_unit_confirmation
    assert set(res.units["leakage_current_ua"]["detected"]) == {"ua", "na"}


def test_blank_lot_cells_are_resolved_by_part_or_rejected_never_guessed():
    # long layout with the lot written once per part, plus a part that is never given a lot
    text = "part,lot,hours,leakage\nA,L1,0,12\nA,,24,12.5\nB,L2,0,30\nB,,24,31\nC,,0,12\nC,,24,12.5\n"
    res = parse_csv(text)
    assert [(r.lot_name, [p.part_id for p in r.parts]) for r in res.lots] == [("L1", ["A"]), ("L2", ["B"])]
    assert not res.insufficient_data_parts and res.rows_rejected == 2 and res.rows_total == 6
    assert {(i.row, i.part_id) for i in res.issues if i.severity == "error"} == {(6, "C"), (7, "C")}
    # an empty lot column is simply a file without lots
    lots, unassigned, _ = read_lots("part,lot,I_0,I_24\nA,,1,2\nB,,1,2\n")
    assert [x.lot for x in lots] == [None] and not unassigned


def test_a_lot_without_usable_readings_is_rejected_and_the_others_are_kept():
    text = "part,lot,I_0,I_24\nA,L1,12,12.5\nB,L1,11,11.4\nC,L2,12,\nD,L2,11,\n"
    res = parse_csv(text)
    assert res.ok and [r.lot_name for r in res.lots] == ["L1"] and res.n_lots_in_file == 2
    assert res.rows_total == 4 and res.rows_rejected == 2
    assert any(i.severity == "error" and i.message.startswith("Lot L2 rejected (2 rows)") for i in res.issues)
    with pytest.raises(TableError):
        read_lots("part,lot,I_0\nA,L1,12\nB,L2,12\n")  # no lot is usable


def test_single_lot_file_is_not_reported_as_multi_lot_and_tiny_lots_warn():
    res = parse_csv("part,lot,I_0,I_24\nA,L1,12,12.5\nB,L1,11,11.4\n")
    assert res.lots == [] and res.by_lot == [res] and res.n_lots_in_file == 1 and res.lot_name == "L1"
    assert any("unreliable below" in i.message for i in res.issues)
    assert not any("unreliable below" in i.message for i in parse_csv(_csv({"LOW": _lot_rows(12.0)})).issues)


# ------------------------------------------------------------------ API
@pytest_asyncio.fixture
async def client():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test", timeout=600) as c:
        yield c


@pytest.fixture
def tag():
    """Unique lot-name prefix; every lot carrying it is removed afterwards."""
    t = f"TML-{uuid.uuid4().hex[:8]}-"
    yield t
    with SessionLocal() as s:
        ids = s.scalars(select(Lot.id).where(Lot.lot_number.like(f"%{t}%"))).all()
        s.execute(delete(AuditEvent).where(AuditEvent.lot_id.in_(ids)))
        s.execute(delete(Lot).where(Lot.id.in_(ids)))
        s.commit()


async def _results(client, lot_id):
    items = (await client.get("/api/v1/components", params={"lot_id": lot_id, "page_size": 100})).json()["items"]
    out = {}
    for c in items:
        pred = (await client.get(f"/api/v1/components/{c['id']}/profile")).json()["prediction"]
        out[c["serial_number"]] = (pred["verdict"], pred["module_a_score"], pred["pred_leakage_168h"])
    return out


@pytest.mark.asyncio
async def test_each_lot_gets_the_same_results_as_when_ingested_alone(client, tag):
    lots = _low_and_high()
    r = await client.post("/api/v1/ingest", json={"csv": _csv(lots, tag), "filename": "two.csv"})
    assert r.status_code == 201, r.text
    body = r.json()
    assert [x["lot_number"] for x in body["lots"]] == [f"{tag}LOW", f"{tag}HIGH"]
    assert body["lot_id"] == body["lots"][0]["lot_id"]
    assert body["screening"]["n_screened"] == 61 == sum(body["screening"]["verdicts"].values())
    assert [x["lot"] for x in body["validation"]["lots"]] == [f"{tag}LOW", f"{tag}HIGH"]

    for entry, name in zip(body["lots"], lots, strict=True):
        alone = await client.post("/api/v1/ingest", json={"csv": _csv({name: lots[name]}), "lot_number": f"{tag}ALONE-{name}"})
        assert alone.status_code == 201 and alone.json()["validation"]["lots"] == []
        together = await _results(client, entry["lot_id"])
        assert together == await _results(client, alone.json()["lot_id"])
        if name == "LOW":
            # 24 uA is far above its own 12 uA lot. Pooled with the 36 uA lot it sat at the median.
            assert together["LATENT"][0] in ("REVIEW", "REJECT")
            assert together["LATENT"][1] > 3 * max(v[1] for k, v in together.items() if k != "LATENT")
    with SessionLocal() as s:
        lot = s.scalar(select(Lot).where(Lot.lot_number == f"{tag}HIGH"))
        assert lot.source_detail["lot_in_file"] == f"{tag}HIGH" and lot.source_detail["rows"] == 30
        assert s.scalar(select(func.count()).select_from(AuditEvent).where(AuditEvent.lot_id == lot.id)) == 2


@pytest.mark.asyncio
async def test_a_name_conflict_stores_nothing_and_a_prefix_resolves_it(client, tag):
    lots = _low_and_high()
    first = await client.post("/api/v1/ingest", json={"csv": _csv({"X": lots["HIGH"]}), "lot_number": f"{tag}HIGH"})
    assert first.status_code == 201
    text = _csv(lots, tag)
    r = await client.post("/api/v1/ingest", json={"csv": text})
    assert r.status_code == 409 and f"{tag}HIGH" in r.json()["detail"] and "prefix" in r.json()["detail"]
    with SessionLocal() as s:
        assert s.scalar(select(func.count()).select_from(Lot).where(Lot.lot_number == f"{tag}LOW")) == 0
    # the streamed endpoint takes the same path
    r = await client.post("/api/v1/ingest/stream", params={"lot_number": "RUN2"}, content=text.encode())
    assert r.status_code == 201, r.text
    assert [x["lot_number"] for x in r.json()["lots"]] == [f"RUN2-{tag}LOW", f"RUN2-{tag}HIGH"]
    with SessionLocal() as s:
        n = s.scalar(select(func.count()).select_from(Component).join(Lot).where(Lot.lot_number.like(f"RUN2-{tag}%")))
        assert n == 61
    too_long = await client.post("/api/v1/ingest", json={"csv": text, "lot_number": "R" * 60})
    assert too_long.status_code == 422 and "64" in too_long.json()["detail"]
