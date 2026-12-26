"""google sign-in accounts, sessions and profile/list sync

Revision ID: 0015_google_accounts
Revises: 0014_restaurant_locale
Create Date: 2026-12-26

* ``app_user`` gains the Google subject id, picture URL, sync consent timestamp, sync epoch
  and the monotonic profile/lists revisions.
* New ``user_session`` table (RLS enabled), holding only token hashes.
* ``user_profile.preset_id``; ``saved_list.client_id`` / ``position``;
  ``saved_list_item.verdict_at_save`` / ``certifier_label`` / ``saved_at``.

Account deletion relies on the existing foreign keys: audit, certificate, flag, photo
and reviewer references to ``app_user`` are ``SET NULL``, so history survives.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op
from app.db.rls import enable_rls_sql

revision: str = "0015_google_accounts"
down_revision: str | None = "0014_restaurant_locale"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _timestamp(name: str, nullable: bool = False, now: bool = False) -> sa.Column:
    """
    Build a timezone-aware timestamp column.

    Parameters:
        name (str): Column name.
        nullable (bool): Whether NULL is allowed.
        now (bool): Whether the server defaults it to ``now()``.

    Return:
        sa.Column: The column definition.
    """

    return sa.Column(
        name,
        sa.DateTime(timezone=True),
        nullable=nullable,
        server_default=sa.func.now() if now else None,
    )


def _counter(name: str) -> sa.Column:
    """
    Build a non-null integer column starting at zero.

    Parameters:
        name (str): Column name.

    Return:
        sa.Column: The column definition.
    """

    return sa.Column(name, sa.Integer(), nullable=False, server_default="0")


def upgrade() -> None:
    """
    Add the account, session and sync schema.

    Parameters:
        None

    Return:
        None
    """
    op.add_column("app_user", sa.Column("google_sub", sa.String(length=255), nullable=True))
    op.add_column("app_user", sa.Column("picture_url", sa.Text(), nullable=True))
    op.add_column("app_user", _timestamp("sync_consented_at", nullable=True))
    op.add_column("app_user", _counter("sync_epoch"))
    op.add_column("app_user", _counter("profile_revision"))
    op.add_column("app_user", _counter("lists_revision"))
    op.create_unique_constraint("uq_app_user_google_sub", "app_user", ["google_sub"])

    op.create_table(
        "user_session",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            server_default=sa.text("gen_random_uuid()"),
            nullable=False,
        ),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("token_hash", sa.String(length=64), nullable=False),
        _timestamp("expires_at"),
        _timestamp("created_at", now=True),
        _timestamp("updated_at", now=True),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["app_user.id"],
            name="fk_user_session_user_id_app_user",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_user_session"),
        sa.UniqueConstraint("token_hash", name="uq_user_session_token_hash"),
    )
    op.create_index("ix_user_session_user_id", "user_session", ["user_id"])
    op.execute(enable_rls_sql("user_session"))

    op.add_column("user_profile", sa.Column("preset_id", sa.String(length=20), nullable=True))

    op.add_column("saved_list", sa.Column("client_id", sa.String(length=64), nullable=True))
    op.add_column("saved_list", _counter("position"))
    op.create_unique_constraint(
        "uq_saved_list_user_id_client_id", "saved_list", ["user_id", "client_id"]
    )

    op.add_column(
        "saved_list_item", sa.Column("verdict_at_save", sa.String(length=10), nullable=True)
    )
    op.add_column(
        "saved_list_item", sa.Column("certifier_label", sa.String(length=300), nullable=True)
    )
    op.add_column("saved_list_item", _timestamp("saved_at", nullable=True))


def downgrade() -> None:
    """
    Remove the account, session and sync schema.

    Parameters:
        None

    Return:
        None
    """
    op.drop_column("saved_list_item", "saved_at")
    op.drop_column("saved_list_item", "certifier_label")
    op.drop_column("saved_list_item", "verdict_at_save")

    op.drop_constraint("uq_saved_list_user_id_client_id", "saved_list", type_="unique")
    op.drop_column("saved_list", "position")
    op.drop_column("saved_list", "client_id")

    op.drop_column("user_profile", "preset_id")

    op.drop_index("ix_user_session_user_id", table_name="user_session")
    op.drop_table("user_session")

    op.drop_constraint("uq_app_user_google_sub", "app_user", type_="unique")
    op.drop_column("app_user", "lists_revision")
    op.drop_column("app_user", "profile_revision")
    op.drop_column("app_user", "sync_epoch")
    op.drop_column("app_user", "sync_consented_at")
    op.drop_column("app_user", "picture_url")
    op.drop_column("app_user", "google_sub")
