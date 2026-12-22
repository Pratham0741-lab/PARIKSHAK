"""LotDecision: the recorded outcome of a whole lot (accepted, held or rejected) with the facts it was based on."""

from __future__ import annotations

import enum
import uuid
from datetime import datetime
from typing import Any, Dict

from sqlalchemy import Boolean, DateTime, ForeignKey, Index, String, Text, func
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from backend.app.models.base import Base


class LotOutcome(str, enum.Enum):
    ACCEPTED = "ACCEPTED"
    HELD = "HELD"
    REJECTED = "REJECTED"


class LotDecision(Base):
    __tablename__ = "lot_decisions"
    __table_args__ = (Index("ix_lot_decisions_lot_date", "lot_id", "decided_at"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    lot_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("lots.id", ondelete="CASCADE"), nullable=False)
    outcome: Mapped[str] = mapped_column(String(16), nullable=False, doc="ACCEPTED | HELD | REJECTED")
    decided_by: Mapped[str] = mapped_column(String(64), nullable=False)
    verified: Mapped[bool] = mapped_column(Boolean, nullable=False, doc="True if the badge was signed in")
    notes: Mapped[str] = mapped_column(Text, nullable=False)
    facts: Mapped[Dict[str, Any]] = mapped_column(JSONB, nullable=False, doc="Counts the decision was based on")
    decided_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
