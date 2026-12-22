"""Inspector sign-in endpoints (backend/app/core/auth.py explains when sign-in is required)."""

from __future__ import annotations

from datetime import datetime
from typing import Optional

from fastapi import APIRouter, Depends, Header, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import delete, func
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.core.auth import (
    authenticate,
    bearer_token,
    current_inspector,
    new_session,
    sign_in_required,
    token_digest,
)
from backend.app.core.config import settings
from backend.app.core.database import get_async_db
from backend.app.models import AuditEvent, InspectorAccount, InspectorSession

router = APIRouter(prefix="/auth", tags=["Sign-in"])


class InspectorOut(BaseModel):
    badge_id: str
    name: str
    role: str


class AuthStatus(BaseModel):
    sign_in_required: bool = Field(..., description="True once an inspector account exists: writes then need a session")
    locked: bool = Field(False, description="True with ACCESS_MODE=locked: reading needs a session too")
    inspector: Optional[InspectorOut] = None


class LoginRequest(BaseModel):
    badge_id: str = Field(..., min_length=2, max_length=64)
    pin: str = Field(..., min_length=1, max_length=128)


class LoginResponse(BaseModel):
    token: str
    expires_at: datetime
    inspector: InspectorOut


@router.get("/status", response_model=AuthStatus, summary="Is sign-in required, and who is signed in")
async def auth_status(inspector: Optional[InspectorAccount] = Depends(current_inspector),
                      db: AsyncSession = Depends(get_async_db)) -> AuthStatus:
    who = InspectorOut(badge_id=inspector.badge_id, name=inspector.name, role=inspector.role) if inspector else None
    return AuthStatus(sign_in_required=await sign_in_required(db), locked=settings.ACCESS_MODE == "locked", inspector=who)


@router.post("/login", response_model=LoginResponse, summary="Sign in with badge and PIN")
async def login(req: LoginRequest, db: AsyncSession = Depends(get_async_db)) -> LoginResponse:
    account = await authenticate(db, req.badge_id, req.pin)
    if account is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="the badge or the PIN is wrong")
    who = InspectorOut(badge_id=account.badge_id, name=account.name, role=account.role)
    token, session = new_session(account.badge_id)
    expires = session.expires_at
    await db.execute(delete(InspectorSession).where(InspectorSession.expires_at <= func.now()))
    db.add(session)
    db.add(AuditEvent(category="SYSTEM", actor=who.badge_id, action="Signed in", details=f"{who.name} signed in"))
    await db.commit()
    return LoginResponse(token=token, expires_at=expires, inspector=who)


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT, response_model=None, summary="End the current session")
async def logout(authorization: Optional[str] = Header(None), db: AsyncSession = Depends(get_async_db)) -> None:
    token = bearer_token(authorization)
    if token:
        await db.execute(delete(InspectorSession).where(InspectorSession.token_sha256 == token_digest(token)))
        await db.commit()
