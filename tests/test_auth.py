"""Inspector sign-in: open mode without accounts, enforced identity as soon as one account exists."""

from __future__ import annotations

import io
import sys
from datetime import UTC, datetime, timedelta

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import delete, select, update

from backend.app.core.auth import MAX_FAILED_ATTEMPTS, hash_pin, token_digest, verify_pin
from backend.app.core.database import SessionLocal
from backend.app.main import app
from backend.app.models import Component, InspectorAccount, InspectorReview, InspectorSession
from scripts import inspectors

BADGE, PIN = "ISRO-TEST-7", "orbit-2417"
NOTE = "Checked against the lot plot"


@pytest.fixture
def client():
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


@pytest.fixture
def account(monkeypatch):
    monkeypatch.setattr(sys, "stdin", io.StringIO(PIN + "\n"))
    assert inspectors.main(["add", BADGE.lower(), "--name", "Test Inspector", "--pin-stdin"]) == 0
    yield BADGE
    with SessionLocal() as s:
        s.execute(delete(InspectorAccount))
        s.commit()


@pytest.fixture
def part():
    with SessionLocal() as s:
        cid = s.scalars(select(Component.id).limit(1)).one()
    yield cid
    with SessionLocal() as s:
        s.execute(delete(InspectorReview).where(InspectorReview.component_id == cid))
        s.commit()


async def _login(client, pin=PIN):
    return await client.post("/api/v1/auth/login", json={"badge_id": BADGE, "pin": pin})


def _decision(**extra):
    return {"disposition": "RE_TEST", "inspector_notes": NOTE, **extra}


def test_pin_hash_is_salted_and_verifies():
    a, b = hash_pin(PIN), hash_pin(PIN)
    assert a != b and PIN not in a
    assert verify_pin(PIN, a) and not verify_pin("orbit-2418", a)
    with pytest.raises(ValueError):
        hash_pin("123")


@pytest.mark.asyncio
async def test_open_mode_stores_the_typed_id_as_unverified(client, part):
    async with client:
        assert (await client.get("/api/v1/auth/status")).json() == {
            "sign_in_required": False, "locked": False, "inspector": None}
        assert (await client.post(f"/api/v1/reviews/{part}/action", json=_decision())).status_code == 422
        r = await client.post(f"/api/v1/reviews/{part}/action", json=_decision(inspector_id="TYPED-1"))
    assert r.status_code == 201
    assert (r.json()["inspector_id"], r.json()["verified"]) == ("TYPED-1", False)


@pytest.mark.asyncio
async def test_every_write_needs_a_session_once_an_account_exists(client, account, part):
    async with client:
        assert (await client.get("/api/v1/auth/status")).json()["sign_in_required"] is True
        writes = [
            client.post(f"/api/v1/reviews/{part}/action", json=_decision(inspector_id="TYPED-1")),
            client.post("/api/v1/ingest", json={"csv": "a,b\n1,2\n"}),
            client.post("/api/v1/ingest/stream", content="a,b\n1,2\n"),
            client.post("/api/v1/judge/train", json={"csv": "a,b\n1,2\n"}),
            client.post("/api/v1/model/import", content=b"x"),
        ]
        for w in writes:
            assert (await w).status_code == 401
        bad = {"Authorization": "Bearer not-a-token"}
        assert (await client.post("/api/v1/ingest", json={"csv": "x"}, headers=bad)).status_code == 401
        assert (await client.get("/api/v1/lots")).status_code == 200  # reading stays open


@pytest.mark.asyncio
async def test_decision_carries_the_signed_in_badge_not_the_typed_one(client, account, part):
    async with client:
        login = await _login(client)
        assert login.status_code == 200 and login.json()["inspector"] == {
            "badge_id": BADGE, "name": "Test Inspector", "role": "lead"}  # the first account is a lead
        auth = {"Authorization": f"Bearer {login.json()['token']}"}
        assert (await client.get("/api/v1/auth/status", headers=auth)).json()["inspector"]["badge_id"] == BADGE
        r = await client.post(f"/api/v1/reviews/{part}/action", json=_decision(inspector_id="SOMEONE-ELSE"), headers=auth)
        assert r.status_code == 201 and (r.json()["inspector_id"], r.json()["verified"]) == (BADGE, True)
        events = (await client.get("/api/v1/audit")).json()
        assert next(e for e in events if e["category"] == "DECISION")["actor"] == BADGE

        assert (await client.post("/api/v1/auth/logout", headers=auth)).status_code == 204
        assert (await client.post(f"/api/v1/reviews/{part}/action", json=_decision(), headers=auth)).status_code == 401


@pytest.mark.asyncio
async def test_token_is_not_stored_and_expires(client, account, part):
    async with client:
        token = (await _login(client)).json()["token"]
        with SessionLocal() as s:
            assert s.scalars(select(InspectorSession.token_sha256)).all() == [token_digest(token)]
            s.execute(update(InspectorSession).values(expires_at=datetime.now(UTC) - timedelta(seconds=1)))
            s.commit()
        auth = {"Authorization": f"Bearer {token}"}
        assert (await client.post(f"/api/v1/reviews/{part}/action", json=_decision(), headers=auth)).status_code == 401


@pytest.mark.asyncio
async def test_wrong_pins_lock_the_account_for_a_while(client, account):
    async with client:
        assert (await client.post("/api/v1/auth/login", json={"badge_id": "NOBODY", "pin": PIN})).status_code == 401
        for _ in range(MAX_FAILED_ATTEMPTS):
            assert (await _login(client, "wrong-pin")).status_code == 401
        assert (await _login(client)).status_code == 429  # even the right PIN waits
        with SessionLocal() as s:
            s.execute(update(InspectorAccount).values(locked_until=datetime.now(UTC) - timedelta(seconds=1)))
            s.commit()
        assert (await _login(client)).status_code == 200


@pytest.mark.asyncio
async def test_disabling_an_account_ends_its_sessions(client, account, capsys):
    async with client:
        token = (await _login(client)).json()["token"]
        assert inspectors.main(["disable", BADGE]) == 0
        r = await client.get("/api/v1/auth/status", headers={"Authorization": f"Bearer {token}"})
        assert r.json()["inspector"] is None
        assert (await _login(client)).status_code == 401
    assert inspectors.main(["add", BADGE, "--name", "x"]) == 1  # exists already
    assert inspectors.main(["list"]) == 0 and "disabled" in capsys.readouterr().out
    assert inspectors.main(["set-role", BADGE, "inspector"]) == 0
    assert inspectors.main(["list"]) == 0 and "\tinspector\t" in capsys.readouterr().out
