"""places_usage_daily

Revision ID: 0012_places_usage_daily
Revises: 0011_google_place_id_non_unique
Create Date: 2026-12-02

Daily counter of billable Google API calls per SKU and place id (place ids may be
stored indefinitely under Google's terms). RLS enabled per STANDARDS.md / app.db.rls.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op
from app.db.rls import enable_rls_sql

revision: str = "0012_places_usage_daily"
down_revision: str | None = "0011_google_place_id_non_unique"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "places_usage_daily",
        sa.Column("day", sa.Date(), nullable=False),
        sa.Column("sku", sa.String(), nullable=False),
        sa.Column("place_id", sa.String(), server_default=sa.text("''"), nullable=False),
        sa.Column("count", sa.Integer(), nullable=False),
        sa.PrimaryKeyConstraint("day", "sku", "place_id"),
    )
    op.execute(enable_rls_sql("places_usage_daily"))


def downgrade() -> None:
    op.drop_table("places_usage_daily")
