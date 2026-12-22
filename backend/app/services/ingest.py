"""
CSV ingest: validation of burn-in readings for a new (unlabelled) lot.

Parsing is done by data_engine/tabular.py, the same reader judge mode uses. It accepts:
  * wide, long and tidy layouts;
  * case-insensitive and fuzzy header aliases (Iddq_0h, I_0, T0, "leakage (nA) @ 24 h", ...);
  * units nA/uA/mA/A and ps/ns/us, converted to uA / mA / ns. A converted or implausible unit must be
    confirmed before the lot is stored;
  * a streamed parse (large files are never held as one string).

Lots: a file with several lots is parsed lot by lot (`IngestResult.lots`), because Module A, the safety slope
and the imputation medians are all relative to a part's own lot. Units, test conditions and duplicate part IDs are
also per lot. A lot without usable readings, or a row whose lot is unknown, is rejected and listed.

Rules (values are never zero-filled):
  * any subset of the three parameters is accepted if each present parameter has 0h and 24h columns;
    absent parameters are stored as NULL and screened by the same pipeline fitted without them
    (`parameters_used`, see services/screening_service.model_for_parameters);
  * rows with an empty part ID are rejected; repeated part IDs keep the first row, later rows are rejected;
  * non-numeric, negative or empty cells are treated as missing (listed with their file line);
  * a missing 0h/24h cell is imputed with the lot median of that column, the cell is recorded in
    `imputed_fields`, and the part is marked `insufficient_data` - it receives no Module A/B score
    and is sent to REVIEW. Imputed values are for display only and never enter a model or a metric;
  * a missing 96h/168h cell is imputed the same way (display only) unless all three parameters of
    that interval are missing, in which case no reading is stored for that interval.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

import numpy as np

from data_engine.tabular import Table, TableError, read_lots

PARAMETERS = ("leakage_current_ua", "iddq_ma", "propagation_delay_ns")
REQUIRED_INTERVALS = (0, 24)
OPTIONAL_INTERVALS = (96, 168)
# Below this many parts a lot's median and MAD say little about its members (with one part, z is always 0).
MIN_PARTS_PER_LOT = 10


def column(p: str, h: int) -> str:
    return f"{p}_{h}h"


REQUIRED_COLUMNS = [column(p, h) for h in REQUIRED_INTERVALS for p in PARAMETERS]


@dataclass
class Issue:
    row: int
    message: str
    severity: str  # "error" (row/cell rejected) | "warning" (value imputed, column ignored, unit check)
    part_id: Optional[str] = None
    column: Optional[str] = None

    def as_dict(self) -> Dict[str, Any]:
        return {k: v for k, v in self.__dict__.items() if v is not None}


@dataclass
class ParsedPart:
    part_id: str
    row: int
    # interval -> parameter -> value (None = missing)
    values: Dict[int, Dict[str, Optional[float]]]
    imputed: Dict[int, List[str]] = field(default_factory=dict)
    insufficient_data: bool = False


@dataclass
class IngestResult:
    ok: bool
    parts: List[ParsedPart]
    issues: List[Issue]
    rows_total: int = 0
    rows_rejected: int = 0
    duplicate_part_ids: int = 0
    non_numeric_cells: int = 0
    missing_cells: int = 0
    imputed_cells: int = 0
    missing_columns: List[str] = field(default_factory=list)
    conditions: Dict[str, Any] = field(default_factory=dict)  # lot-level test conditions found in the file
    layout: Optional[str] = None
    column_map: List[Dict[str, Any]] = field(default_factory=list)
    units: Dict[str, Any] = field(default_factory=dict)
    needs_unit_confirmation: bool = False
    sha256: str = ""
    n_lots_in_file: int = 0
    parameters_used: List[str] = field(default_factory=list)
    lot_name: Optional[str] = None  # the lot's name in the file
    lots: List[IngestResult] = field(default_factory=list)  # one result per lot; empty for a single-lot file

    @property
    def by_lot(self) -> List[IngestResult]:
        return self.lots or [self]

    @property
    def insufficient_data_parts(self) -> int:
        return sum(1 for p in self.parts if p.insufficient_data)

    def summary(self) -> Dict[str, Any]:
        return {
            "ok": self.ok,
            "rows_total": self.rows_total,
            "parts_accepted": len(self.parts),
            "rows_rejected": self.rows_rejected,
            "duplicate_part_ids": self.duplicate_part_ids,
            "non_numeric_cells": self.non_numeric_cells,
            "missing_cells": self.missing_cells,
            "imputed_cells": self.imputed_cells,
            "insufficient_data_parts": self.insufficient_data_parts,
            "missing_columns": self.missing_columns,
            "conditions_in_file": self.conditions,
            "layout": self.layout,
            "column_map": self.column_map,
            "units": self.units,
            "needs_unit_confirmation": self.needs_unit_confirmation,
            "sha256": self.sha256,
            "n_lots_in_file": self.n_lots_in_file,
            "parameters_used": self.parameters_used,
            "lots": [{"lot": r.lot_name, "parts_accepted": len(r.parts), "rows_rejected": r.rows_rejected,
                      "insufficient_data_parts": r.insufficient_data_parts, "parameters_used": r.parameters_used,
                      "conditions_in_file": r.conditions, "units": r.units} for r in self.lots],
            "issues": [i.as_dict() for i in self.issues[:1000]],
            "issues_truncated": max(0, len(self.issues) - 1000),
        }


def _missing_required(column_map: List[Dict[str, Any]], present_params: List[str]) -> List[str]:
    mapped = {(c.get("param"), c.get("hour")) for c in column_map if c.get("role") == "reading"}
    long_params = {c.get("param") for c in column_map if c.get("role") == "reading" and c.get("hour") is None}
    return [column(p, h) for h in REQUIRED_INTERVALS for p in PARAMETERS
            if (p, h) not in mapped and not (p in long_params and p in present_params)]


def parse_csv(source, test_parameter: Optional[str] = None, units: Optional[Dict[str, str]] = None) -> IngestResult:
    """`source`: CSV text or a text stream. `units`: {parameter: unit} overrides for the file's units."""
    try:
        lots, unassigned, sha256 = read_lots(source, default_parameter=test_parameter, unit_overrides=units)
    except TableError as exc:
        missing = _missing_required(exc.column_map, []) if exc.column_map else []
        return IngestResult(ok=False, parts=[], issues=[Issue(1, str(exc), "error")], missing_columns=missing,
                            column_map=exc.column_map)
    except ValueError as exc:  # e.g. an unknown test_parameter
        return IngestResult(ok=False, parts=[], issues=[Issue(1, str(exc), "error")])

    usable = [_lot_result(e.table, e.lot, sha256) for e in lots if e.table is not None]
    if len(lots) == 1 and not unassigned:
        return usable[0]
    res = _merge(usable, sha256)
    for e in lots:
        if e.error is not None:
            res.issues.append(Issue(e.first_line, f"Lot {e.lot} rejected ({e.n_rows} rows): {e.error}", "error"))
            res.rows_total += e.n_rows
            res.rows_rejected += e.n_rows
    for line, pid in unassigned:
        res.issues.append(Issue(line, "empty lot cell and the part's lot is unknown; row rejected", "error", pid or None))
    res.rows_total += len(unassigned)
    res.rows_rejected += len(unassigned)
    res.n_lots_in_file = len(lots)
    res.issues.sort(key=lambda i: (i.row, i.severity != "error"))
    return res


def _merge(results: List[IngestResult], sha256: str) -> IngestResult:
    """File-level totals over the per-lot results (kept in `.lots`)."""
    out = IngestResult(ok=True, parts=[p for r in results for p in r.parts], issues=[], sha256=sha256,
                       layout=results[0].layout, column_map=results[0].column_map, lots=results,
                       needs_unit_confirmation=any(r.needs_unit_confirmation for r in results),
                       parameters_used=[p for p in PARAMETERS if any(p in r.parameters_used for r in results)])
    for f in ("rows_total", "rows_rejected", "duplicate_part_ids", "non_numeric_cells", "missing_cells", "imputed_cells"):
        setattr(out, f, sum(getattr(r, f) for r in results))
    # Row 1 issues describe the file or a whole lot: listed once if every lot has them, else with the lot's name.
    in_lots: Dict[str, int] = {}
    for r in results:
        for m in {i.message for i in r.issues if i.row == 1}:
            in_lots[m] = in_lots.get(m, 0) + 1
    listed = set()
    for r in results:
        for i in r.issues:
            if i.row != 1:
                out.issues.append(i)
            elif in_lots[i.message] < len(results) or len(results) == 1:
                out.issues.append(Issue(1, f"Lot {r.lot_name}: {i.message}", i.severity, i.part_id, i.column))
            elif i.message not in listed:
                listed.add(i.message)
                out.issues.append(i)
    for r in results:
        for p, u in r.units.items():
            m = out.units.setdefault(p, {**u, "detected": {}, "converted": False, "implausible": False,
                                         # a median over different lots would describe none of them (see lots[].units)
                                         "median_0h_canonical": u["median_0h_canonical"] if len(results) == 1 else None})
            m["detected"].update(u["detected"])
            m["converted"] |= u["converted"]
            m["implausible"] |= u["implausible"]
    return out


def _lot_result(t: Table, lot_name: Optional[str], sha256: str) -> IngestResult:
    res = IngestResult(ok=True, parts=[], issues=[Issue(**i) for i in t.issues], rows_total=t.rows_total,
                       rows_rejected=t.rows_rejected, duplicate_part_ids=t.duplicate_part_ids,
                       non_numeric_cells=t.non_numeric_cells, missing_cells=t.missing_cells,
                       conditions=t.conditions, layout=t.layout, column_map=t.column_map,
                       units=t.units, needs_unit_confirmation=t.needs_unit_confirmation, sha256=sha256,
                       n_lots_in_file=1, parameters_used=list(t.params), lot_name=lot_name)
    params = list(t.params)
    if len(params) < len(PARAMETERS):
        res.issues.insert(0, Issue(1, f"Parameters used: {', '.join(params)}. The others are absent; the lot is screened "
                                      "by the same pipeline fitted on the training lots without them.", "warning"))

    if t.n_parts < MIN_PARTS_PER_LOT:
        res.issues.insert(0, Issue(1, f"Only {t.n_parts} part(s) in the lot: lot-relative statistics are unreliable below "
                                      f"{MIN_PARTS_PER_LOT} parts, so outliers can be missed.", "warning"))
    df = t.df
    order = sorted(df["component_id"].unique(), key=lambda c: t.part_rows.get(str(c), 0))
    by_part = {cid: g for cid, g in df.groupby("component_id", sort=False)}
    intervals_present = set(df["interval_hours"].unique())
    for cid in order:
        g = by_part[cid].set_index("interval_hours")
        values: Dict[int, Dict[str, Optional[float]]] = {}
        for h in (*REQUIRED_INTERVALS, *OPTIONAL_INTERVALS):
            if h not in intervals_present:
                continue
            values[h] = {p: (None if p not in params or h not in g.index or not np.isfinite(g.at[h, p])
                             else float(g.at[h, p])) for p in PARAMETERS}
        res.parts.append(ParsedPart(part_id=str(cid), row=t.part_rows.get(str(cid), 0), values=values))

    # Impute missing cells with the lot median of that column (display only), never with 0.
    for h in (*REQUIRED_INTERVALS, *OPTIONAL_INTERVALS):
        if h not in intervals_present:
            continue
        for p in params:
            observed = [pp.values[h][p] for pp in res.parts if pp.values[h][p] is not None]
            med = float(np.median(observed)) if observed else None
            for pp in res.parts:
                if pp.values[h][p] is not None:
                    continue
                if h in OPTIONAL_INTERVALS and all(pp.values[h][q] is None for q in params):
                    continue  # whole interval absent: store no reading
                if med is None:
                    continue
                pp.values[h][p] = med
                pp.imputed.setdefault(h, []).append(p)
                res.imputed_cells += 1
                if h in REQUIRED_INTERVALS:
                    pp.insufficient_data = True
                res.issues.append(Issue(pp.row, f"Missing {column(p, h)} imputed with lot median {med:.4g} "
                                                f"(display only)", "warning", pp.part_id, column(p, h)))
    for pp in res.parts:
        if any(pp.values.get(h, {}).get(p) is None for h in REQUIRED_INTERVALS for p in params):
            pp.insufficient_data = True
    res.issues.sort(key=lambda i: (i.row, i.severity != "error"))
    return res
