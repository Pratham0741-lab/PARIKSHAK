#!/usr/bin/env python3
"""
Uploads the CSV files a test system writes into a folder. Needs only Python's standard library, so it can run on the
test system's own computer.

    python scripts/watch_folder.py D:/burn_in_out --url http://localhost:8000/api/v1
    python scripts/watch_folder.py D:/burn_in_out --url https://parikshak.local/api/v1 --badge ISRO-412 --ca-file certs/server.crt

File names say what a file is:
    LOT-7.csv         the 0 h and 24 h readings of a new lot, stored as LOT-7 and screened
                      (a file with several lots keeps the lot names in the file)
    LOT-7_96h.csv     later readings, added to the stored lot LOT-7
    LOT-7_168h.csv

A file is read once its size has stopped changing. It then moves to done/, or to failed/ next to a .error.txt that says
why. If the server cannot be reached, the file stays and is tried again. With --badge the script asks for the PIN once;
a service can pass it in the environment variable PARIKSHAK_PIN. It is never accepted as an argument.
"""

from __future__ import annotations

import argparse
import getpass
import json
import os
import re
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

LATER = re.compile(r"^(?P<lot>.+)_(?P<hour>96|168)h$", re.IGNORECASE)


class Refused(Exception):
    """The server read the file and will not take it: retrying cannot help."""


class Unavailable(Exception):
    """No usable answer: the file is tried again later."""


class Client:
    def __init__(self, url: str, badge: Optional[str], pin: Optional[str], ca_file: Optional[str] = None):
        self.url, self.badge, self.pin, self.token = url.rstrip("/"), badge, pin, None
        self.context = ssl.create_default_context(cafile=ca_file) if self.url.startswith("https://") else None

    def _send(self, method: str, path: str, body: Optional[bytes], content_type: str) -> Tuple[int, Any]:
        headers = {"Content-Type": content_type}
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        req = urllib.request.Request(self.url + path, data=body, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=300, context=self.context) as r:
                status, raw = r.status, r.read()
        except urllib.error.HTTPError as exc:
            status, raw = exc.code, exc.read()
        except (urllib.error.URLError, OSError) as exc:
            raise Unavailable(str(exc)) from exc
        try:
            return status, json.loads(raw) if raw else None
        except ValueError:
            return status, raw.decode("utf-8", "replace")[:500]

    def sign_in(self) -> None:
        status, data = self._send("POST", "/auth/login", json.dumps({"badge_id": self.badge, "pin": self.pin}).encode(),
                                  "application/json")
        if status == 401:
            raise SystemExit("The badge or the PIN is wrong.")  # retrying would lock the account
        if status != 200:
            raise Unavailable(f"sign-in: {_reason(data)}")
        self.token = data["token"]

    def call(self, method: str, path: str, body: Optional[bytes] = None, content_type: str = "application/json") -> Any:
        status, data = self._send(method, path, body, content_type)
        if status == 401:
            if not self.badge:
                raise SystemExit("The server needs a sign-in: start this script with --badge.")
            self.sign_in()
            status, data = self._send(method, path, body, content_type)
        if status >= 500 or status in (401, 429):
            raise Unavailable(f"HTTP {status}: {_reason(data)}")
        if status >= 400:
            raise Refused(_reason(data))
        return data


def _reason(data: Any) -> str:
    detail = data.get("detail", data) if isinstance(data, dict) else data
    if isinstance(detail, dict):
        if detail.get("message"):
            return f"{detail['message']}: {json.dumps(detail.get('units'))}"
        errors = [f"line {i['row']}: {i['message']}" for i in detail.get("issues", []) if i.get("severity") == "error"]
        return "; ".join(errors[:20]) or json.dumps(detail)[:500]
    return str(detail)


def upload(client: Client, path: Path) -> str:
    """Uploads one file and returns a line for the log."""
    later = LATER.match(path.stem)
    if later:
        lot = next((x for x in client.call("GET", "/lots") if x["lot_number"] == later["lot"]), None)
        if lot is None:
            raise Refused(f"there is no stored lot {later['lot']}; upload {later['lot']}.csv first")
        body = json.dumps({"csv": path.read_text(encoding="utf-8-sig"), "filename": path.name, "actor": "folder upload"})
        r = client.call("POST", f"/lots/{lot['id']}/readings", body.encode("utf-8"))
        failed = len(r["lot"]["state"]["final_failures"])
        return f"{later['lot']}: {r['readings']['added']} readings added, {failed} part(s) to decide after the 168 h check"
    data = path.read_bytes()
    query = {"filename": path.name, "actor": "folder upload"}
    seen = client.call("POST", "/ingest/stream?" + urllib.parse.urlencode({**query, "validate_only": "true"}), data, "text/csv")
    if seen["validation"]["n_lots_in_file"] <= 1:
        query["lot_number"] = path.stem
    r = client.call("POST", "/ingest/stream?" + urllib.parse.urlencode(query), data, "text/csv")
    return "; ".join(f"{x['lot_number']}: {x['parts_accepted']} parts, {x['screening']['verdicts'].get('REJECT', 0)} to reject, "
                     f"{x['screening']['verdicts'].get('REVIEW', 0)} to check" for x in r["lots"])


def _move(path: Path, folder: Path) -> Path:
    folder.mkdir(exist_ok=True)
    target, n = folder / path.name, 1
    while target.exists():
        n += 1
        target = folder / f"{path.stem} ({n}){path.suffix}"
    return path.replace(target)


def scan(client: Client, folder: Path, seen: Dict[str, Tuple[int, int]]) -> Dict[str, Tuple[int, int]]:
    """One pass. `seen` = {file name: (size, mtime)} of the last pass; a file is uploaded once it has not changed since."""
    now: Dict[str, Tuple[int, int]] = {}
    # Lots before their later readings, so both can arrive together.
    for path in sorted(folder.glob("*.csv"), key=lambda p: (bool(LATER.match(p.stem)), p.name)):
        stat = path.stat()
        state = (stat.st_size, stat.st_mtime_ns)
        if seen.get(path.name) != state or not stat.st_size:
            now[path.name] = state
            continue
        try:
            print(f"{path.name}: {upload(client, path)}", flush=True)
            _move(path, folder / "done")
        except (Refused, UnicodeDecodeError) as exc:
            moved = _move(path, folder / "failed")
            moved.with_name(moved.name + ".error.txt").write_text(f"{exc}\n", encoding="utf-8")
            print(f"{path.name}: not stored: {exc}", file=sys.stderr, flush=True)
        except Unavailable as exc:
            now[path.name] = state
            print(f"{path.name}: will be tried again: {exc}", file=sys.stderr, flush=True)
    return now


def main(argv: Optional[list[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("folder", type=Path)
    ap.add_argument("--url", default="http://localhost:8000/api/v1")
    ap.add_argument("--badge", help="needed once inspector accounts exist")
    ap.add_argument("--ca-file", help="certificate to trust, for a server with its own certificate")
    ap.add_argument("--every", type=float, default=10.0, help="seconds between two looks at the folder (default 10)")
    ap.add_argument("--once", action="store_true", help="handle the files that are there now, then stop")
    args = ap.parse_args(argv)
    if not args.folder.is_dir():
        print(f"{args.folder} is not a folder.", file=sys.stderr)
        return 1
    pin = None
    if args.badge:
        pin = os.environ.get("PARIKSHAK_PIN") or getpass.getpass(f"PIN for {args.badge}: ")
    client = Client(args.url, args.badge, pin, args.ca_file)
    print(f"Watching {args.folder.resolve()} for CSV files. Stop with Ctrl+C.", flush=True)
    seen: Dict[str, Tuple[int, int]] = {}
    try:
        while True:
            seen = scan(client, args.folder, seen)
            if args.once:
                time.sleep(min(args.every, 2.0))
                return 1 if scan(client, args.folder, seen) else 0
            time.sleep(args.every)
    except KeyboardInterrupt:
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
