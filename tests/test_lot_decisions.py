"""Audit chain, second signature, late readings, lot decision, deletion of a mistaken upload."""

from __future__ import annotations

import uuid

import numpy as np
import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import delete, select, text
from sqlalchemy.exc import DBAPIError

from backend.app.core.auth import hash_pin, new_session
from backend.app.core.config import settings
from backend.app.core.database import SessionLocal
from backend.app.main import app
from backend.app.models import AuditEvent, BurnInReading, Component, InspectorAccount, Lot, ModelPrediction

NOTE = "Checked against the lot plot"
PARAMS = ("leakage_current_ua", "iddq_ma", "propagation_delay_ns")
N = 30


@pytest.fixture
def client():
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


def _values(seed=3):
    """{part: {param: {hour: value}}}: a quiet lot in which every part ages alike."""
    rng = np.random.default_rng(seed)
    base = {"leakage_current_ua": 10.0, "iddq_ma": 1.2, "propagation_delay_ns": 4.0}
    out = {}
    for i in range(N):
        part = {}
        for p, b in base.items():
            v0 = b * (1 + 0.02 * rng.uniform(-1, 1))
            part[p] = {h: v0 * (1 + g * (1 + 0.1 * rng.uniform(-1, 1))) for h, g in ((0, 0), (24, .02), (96, .05), (168, .08))}
        out[f"P{i:03d}"] = part
    return out


def _csv(values, hours, params=PARAMS):
    head = "part_id," + ",".join(f"{p}_{h}h" for p in params for h in hours)
    rows = [f"{pid}," + ",".join(f"{v[p][h]:.6f}" for p in params for h in hours) for pid, v in values.items()]
    return "\n".join([head, *rows]) + "\n"


@pytest.fixture
def lot():
    """A stored lot with 0 h and 24 h readings; every part gets a PASS verdict so the tests control the flags."""
    from backend.app.api.v1.ingest import IngestRequest, _ingest_sync

    values = _values()
    lot_id = _ingest_sync(IngestRequest(csv=_csv(values, (0, 24)), lot_number=f"LD-{uuid.uuid4().hex[:8]}")).lot_id
    _set_verdict(lot_id, None, "PASS")
    yield lot_id, values
    with SessionLocal() as s:
        s.execute(delete(Lot).where(Lot.id == lot_id))
        s.commit()


def _set_verdict(lot_id, serial, verdict):
    with SessionLocal() as s:
        ids = select(Component.id).where(Component.lot_id == lot_id)
        if serial:
            ids = ids.where(Component.serial_number == serial)
        for p in s.scalars(select(ModelPrediction).where(ModelPrediction.component_id.in_(ids))):
            p.verdict = verdict
        s.commit()


def _part(lot_id, serial):
    with SessionLocal() as s:
        return s.scalars(select(Component.id).where(Component.lot_id == lot_id, Component.serial_number == serial)).one()


@pytest.fixture
def people():
    """{role or name: auth header} for two inspectors and a lead."""
    out = {}
    with SessionLocal() as s:
        for badge, role in (("INSP-1", "inspector"), ("INSP-2", "inspector"), ("LEAD-1", "lead")):
            s.add(InspectorAccount(badge_id=badge, name=badge.title(), pin_hash=hash_pin("orbit-2417"), role=role))
            s.flush()
            token, session = new_session(badge)
            s.add(session)
            out[badge] = {"Authorization": f"Bearer {token}"}
        s.commit()
    yield out
    with SessionLocal() as s:
        s.execute(delete(InspectorAccount))
        s.commit()


async def _review(client, part, disposition, headers=None, badge="TYPED-1"):
    return await client.post(f"/api/v1/reviews/{part}/action", headers=headers, json={
        "disposition": disposition, "inspector_notes": NOTE, "inspector_id": badge})


async def _decide(client, lot_id, outcome, headers=None):
    return await client.post(f"/api/v1/lots/{lot_id}/decision", headers=headers, json={
        "outcome": outcome, "notes": NOTE, "inspector_id": "TYPED-1"})


async def _state(client, lot_id):
    return (await client.get(f"/api/v1/lots/{lot_id}/decision")).json()["state"]


def _codes(state):
    return [b["code"] for b in state["blockers"]]


# ------------------------------------------------------------------ audit log
@pytest.mark.parametrize("sql", ["UPDATE audit_events SET details = 'x'", "DELETE FROM audit_events", "TRUNCATE audit_events"])
def test_the_database_refuses_to_change_the_audit_log(sql):
    with SessionLocal() as s, pytest.raises(DBAPIError, match="append-only"):
        s.execute(text(sql))


@pytest.mark.asyncio
async def test_verify_finds_a_row_changed_behind_the_triggers(client):
    with SessionLocal() as s:
        s.add_all(AuditEvent(category="SYSTEM", actor="t", action="a", details=str(i), payload={"i": i, "x": 0.1}) for i in range(3))
        s.commit()
        target = s.scalars(select(AuditEvent.seq).order_by(AuditEvent.seq.desc()).offset(1).limit(1)).one()
    async with client:
        good = (await client.get("/api/v1/audit/verify")).json()
        assert good["intact"] and good["events"] == good["head_seq"] and len(good["head_hash"]) == 64
        assert (await client.get("/api/v1/audit")).json()[0]["hash"] == good["head_hash"]
        # What a database superuser could do: switch the triggers off and edit a row.
        def edit(value):
            with SessionLocal() as s:
                s.execute(text("ALTER TABLE audit_events DISABLE TRIGGER USER"))
                old = s.scalar(text("SELECT details FROM audit_events WHERE seq = :q"), {"q": target})
                s.execute(text("UPDATE audit_events SET details = :v WHERE seq = :q"), {"v": value, "q": target})
                s.execute(text("ALTER TABLE audit_events ENABLE TRIGGER USER"))
                s.commit()
            return old
        old = edit("forged")
        bad = (await client.get("/api/v1/audit/verify")).json()
        assert (bad["intact"], bad["first_broken_seq"]) == (False, target)
        edit(old)
        assert (await client.get("/api/v1/audit/verify")).json()["intact"]


# ------------------------------------------------------------------ second signature and roles
@pytest.mark.asyncio
async def test_releasing_a_rejected_part_takes_two_people(client, lot, people):
    lot_id, _ = lot
    _set_verdict(lot_id, "P001", "REJECT")
    _set_verdict(lot_id, "P002", "REVIEW")
    part = _part(lot_id, "P001")
    async with client:
        first = await _review(client, part, "ACCEPTED", people["INSP-1"])
        assert (first.status_code, first.json()["state"]) == (201, "PENDING")
        assert "SECOND_SIGNATURE" in _codes(await _state(client, lot_id))
        assert (await _review(client, part, "ACCEPTED", people["INSP-1"])).status_code == 409
        second = await _review(client, part, "ACCEPTED", people["INSP-2"])
        assert (second.status_code, second.json()["state"]) == (201, "FINAL")
        assert "SECOND_SIGNATURE" not in _codes(await _state(client, lot_id))
        # Rejecting it, or clearing a part the model only wanted checked, takes one signature.
        assert (await _review(client, part, "QUARANTINED", people["INSP-1"])).json()["state"] == "FINAL"
        assert (await _review(client, _part(lot_id, "P002"), "ACCEPTED", people["INSP-1"])).json()["state"] == "FINAL"
        actions = [e["action"] for e in (await client.get("/api/v1/audit", params={"lot_id": str(lot_id), "limit": 4})).json()]
        assert actions == ["Decision recorded", "Decision recorded", "Second signature", "First signature"]


@pytest.mark.asyncio
async def test_only_a_lead_decides_on_lots_and_models(client, lot, people):
    lot_id, _ = lot
    async with client:
        assert (await _decide(client, lot_id, "HELD")).status_code == 401
        assert (await _decide(client, lot_id, "HELD", people["INSP-1"])).status_code == 403
        assert (await client.post("/api/v1/judge/train", json={"csv": "a"}, headers=people["INSP-1"])).status_code == 403
        assert (await client.post("/api/v1/model/import", content=b"x", headers=people["INSP-1"])).status_code == 403
        r = await _decide(client, lot_id, "HELD", people["LEAD-1"])
        assert r.status_code == 201
        assert (r.json()["decision"]["decided_by"], r.json()["decision"]["verified"]) == ("LEAD-1", True)


@pytest.mark.asyncio
async def test_locked_mode_closes_reading_too(client, people, monkeypatch):
    monkeypatch.setattr(settings, "ACCESS_MODE", "locked")
    async with client:
        for url in ("lots", "audit", "metrics/benchmark", "config", "judge/model", "model/artifacts"):
            assert (await client.get(f"/api/v1/{url}")).status_code == 401, url
        assert (await client.get("/api/v1/auth/status")).json()["locked"] is True
        assert (await client.get("/api/v1/lots", headers=people["INSP-1"])).status_code == 200
        with SessionLocal() as s:  # without any account the door stays shut
            s.execute(delete(InspectorAccount))
            s.commit()
        assert (await client.get("/api/v1/lots")).status_code == 401


# ------------------------------------------------------------------ late readings and the 168 h check
async def _add(client, lot_id, csv, **extra):
    return await client.post(f"/api/v1/lots/{lot_id}/readings", json={"csv": csv, "filename": "later.csv", **extra})


@pytest.mark.asyncio
async def test_lot_goes_from_open_to_accepted(client, lot):
    lot_id, values = lot
    values["P005"]["leakage_current_ua"][168] = 30.0  # surges after 24 h: nothing to see before
    _set_verdict(lot_id, "P001", "REJECT")
    async with client:
        assert set(_codes(await _state(client, lot_id))) == {"UNDECIDED", "FINAL_READINGS"}
        refused = await _decide(client, lot_id, "ACCEPTED")
        assert refused.status_code == 409 and "168-hour readings" in refused.json()["detail"]

        # Cleared at 24 h, before the 168 h reading was known: that release does not cover the later failure.
        assert (await _review(client, _part(lot_id, "P005"), "ACCEPTED")).status_code == 201
        assert (await _review(client, _part(lot_id, "P001"), "QUARANTINED")).status_code == 201
        r = await _add(client, lot_id, _csv(values, (168,)))
        assert r.status_code == 201, r.text
        assert r.json()["readings"]["added"] == N
        state = r.json()["lot"]["state"]
        assert _codes(state) == ["FINAL_CHECK"] and state["failed_after_pass"] == 1
        failure = state["final_failures"][0]
        assert (failure["serial_number"], failure["parameter"], failure["cleared_before"]) == ("P005", "leakage_current_ua", True)

        again = await _add(client, lot_id, _csv(values, (168,)))
        assert (again.json()["readings"]["added"], again.json()["readings"]["unchanged"]) == (0, N)

        assert (await _review(client, _part(lot_id, "P005"), "QUARANTINED")).status_code == 201
        state = await _state(client, lot_id)
        assert _codes(state) == ["PDA"] and (state["rejected"], state["pulled_early"]) == (2, 0)  # 2 of 30 is above 5%
        settings.LOT_PDA_PERCENT, before = 10.0, settings.LOT_PDA_PERCENT
        try:
            done = await _decide(client, lot_id, "ACCEPTED")
        finally:
            settings.LOT_PDA_PERCENT = before
        assert done.status_code == 201 and done.json()["decision"]["outcome"] == "ACCEPTED"

        # A closed lot is closed until a lead reopens it.
        assert (await _review(client, _part(lot_id, "P003"), "QUARANTINED")).status_code == 409
        assert (await _add(client, lot_id, _csv(values, (96,)))).status_code == 409
        assert (await _decide(client, lot_id, "REJECTED")).status_code == 409
        assert (await _decide(client, lot_id, "HELD")).status_code == 201
        assert (await _review(client, _part(lot_id, "P003"), "RE_TEST")).status_code == 201


@pytest.mark.asyncio
async def test_a_failed_final_check_also_needs_two_signatures(client, lot, people):
    lot_id, values = lot
    values["P005"]["leakage_current_ua"][168] = 30.0
    async with client:
        r = await client.post(f"/api/v1/lots/{lot_id}/readings", json={"csv": _csv(values, (168,))}, headers=people["INSP-1"])
        assert r.status_code == 201, r.text
        assert (await _review(client, _part(lot_id, "P005"), "ACCEPTED", people["INSP-1"])).json()["state"] == "PENDING"
        assert (await _review(client, _part(lot_id, "P006"), "ACCEPTED", people["INSP-1"])).json()["state"] == "FINAL"


@pytest.mark.asyncio
async def test_measured_values_are_never_overwritten(client, lot):
    lot_id, values = lot
    async with client:
        assert (await _add(client, lot_id, _csv(values, (96, 168)))).json()["readings"]["added"] == 2 * N
        values["P000"]["iddq_ma"][168] *= 1.5
        r = await _add(client, lot_id, _csv(values, (168,)))
    assert r.status_code == 422 and "never overwritten" in r.json()["detail"]


@pytest.mark.asyncio
@pytest.mark.parametrize("change, message", [
    (lambda v: _csv(v, (168,), PARAMS[:2]), "propagation_delay_ns"),
    (lambda v: _csv(v, (0, 24)), "no 96 h or 168 h"),
    (lambda v: _csv({f"X{k}": x for k, x in v.items()}, (168,)), "none of the 30 part IDs"),
    (lambda v: _csv({k: {p: {168: 1000 * x[p][168]} for p in PARAMS} for k, x in v.items()}, (168,)), "Check the unit"),
    (lambda v: "lot_id," + _csv(v, (168,)).replace("\nP", "\nOTHER,P"), "is for lot OTHER"),
])
async def test_unusable_reading_files_store_nothing(client, lot, change, message):
    lot_id, values = lot
    async with client:
        r = await _add(client, lot_id, change(values))
    assert r.status_code == 422 and message in r.json()["detail"], r.text
    with SessionLocal() as s:
        hours = set(s.scalars(select(BurnInReading.interval_hours).join(Component, Component.id == BurnInReading.component_id)
                              .where(Component.lot_id == lot_id)))
    assert hours == {0, 24}


@pytest.mark.asyncio
async def test_values_filled_in_for_display_do_not_count_as_measured(client):
    from backend.app.api.v1.ingest import IngestRequest, _ingest_sync

    values = _values()
    rows = _csv(values, (0, 24, 168)).splitlines()
    rows[1] = rows[1].rsplit(",", 1)[0] + ","  # P000 has no 168 h delay
    lot_id = _ingest_sync(IngestRequest(csv="\n".join(rows), lot_number=f"LD-{uuid.uuid4().hex[:8]}")).lot_id
    try:
        async with client:
            assert (await _state(client, lot_id))["missing"] == 1
            r = await _add(client, lot_id, _csv(values, (168,)))
            assert (r.json()["readings"]["added"], r.json()["readings"]["unchanged"]) == (1, N - 1), r.text
            assert r.json()["lot"]["state"]["missing"] == 0
    finally:
        with SessionLocal() as s:
            s.execute(delete(Lot).where(Lot.id == lot_id))
            s.commit()


# ------------------------------------------------------------------ deleting a mistaken upload
async def _delete(client, lot_id, number, **extra):
    return await client.request("DELETE", f"/api/v1/lots/{lot_id}", json={
        "reason": "wrong file", "confirm_lot_number": number, "inspector_id": "TYPED-1"}, **extra)


@pytest.mark.asyncio
async def test_a_mistaken_upload_can_be_deleted_and_stays_in_the_log(client, lot):
    lot_id, _ = lot
    with SessionLocal() as s:
        number = s.get(Lot, lot_id).lot_number
        seeded = s.scalars(select(Lot).where(Lot.source != "CSV_INGEST").limit(1)).one()
    async with client:
        assert (await _delete(client, seeded.id, seeded.lot_number)).status_code == 409
        assert (await _delete(client, lot_id, "something else")).status_code == 422
        assert (await _delete(client, lot_id, number)).status_code == 204
        assert (await client.get(f"/api/v1/lots/{lot_id}/decision")).status_code == 404
        events = (await client.get("/api/v1/audit", params={"lot_id": str(lot_id)})).json()
        mine = [e["action"] for e in events if e["lot_id"] == str(lot_id)]
        assert mine == ["Lot deleted", "Lot screened", "Lot ingested"]
        assert (await client.get("/api/v1/audit/verify")).json()["intact"]


@pytest.mark.asyncio
async def test_a_lot_with_decisions_stays(client, lot):
    lot_id, _ = lot
    with SessionLocal() as s:
        number = s.get(Lot, lot_id).lot_number
    async with client:
        await _review(client, _part(lot_id, "P001"), "RE_TEST")
        assert (await _delete(client, lot_id, number)).status_code == 409


# ------------------------------------------------------------------ alerts
def test_alert_goes_to_the_configured_webhook(monkeypatch):
    import http.server
    import json
    import threading

    from backend.app.services import alerts

    got = threading.Event()
    seen = {}

    class Hook(http.server.BaseHTTPRequestHandler):
        def do_POST(self):
            seen.update(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
            self.send_response(204)
            self.end_headers()
            got.set()

        def log_message(self, *a):
            pass

    server = http.server.HTTPServer(("127.0.0.1", 0), Hook)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        assert alerts.send_alert("X", "nothing configured") is False
        monkeypatch.setattr(settings, "ALERT_WEBHOOK_URL", f"http://127.0.0.1:{server.server_port}/")
        alerts.lot_screened("LOT-1", "id", {"PASS": 9})
        assert not got.wait(0.3)  # nothing to reject: no alert
        alerts.lot_screened("LOT-1", "id", {"PASS": 5, "REVIEW": 2, "REJECT": 3})
        assert got.wait(5)
    finally:
        server.shutdown()
    assert seen["event"] == "LOT_SCREENED" and "3 part(s) to reject" in seen["text"]
