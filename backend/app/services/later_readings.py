"""
Adds the 96 h and 168 h readings of a lot that was uploaded after 24 hours.

A measured value is never overwritten: a file that disagrees with a stored measurement is refused as a whole. Values
the ingest had only filled in for display (`imputed_fields`) are replaced by the measured ones. Nothing is imputed here:
a part missing one of the lot's parameters at an hour is listed and gets no reading for that hour.
"""

from __future__ import annotations

import math
import uuid
from datetime import UTC, datetime
from typing import Any, Dict, List, Optional

import pandas as pd
from sqlalchemy import insert, select
from sqlalchemy.orm import Session

from backend.app.models import BurnInReading, Component, Lot
from backend.app.services.lot_review import monitored_parameters
from data_engine.tabular import CANONICAL_UNIT, read_lots
from ml_engine.verdict_engine import ScreeningVerdictEngine

LATER_HOURS = (96, 168)
SAME = 1e-6
# A 96 h or 168 h median this far from the lot's own 24 h median means a wrong unit, not ageing.
UNIT_RATIO = 20.0


class ReadingsError(ValueError):
    """The file cannot be used for this lot; nothing was stored."""


def _table(lot: Lot, csv: Any, units: Optional[Dict[str, str]]):
    lots, _unassigned, sha256 = read_lots(csv, default_parameter=lot.test_parameter, unit_overrides=units, required_hours=())
    names = {lot.lot_number, (lot.source_detail or {}).get("lot_in_file")}
    mine = [e for e in lots if e.lot in names or e.lot is None]
    if not mine:
        raise ReadingsError(f"the file is for lot {', '.join(str(e.lot) for e in lots[:5])}, not {lot.lot_number}")
    if mine[0].table is None:
        raise ReadingsError(str(mine[0].error))
    return mine[0].table, sha256


def add_later_readings(session: Session, lot: Lot, csv: Any, filename: Optional[str],
                       units: Optional[Dict[str, str]] = None) -> Dict[str, Any]:
    table, sha256 = _table(lot, csv, units)
    params = monitored_parameters(session, lot.id)
    absent = [p for p in params if p not in table.params]
    if absent:
        raise ReadingsError(f"the lot is monitored on {', '.join(params)}; the file has no {', '.join(absent)}")
    df = table.df[table.df["interval_hours"].isin(LATER_HOURS)].copy()
    df = df[df[params].notna().any(axis=1)]
    if df.empty:
        raise ReadingsError("the file has no 96 h or 168 h readings")

    parts = dict(session.execute(select(Component.serial_number, Component.id).where(Component.lot_id == lot.id)).all())
    unknown = sorted(set(df["component_id"]) - set(parts))
    df = df[df["component_id"].isin(parts)]
    if df.empty:
        raise ReadingsError(f"none of the {len(unknown)} part IDs in the file belongs to lot {lot.lot_number}")

    stored = {(r.component_id, r.interval_hours): r for r in session.scalars(
        select(BurnInReading).join(Component, Component.id == BurnInReading.component_id).where(Component.lot_id == lot.id))}
    at24 = pd.DataFrame([{p: getattr(r, p) for p in params} for (_, h), r in stored.items() if h == 24]).median()
    for h, g in df.groupby("interval_hours"):
        for p in params:
            ratio = g[p].median() / at24[p] if at24[p] else float("nan")
            if math.isfinite(ratio) and not 1 / UNIT_RATIO <= ratio <= UNIT_RATIO:
                raise ReadingsError(f"{p} at {h} h is {ratio:.3g} times the lot's 24 h median. Check the unit; it was read "
                                    f"as {', '.join(table.units[p]['detected'])} and stored values are in {CANONICAL_UNIT[p]}")

    limits = ScreeningVerdictEngine.datasheet_limits()
    now = datetime.now(UTC)
    new: List[Dict[str, Any]] = []
    unchanged, filled = 0, 0
    incomplete: List[str] = []
    conflicts: List[str] = []
    breached = set()
    for r in df.to_dict("records"):
        cid, hour = parts[r["component_id"]], int(r["interval_hours"])
        values = {p: float(r[p]) for p in params if pd.notna(r[p])}
        if len(values) < len(params):
            incomplete.append(f"{r['component_id']} at {hour} h")
            continue
        old = stored.get((cid, hour))
        if old is None:
            new.append({"id": uuid.uuid4(), "component_id": cid, "interval_hours": hour, "recorded_at": now, **values})
        else:
            imputed = set(old.imputed_fields or [])
            if any(p not in imputed and not math.isclose(getattr(old, p), v, rel_tol=SAME) for p, v in values.items()):
                conflicts.append(f"{r['component_id']} at {hour} h")
                continue
            if not imputed:
                unchanged += 1
                continue
            for p in imputed & set(values):
                setattr(old, p, values[p])
            old.imputed_fields, old.recorded_at = None, now
            filled += 1
        if any(v > limits[p] for p, v in values.items()):
            breached.add(cid)
    if conflicts:
        raise ReadingsError(f"{len(conflicts)} reading(s) differ from the stored measurement, which is never overwritten: "
                            + ", ".join(conflicts[:5]) + ("…" if len(conflicts) > 5 else ""))
    for i in range(0, len(new), 5000):
        session.execute(insert(BurnInReading), new[i: i + 5000])
    if breached:
        for c in session.scalars(select(Component).where(Component.id.in_(breached))):
            c.is_datasheet_breached = True
    hours = sorted({int(h) for h in df["interval_hours"].unique()})
    entry = {"file": filename or "(pasted CSV)", "sha256": sha256, "hours": hours, "at": now.isoformat()}
    if new or filled:
        detail = dict(lot.source_detail or {})
        lot.source_detail = {**detail, "later_readings": [*detail.get("later_readings", []), entry]}
    session.flush()
    return {**entry, "added": len(new) + filled, "unchanged": unchanged,
            "unknown_parts": unknown[:50], "n_unknown_parts": len(unknown),
            "incomplete": incomplete[:50], "n_incomplete": len(incomplete),
            "issues": [i for i in table.issues if i.get("severity") == "error"][:50]}
