#!/usr/bin/env python3
"""
Inspector accounts for sign-in (backend/app/core/auth.py).

    python scripts/inspectors.py add ISRO-412 --name "A. Rao"     # asks for the PIN; the first account turns sign-in on
    python scripts/inspectors.py add ISRO-500 --name "B. Iyer" --role lead
    python scripts/inspectors.py list
    python scripts/inspectors.py set-role ISRO-412 lead
    python scripts/inspectors.py set-pin ISRO-412
    python scripts/inspectors.py disable ISRO-412                 # also ends that inspector's sessions
    python scripts/inspectors.py enable ISRO-412

Roles: an `inspector` uploads lots and decides on parts. A `lead` can also accept or reject a whole lot, delete a lot
uploaded by mistake and replace the judge-mode model. The first account is always a lead.

In the containers: docker compose exec burnin_backend python scripts/inspectors.py add ISRO-412 --name "A. Rao"
Scripts can pass the PIN on standard input with --pin-stdin. It is never accepted as an argument, because
arguments end up in the shell history.
"""

from __future__ import annotations

import argparse
import getpass
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from sqlalchemy import delete, func, select  # noqa: E402

from backend.app.core.auth import INSPECTOR, LEAD, MIN_PIN_LENGTH, ROLES, hash_pin, normalise_badge  # noqa: E402
from backend.app.core.database import SessionLocal  # noqa: E402
from backend.app.models import AuditEvent, InspectorAccount, InspectorSession  # noqa: E402


def read_pin(from_stdin: bool) -> str:
    if from_stdin:
        return sys.stdin.readline().rstrip("\r\n")
    pin = getpass.getpass(f"PIN (at least {MIN_PIN_LENGTH} characters): ")
    if getpass.getpass("Repeat the PIN: ") != pin:
        raise SystemExit("The two PINs are different. Nothing was changed.")
    return pin


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="command", required=True)
    sub.add_parser("list", help="show all accounts")
    for name in ("add", "set-pin", "set-role", "disable", "enable"):
        p = sub.add_parser(name)
        p.add_argument("badge")
        if name == "add":
            p.add_argument("--name", required=True, help="inspector's name, shown in the UI")
            p.add_argument("--role", choices=ROLES, default=INSPECTOR)
        if name == "set-role":
            p.add_argument("role", choices=ROLES)
        if name in ("add", "set-pin"):
            p.add_argument("--pin-stdin", action="store_true", help="read the PIN from standard input")
    args = ap.parse_args(argv)

    with SessionLocal() as s:
        if args.command == "list":
            rows = s.scalars(select(InspectorAccount).order_by(InspectorAccount.badge_id)).all()
            for a in rows:
                print(f"{a.badge_id}\t{a.name}\t{a.role}\t{'active' if a.active else 'disabled'}")
            if not any(a.active for a in rows):
                print("No active account: sign-in is off, and decisions are stored with a typed, unverified ID.")
            return 0

        badge = normalise_badge(args.badge)
        if not 2 <= len(badge) <= 64:
            print("A badge ID has 2 to 64 characters.", file=sys.stderr)
            return 1
        account = s.get(InspectorAccount, badge)
        role = getattr(args, "role", None)
        if (args.command == "add") != (account is None):
            print(f"{badge} {'already exists' if account else 'does not exist'}.", file=sys.stderr)
            return 1
        if args.command in ("add", "set-pin"):
            try:
                pin_hash = hash_pin(read_pin(args.pin_stdin))
            except ValueError as exc:
                print(f"Not saved: {exc}.", file=sys.stderr)
                return 1
        if args.command == "add":
            first = not s.scalar(select(func.count()).select_from(InspectorAccount).where(
                InspectorAccount.active, InspectorAccount.role == LEAD))
            role = LEAD if first else args.role  # someone must be able to decide on lots
            s.add(InspectorAccount(badge_id=badge, name=args.name.strip(), pin_hash=pin_hash, role=role))
        elif args.command == "set-pin":
            account.pin_hash, account.failed_attempts, account.locked_until = pin_hash, 0, None
        elif args.command == "set-role":
            account.role = args.role
        else:
            account.active = args.command == "enable"
        if args.command in ("set-pin", "disable"):  # old sessions must not outlive the change
            s.execute(delete(InspectorSession).where(InspectorSession.badge_id == badge))
        s.add(AuditEvent(category="SYSTEM", actor="administrator", action=f"Inspector account: {args.command}",
                         details=f"{badge} ({role})" if role else badge))
        s.commit()
        print(f"{badge}: {args.command} done." + (f" Role: {role}." if role else ""))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
