"""
Inspector sign-in: PIN hashing, sessions and the FastAPI dependency that guards every write.

While no active inspector account exists, the system is in open mode: the inspector ID on a decision is whatever was
typed, and it is stored as unverified. As soon as one account exists, decisions, ingest, judge-mode training and
model import need a signed-in inspector, and the identity comes from the session, never from the request body.

Roles: an inspector uploads lots and decides on parts. A lead can also decide on a whole lot, delete a lot uploaded by
mistake, and replace the judge-mode model. With ACCESS_MODE=locked, reading needs a session too and open mode does not
exist: until an administrator creates the first account, nobody gets in.
"""

from __future__ import annotations

import hashlib
import hmac
import secrets
from datetime import UTC, datetime, timedelta
from typing import Optional

from fastapi import Depends, Header, HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.core.config import settings
from backend.app.core.database import get_async_db
from backend.app.models.inspector import InspectorAccount, InspectorSession

SCRYPT_N, SCRYPT_R, SCRYPT_P = 2 ** 14, 8, 1
INSPECTOR, LEAD = "inspector", "lead"
ROLES = (INSPECTOR, LEAD)
MIN_PIN_LENGTH = 6
MAX_FAILED_ATTEMPTS = 5
LOCK_SECONDS = 60


def normalise_badge(badge: str) -> str:
    return badge.strip().upper()


def _scrypt(pin: str, salt: bytes, n: int, r: int, p: int) -> bytes:
    return hashlib.scrypt(pin.encode("utf-8"), salt=salt, n=n, r=r, p=p, dklen=32)


def hash_pin(pin: str) -> str:
    if len(pin) < MIN_PIN_LENGTH:
        raise ValueError(f"the PIN must have at least {MIN_PIN_LENGTH} characters")
    salt = secrets.token_bytes(16)
    return f"scrypt${SCRYPT_N}${SCRYPT_R}${SCRYPT_P}${salt.hex()}${_scrypt(pin, salt, SCRYPT_N, SCRYPT_R, SCRYPT_P).hex()}"


def verify_pin(pin: str, stored: str) -> bool:
    _, n, r, p, salt, digest = stored.split("$")
    return hmac.compare_digest(_scrypt(pin, bytes.fromhex(salt), int(n), int(r), int(p)), bytes.fromhex(digest))


# Checked when the badge is unknown, so that a wrong badge takes as long as a wrong PIN.
_DUMMY_HASH = hash_pin(secrets.token_hex(8))


def token_digest(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def new_session(badge_id: str) -> tuple[str, InspectorSession]:
    token = secrets.token_urlsafe(32)
    expires = datetime.now(UTC) + timedelta(hours=settings.SESSION_HOURS)
    return token, InspectorSession(token_sha256=token_digest(token), badge_id=badge_id, expires_at=expires)


async def sign_in_required(db: AsyncSession) -> bool:
    """True as soon as one active inspector account exists, and always with ACCESS_MODE=locked."""
    if settings.ACCESS_MODE == "locked":
        return True
    n = (await db.execute(select(func.count()).select_from(InspectorAccount).where(InspectorAccount.active))).scalar()
    return bool(n)


def bearer_token(authorization: Optional[str]) -> Optional[str]:
    scheme, _, token = (authorization or "").partition(" ")
    return token.strip() if scheme.lower() == "bearer" and token.strip() else None


async def current_inspector(
    authorization: Optional[str] = Header(None), db: AsyncSession = Depends(get_async_db),
) -> Optional[InspectorAccount]:
    """The signed-in inspector, or None. Expired sessions and disabled accounts count as signed out."""
    token = bearer_token(authorization)
    if token is None:
        return None
    return (await db.execute(
        select(InspectorAccount)
        .join(InspectorSession, InspectorSession.badge_id == InspectorAccount.badge_id)
        .where(InspectorSession.token_sha256 == token_digest(token), InspectorSession.expires_at > func.now(),
               InspectorAccount.active)
    )).scalar_one_or_none()


async def require_inspector(
    inspector: Optional[InspectorAccount] = Depends(current_inspector), db: AsyncSession = Depends(get_async_db),
) -> Optional[InspectorAccount]:
    """Guard for every endpoint that writes: 401 when accounts exist and nobody is signed in; None in open mode."""
    if inspector is None and await sign_in_required(db):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="sign in with your badge and PIN to do this",
                            headers={"WWW-Authenticate": "Bearer"})
    return inspector


async def require_lead(inspector: Optional[InspectorAccount] = Depends(require_inspector)) -> Optional[InspectorAccount]:
    """Like require_inspector, and 403 for a signed-in inspector who is not a lead."""
    if inspector is not None and inspector.role != LEAD:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="only a lead inspector can do this")
    return inspector


async def require_reader(
    inspector: Optional[InspectorAccount] = Depends(current_inspector), db: AsyncSession = Depends(get_async_db),
) -> None:
    """Guard for every read: open by default, a session is needed with ACCESS_MODE=locked."""
    if settings.ACCESS_MODE == "locked":
        await require_inspector(inspector, db)


async def authenticate(db: AsyncSession, badge: str, pin: str) -> Optional[InspectorAccount]:
    """Checks badge + PIN. After MAX_FAILED_ATTEMPTS wrong PINs the account waits LOCK_SECONDS."""
    from starlette.concurrency import run_in_threadpool

    account = (await db.execute(
        select(InspectorAccount).where(InspectorAccount.badge_id == normalise_badge(badge)).with_for_update()
    )).scalar_one_or_none()
    now = datetime.now(UTC)
    if account is not None and account.locked_until is not None and account.locked_until > now:
        raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                            detail=f"too many wrong PINs; try again in {int((account.locked_until - now).total_seconds()) + 1} s")
    ok = await run_in_threadpool(verify_pin, pin, account.pin_hash if account is not None else _DUMMY_HASH)
    if account is None or not account.active:
        return None
    if ok:
        account.failed_attempts, account.locked_until = 0, None
        return account
    account.failed_attempts += 1
    if account.failed_attempts >= MAX_FAILED_ATTEMPTS:
        account.failed_attempts, account.locked_until = 0, now + timedelta(seconds=LOCK_SECONDS)
    await db.commit()
    return None
