"""search_events

Revision ID: 0013_search_events
Revises: 0012_places_usage_daily
Create Date: 2026-12-05

Anonymous, hour-truncated log of ``POST /v1/search`` (page 1 only). No profile,
coordinates, query text, User-Agent, IP or session id is stored. RLS enabled per
STANDARDS.md / app.db.rls. Retention (12 months) is enforced by
``kashroot purge-search-events``, which must be scheduled.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op
from app.db.rls import enable_rls_sql

revision: str = "0013_search_events"
down_revision: str | None = "0012_places_usage_daily"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "search_events",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            server_default=sa.text("gen_random_uuid()"),
            nullable=False,
        ),
        sa.Column("searched_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("city_slug", sa.String(), nullable=True),
        sa.Column("city_source", sa.String(), nullable=False),
        sa.Column("had_query", sa.Boolean(), nullable=False),
        sa.Column("total_results", sa.Integer(), nullable=False),
        sa.Column("match_count", sa.Integer(), nullable=False),
        sa.Column("unknown_count", sa.Integer(), nullable=False),
        sa.Column("no_match_count", sa.Integer(), nullable=False),
        sa.Column("device_type", sa.String(), nullable=False),
        sa.Column("os_family", sa.String(), nullable=False),
        sa.Column("client", sa.String(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.CheckConstraint(
            "city_source IN ('explicit', 'from_center', 'none')",
            name="ck_search_events_city_source",
        ),
        sa.CheckConstraint(
            "device_type IN ('mobile', 'tablet', 'desktop', 'unknown')",
            name="ck_search_events_device_type",
        ),
        sa.CheckConstraint(
            "os_family IN ('ios', 'android', 'windows', 'macos', 'linux', 'other')",
            name="ck_search_events_os_family",
        ),
        sa.CheckConstraint("client IN ('web', 'app', 'unknown')", name="ck_search_events_client"),
    )
    op.create_index("ix_search_events_searched_at", "search_events", ["searched_at"])
    op.create_index(
        "ix_search_events_city_slug_searched_at", "search_events", ["city_slug", "searched_at"]
    )
    op.execute(enable_rls_sql("search_events"))


def downgrade() -> None:
    op.drop_table("search_events")
