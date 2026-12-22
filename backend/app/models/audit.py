"""
AuditEvent: append-only audit log (ingest, screening runs, inspector decisions).

The database numbers and chains the rows: a trigger fills `seq`, `prev_hash` and `hash` on insert, and further
triggers refuse UPDATE, DELETE and TRUNCATE (migration a1c0f0010009). `lot_id` and `component_id` are plain values
without a foreign key, so the rows of a deleted lot stay.
"""

import uuid
from datetime import datetime
from typing import Any, Dict, Optional

from sqlalchemy import BigInteger, DateTime, FetchedValue, String, Text, func
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from backend.app.models.base import Base


class AuditEvent(Base):
    __tablename__ = "audit_events"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False, index=True)
    category: Mapped[str] = mapped_column(String(16), nullable=False, doc="INGEST | MODEL | DECISION | SYSTEM")
    actor: Mapped[str] = mapped_column(String(64), nullable=False)
    action: Mapped[str] = mapped_column(String(128), nullable=False)
    details: Mapped[str] = mapped_column(Text, nullable=False)
    lot_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUID(as_uuid=True), nullable=True, index=True)
    component_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUID(as_uuid=True), nullable=True, index=True)
    payload: Mapped[Optional[Dict[str, Any]]] = mapped_column(JSONB, nullable=True)
    seq: Mapped[int] = mapped_column(BigInteger, nullable=False, unique=True, server_default=FetchedValue())
    prev_hash: Mapped[str] = mapped_column(String(64), nullable=False, server_default=FetchedValue())
    hash: Mapped[str] = mapped_column(String(64), nullable=False, server_default=FetchedValue())
