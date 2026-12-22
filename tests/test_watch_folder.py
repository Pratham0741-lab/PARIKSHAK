"""scripts/watch_folder.py against a real server on a free port."""

from __future__ import annotations

import os
import socket
import threading
import time

import pytest
import uvicorn
from sqlalchemy import delete, select

from backend.app.core.auth import hash_pin
from backend.app.core.database import SessionLocal
from backend.app.main import app
from backend.app.models import AuditEvent, InspectorAccount, Lot
from scripts import watch_folder

HEAD = "part_id,leakage_current_ua_{0}h,iddq_ma_{0}h,propagation_delay_ns_{0}h"


@pytest.fixture(scope="module")
def url():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning"))
    threading.Thread(target=server.run, daemon=True).start()
    for _ in range(100):
        if server.started:
            break
        time.sleep(0.05)
    yield f"http://127.0.0.1:{port}/api/v1"
    server.should_exit = True


def _first(n=12):
    rows = [f"P{i:02d},{10 + i / 100},{10.2 + i / 100},{1 + i / 1000},{1.01 + i / 1000},{4 + i / 1000},{4.02 + i / 1000}" for i in range(n)]
    head = "part_id," + ",".join(f"{p}_{h}h" for p in ("leakage_current_ua", "iddq_ma", "propagation_delay_ns") for h in (0, 24))
    return "\n".join([head, *rows]) + "\n"


def _later(n=12):
    return "\n".join([HEAD.format(168), *(f"P{i:02d},{10.8 + i / 100},{1.05 + i / 1000},{4.1 + i / 1000}" for i in range(n))]) + "\n"


@pytest.fixture
def folder(tmp_path):
    yield tmp_path
    with SessionLocal() as s:
        s.execute(delete(Lot).where(Lot.lot_number.like("WATCH-%")))
        s.execute(delete(InspectorAccount))
        s.commit()


def _run(folder, url, *extra):
    return watch_folder.main([str(folder), "--url", url, "--once", "--every", "0.05", *extra])


def test_new_lot_and_its_later_readings_arrive_together(folder, url):
    (folder / "WATCH-1_168h.csv").write_text(_later(), encoding="utf-8")
    (folder / "WATCH-1.csv").write_text(_first(), encoding="utf-8")
    (folder / "WATCH-9_96h.csv").write_text(_later().replace("168h", "96h"), encoding="utf-8")
    (folder / "WATCH-2.csv").write_text("not,a,burn-in,file\n1,2,3,4\n", encoding="utf-8")
    assert _run(folder, url) == 0
    assert sorted(p.name for p in (folder / "done").iterdir()) == ["WATCH-1.csv", "WATCH-1_168h.csv"]
    assert sorted(p.name for p in (folder / "failed").iterdir()) == [
        "WATCH-2.csv", "WATCH-2.csv.error.txt", "WATCH-9_96h.csv", "WATCH-9_96h.csv.error.txt"]
    assert "WATCH-9.csv first" in (folder / "failed" / "WATCH-9_96h.csv.error.txt").read_text(encoding="utf-8")
    with SessionLocal() as s:
        lot = s.scalars(select(Lot).where(Lot.lot_number == "WATCH-1")).one()
        actions = s.scalars(select(AuditEvent.action).where(AuditEvent.lot_id == lot.id).order_by(AuditEvent.seq)).all()
    assert actions == ["Lot ingested", "Lot screened", "Later readings added"]


def test_signs_in_when_the_server_asks_for_it(folder, url, monkeypatch):
    with SessionLocal() as s:
        s.add(InspectorAccount(badge_id="WATCHER", name="Test system", pin_hash=hash_pin("orbit-2417")))
        s.commit()
    (folder / "WATCH-3.csv").write_text(_first(), encoding="utf-8")
    monkeypatch.setitem(os.environ, "PARIKSHAK_PIN", "orbit-2417")
    assert _run(folder, url, "--badge", "WATCHER") == 0
    assert (folder / "done" / "WATCH-3.csv").exists()


def test_an_unreachable_server_leaves_the_file_where_it_is(folder):
    (folder / "WATCH-4.csv").write_text(_first(), encoding="utf-8")
    assert _run(folder, "http://127.0.0.1:9/api/v1") == 1
    assert (folder / "WATCH-4.csv").exists()
