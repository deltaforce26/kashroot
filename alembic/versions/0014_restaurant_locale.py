"""restaurant locale (country, state, postal code, timezone) and restaurant_claim

Revision ID: 0014_restaurant_locale
Revises: 0013_search_events
Create Date: 2026-12-23

Prepares the schema for US (NY/NJ) listings beside Israel's:

* ``restaurant.country_code`` (``IL`` by default, so every existing row is Israel),
  ``state``, ``postal_code`` and ``timezone``. Existing ``IL`` rows are backfilled to
  ``Asia/Jerusalem``.
* ``certificate.source_url`` / ``source_date`` — internal traceability for a
  restaurant's own published claim, kept apart from ``verified_at``.
* ``restaurant_claim`` added to the ``certificate_source`` enum.

No table is created here, so no RLS statement is needed (STANDARDS.md /
``app.db.rls``) — RLS applies per table, and both tables already have it from 0008.

``ALTER TYPE … ADD VALUE`` is safe inside the migration transaction on PostgreSQL 12+
as long as the new value is not used in the same transaction, which it is not.
PostgreSQL cannot drop an enum value, so the downgrade rebuilds the type; it fails
(by design) while any certificate still carries ``restaurant_claim``.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0014_restaurant_locale"
down_revision: str | None = "0013_search_events"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

ISRAEL_COUNTRY_CODE = "IL"
ISRAEL_TIMEZONE = "Asia/Jerusalem"
PREVIOUS_CERTIFICATE_SOURCES = (
    "certifier_portal",
    "official_list",
    "moderator_verified",
    "owner_submitted",
    "field_verification",
)


def upgrade() -> None:
    """
    Add the locale columns, backfill Israeli timezones and extend certificate_source.

    Parameters:
        None

    Return:
        None
    """
    op.add_column(
        "restaurant",
        sa.Column(
            "country_code",
            sa.String(length=2),
            nullable=False,
            server_default=ISRAEL_COUNTRY_CODE,
        ),
    )
    op.add_column("restaurant", sa.Column("state", sa.String(length=40), nullable=True))
    op.add_column("restaurant", sa.Column("postal_code", sa.String(length=20), nullable=True))
    op.add_column("restaurant", sa.Column("timezone", sa.String(length=64), nullable=True))
    op.create_index("ix_restaurant_country_code", "restaurant", ["country_code"])
    op.create_index("ix_restaurant_state", "restaurant", ["state"])
    op.execute(
        sa.text(
            "UPDATE restaurant SET timezone = :tz WHERE country_code = :cc AND timezone IS NULL"
        ).bindparams(tz=ISRAEL_TIMEZONE, cc=ISRAEL_COUNTRY_CODE)
    )

    op.add_column("certificate", sa.Column("source_url", sa.Text(), nullable=True))
    op.add_column("certificate", sa.Column("source_date", sa.Date(), nullable=True))

    op.execute("ALTER TYPE certificate_source ADD VALUE IF NOT EXISTS 'restaurant_claim'")


def downgrade() -> None:
    """
    Remove the locale columns and rebuild certificate_source without restaurant_claim.

    Parameters:
        None

    Return:
        None
    """
    values = ", ".join(f"'{value}'" for value in PREVIOUS_CERTIFICATE_SOURCES)
    op.execute("ALTER TYPE certificate_source RENAME TO certificate_source_old")
    op.execute(f"CREATE TYPE certificate_source AS ENUM ({values})")
    op.execute(
        "ALTER TABLE certificate ALTER COLUMN source TYPE certificate_source "
        "USING source::text::certificate_source"
    )
    op.execute("DROP TYPE certificate_source_old")

    op.drop_column("certificate", "source_date")
    op.drop_column("certificate", "source_url")

    op.drop_index("ix_restaurant_state", table_name="restaurant")
    op.drop_index("ix_restaurant_country_code", table_name="restaurant")
    op.drop_column("restaurant", "timezone")
    op.drop_column("restaurant", "postal_code")
    op.drop_column("restaurant", "state")
    op.drop_column("restaurant", "country_code")
