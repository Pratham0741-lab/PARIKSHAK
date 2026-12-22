"""append-only hash-chained audit log; inspector roles; second signature on reviews; lot decisions

Revision ID: a1c0f0010009
Revises: a1c0f0010008
Create Date: 2026-12-22 21:00:00

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "a1c0f0010009"
down_revision: Union[str, Sequence[str], None] = "a1c0f0010008"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

# The hash covers every stored column plus the previous row's hash. A JSON array keeps the fields apart, so
# text cannot be moved from one column to the next without changing the hash.
HASH_FN = """
CREATE FUNCTION audit_event_hash(e audit_events) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT encode(sha256(convert_to(jsonb_build_array(
    e.prev_hash, e.seq, e.id, to_char(e.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'),
    e.category, e.actor, e.action, e.details, e.lot_id, e.component_id, e.payload)::text, 'UTF8')), 'hex')
$$
"""
CHAIN_FN = """
CREATE FUNCTION audit_events_chain() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE last_seq bigint; last_hash text;
BEGIN
  PERFORM pg_advisory_xact_lock(26170);  -- one writer at a time, so the chain cannot fork
  SELECT seq, hash INTO last_seq, last_hash FROM audit_events ORDER BY seq DESC LIMIT 1;
  NEW.seq := COALESCE(last_seq, 0) + 1;
  NEW.prev_hash := COALESCE(last_hash, repeat('0', 64));
  NEW.hash := audit_event_hash(NEW);
  RETURN NEW;
END $$
"""
REFUSE_FN = """
CREATE FUNCTION audit_events_refuse() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_events is append-only: % is refused', TG_OP;
END $$
"""


def upgrade() -> None:
    # A deleted lot must not take its audit rows with it: the IDs stay as plain values.
    op.drop_constraint("audit_events_lot_id_fkey", "audit_events", type_="foreignkey")
    op.drop_constraint("audit_events_component_id_fkey", "audit_events", type_="foreignkey")
    op.add_column("audit_events", sa.Column("seq", sa.BigInteger(), nullable=True))
    op.add_column("audit_events", sa.Column("prev_hash", sa.String(64), nullable=True))
    op.add_column("audit_events", sa.Column("hash", sa.String(64), nullable=True))
    op.execute(HASH_FN)
    # Existing rows are chained in the order they were written. Their earlier history cannot be proven.
    op.execute("""
        DO $$
        DECLARE r uuid; n bigint := 0; prev text := repeat('0', 64);
        BEGIN
          FOR r IN SELECT id FROM audit_events ORDER BY created_at, id LOOP
            n := n + 1;
            UPDATE audit_events SET seq = n, prev_hash = prev WHERE id = r;
            UPDATE audit_events e SET hash = audit_event_hash(e) WHERE id = r RETURNING hash INTO prev;
          END LOOP;
        END $$
    """)
    for c in ("seq", "prev_hash", "hash"):
        op.alter_column("audit_events", c, nullable=False)
    op.create_index("uq_audit_events_seq", "audit_events", ["seq"], unique=True)
    op.execute(CHAIN_FN)
    op.execute(REFUSE_FN)
    op.execute("CREATE TRIGGER audit_events_chain BEFORE INSERT ON audit_events "
               "FOR EACH ROW EXECUTE FUNCTION audit_events_chain()")
    op.execute("CREATE TRIGGER audit_events_no_change BEFORE UPDATE OR DELETE ON audit_events "
               "FOR EACH ROW EXECUTE FUNCTION audit_events_refuse()")
    op.execute("CREATE TRIGGER audit_events_no_truncate BEFORE TRUNCATE ON audit_events "
               "FOR EACH STATEMENT EXECUTE FUNCTION audit_events_refuse()")

    op.add_column("inspector_accounts", sa.Column("role", sa.String(16), nullable=False, server_default="inspector"))
    op.execute("UPDATE inspector_accounts SET role = 'lead'")  # nobody loses a right they had

    op.add_column("inspector_reviews", sa.Column("state", sa.String(16), nullable=False, server_default="FINAL"))
    op.add_column("inspector_reviews", sa.Column("countersigns", postgresql.UUID(as_uuid=True),
                                                 sa.ForeignKey("inspector_reviews.id", ondelete="CASCADE"), nullable=True))

    op.create_table(
        "lot_decisions",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("lot_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("lots.id", ondelete="CASCADE"), nullable=False),
        sa.Column("outcome", sa.String(16), nullable=False),
        sa.Column("decided_by", sa.String(64), nullable=False),
        sa.Column("verified", sa.Boolean(), nullable=False),
        sa.Column("notes", sa.Text(), nullable=False),
        sa.Column("facts", postgresql.JSONB(), nullable=False),
        sa.Column("decided_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.CheckConstraint("outcome IN ('ACCEPTED', 'HELD', 'REJECTED')", name="chk_lot_decision_outcome"),
    )
    op.create_index("ix_lot_decisions_lot_date", "lot_decisions", ["lot_id", "decided_at"])


def downgrade() -> None:
    op.drop_table("lot_decisions")
    op.drop_column("inspector_reviews", "countersigns")
    op.drop_column("inspector_reviews", "state")
    op.drop_column("inspector_accounts", "role")
    for t in ("audit_events_no_truncate", "audit_events_no_change", "audit_events_chain"):
        op.execute(f"DROP TRIGGER {t} ON audit_events")
    op.execute("DROP FUNCTION audit_events_refuse()")
    op.execute("DROP FUNCTION audit_events_chain()")
    op.execute("DROP FUNCTION audit_event_hash(audit_events)")
    op.drop_index("uq_audit_events_seq", table_name="audit_events")
    for c in ("hash", "prev_hash", "seq"):
        op.drop_column("audit_events", c)
    # NOT VALID: rows of lots deleted meanwhile are kept.
    op.execute("ALTER TABLE audit_events ADD CONSTRAINT audit_events_lot_id_fkey "
               "FOREIGN KEY (lot_id) REFERENCES lots(id) ON DELETE CASCADE NOT VALID")
    op.execute("ALTER TABLE audit_events ADD CONSTRAINT audit_events_component_id_fkey "
               "FOREIGN KEY (component_id) REFERENCES components(id) ON DELETE CASCADE NOT VALID")
