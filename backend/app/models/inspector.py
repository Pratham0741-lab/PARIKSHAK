"""
Inspector accounts and sign-in sessions.

Accounts are created by an administrator with `python scripts/inspectors.py add <badge>`. Only a salted scrypt hash
of the PIN and a SHA-256 of each session token are stored, never the PIN or the token.
"""

from __future__ import annotations

from datetime import datetime
from typing import Optional

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, String, func
from sqlalchemy.orm import Mapped, mapped_column

from backend.app.models.base import Base


class InspectorAccount(Base):
    __tablename__ = "inspector_accounts"

    badge_id: Mapped[str] = mapped_column(String(64), primary_key=True, doc="Badge ID, upper case")
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    pin_hash: Mapped[str] = mapped_column(String(256), nullable=False, doc="scrypt$n$r$p$salt$hash (hex)")
    role: Mapped[str] = mapped_column(String(16), nullable=False, default="inspector", server_default="inspector",
                                      doc="inspector | lead (backend/app/core/auth.py)")
    active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default="true")
    failed_attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    locked_until: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class InspectorSession(Base):
    __tablename__ = "inspector_sessions"

    token_sha256: Mapped[str] = mapped_column(String(64), primary_key=True)
    badge_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("inspector_accounts.badge_id", ondelete="CASCADE"), nullable=False, index=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
