"""re-sweep row level security and PostgREST privileges across the public schema

Revision ID: 0013_rls_resweep_public_schema
Revises: 0012_places_usage_daily
Create Date: 2026-12-08

Supabase's security advisor has reported ``rls_disabled_in_public`` weekly since
2026-11-10 although every table Alembic creates has RLS enabled (0008 for the
original schema, ``app.db.rls.enable_rls_sql`` in every later ``create_table``). So
the flagged table is one this chain never brought under that invariant. There are
two ways that happens:

* a table created outside Alembic (dashboard table editor, SQL editor, a script),
  which neither 0008's sweep nor any later migration has seen; or
* a table the migrating role does not own. 0008's sweep and its privilege revoke
  both filter on ownership, so they step over such a table *entirely*, leaving it
  with RLS off **and** with the ``GRANT ALL`` Supabase hands ``anon`` and
  ``authenticated``. PostGIS's ``spatial_ref_sys`` is the expected case on a hosted
  project, where extension objects can belong to ``supabase_admin``.

This migration repeats the sweep over everything in ``public`` and drops the
ownership filter in favour of trying each statement and catching
``insufficient_privilege``. A table the role cannot alter is reported with a
``WARNING`` in the migration output instead of aborting the upgrade, so whatever can
be fixed is fixed and whatever cannot is named. ``kashroot db-check`` then reports
both RLS and any privilege ``anon``/``authenticated`` still hold.

No policies are created. Kashroot has no PostgREST or supabase-js client and no
Supabase Auth users: FastAPI is the only reader and writer, connected as the role
that owns the tables, which bypasses RLS (``FORCE`` is deliberately not set). An
RLS-enabled table with no policy denies every row to ``anon`` and ``authenticated``,
which is exactly the access they need. A public read policy would let anyone read
certificate status straight from PostgREST, around the API's fail-safe degrade,
rate limits and SEO rules.
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "0013_rls_resweep_public_schema"
down_revision: str | None = "0012_places_usage_daily"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

#: Every relation PostgREST can serve from ``public``: tables, partitioned tables,
#: views, materialized views, foreign tables, plus sequences for the privilege half.
#: RLS applies only to tables, so views and the rest only lose their grants.
RESWEEP = """
DO $$
DECLARE
    rel     record;
    grantee text;
BEGIN
    FOR rel IN
        SELECT c.oid::regclass AS ident, c.relkind, c.relrowsecurity
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
    LOOP
        IF rel.relkind IN ('r', 'p') AND NOT rel.relrowsecurity THEN
            BEGIN
                EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', rel.ident);
            EXCEPTION WHEN insufficient_privilege THEN
                RAISE WARNING 'kashroot 0013: RLS left DISABLED on % (role % cannot alter it)',
                    rel.ident, current_user;
            END;
        END IF;

        FOREACH grantee IN ARRAY ARRAY['anon', 'authenticated']
        LOOP
            CONTINUE WHEN NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = grantee);
            BEGIN
                EXECUTE format(
                    'REVOKE ALL ON %s %s FROM %I',
                    CASE WHEN rel.relkind = 'S' THEN 'SEQUENCE' ELSE 'TABLE' END,
                    rel.ident, grantee);
            EXCEPTION WHEN insufficient_privilege THEN
                RAISE WARNING 'kashroot 0013: could not revoke % privileges on %',
                    grantee, rel.ident;
            END;
        END LOOP;
    END LOOP;

    FOREACH grantee IN ARRAY ARRAY['anon', 'authenticated']
    LOOP
        CONTINUE WHEN NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = grantee);
        EXECUTE format(
            'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', grantee);
        EXECUTE format(
            'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', grantee);
    END LOOP;
END
$$;
"""


def upgrade() -> None:
    """
    Enable RLS on, and withdraw PostgREST grants from, everything in ``public``.

    Return:
        None: The DDL runs for its effect.
    """
    op.execute(RESWEEP)


def downgrade() -> None:
    """
    Leave the schema protected.

    The state before this revision is the one the advisor flags; recreating it would
    mean re-granting ``anon`` write access to whatever was found. Downgrading past
    0008 still restores the original grants if that is ever truly wanted.

    Return:
        None: Nothing is changed.
    """
