"""inspector accounts and sessions; inspector_reviews.verified

Revision ID: a1c0f0010008
Revises: a1c0f0010007
Create Date: 2026-12-22 17:00:00

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "a1c0f0010008"
down_revision: Union[str, Sequence[str], None] = "a1c0f0010007"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "inspector_accounts",
        sa.Column("badge_id", sa.String(64), primary_key=True),
        sa.Column("name", sa.String(128), nullable=False),
        sa.Column("pin_hash", sa.String(256), nullable=False),
        sa.Column("active", sa.Boolean(), nullable=False, server_default="true"),
        sa.Column("failed_attempts", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("locked_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_table(
        "inspector_sessions",
        sa.Column("token_sha256", sa.String(64), primary_key=True),
        sa.Column("badge_id", sa.String(64), sa.ForeignKey("inspector_accounts.badge_id", ondelete="CASCADE"), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_inspector_sessions_badge_id", "inspector_sessions", ["badge_id"])
    # Existing decisions were made with a self-declared ID, so they are not verified.
    op.add_column("inspector_reviews", sa.Column("verified", sa.Boolean(), nullable=False, server_default="false"))


def downgrade() -> None:
    op.drop_column("inspector_reviews", "verified")
    op.drop_table("inspector_sessions")
    op.drop_table("inspector_accounts")
