"""Kashroot admin CLI.

kashroot seed-import --dry-run     # diff review, writes nothing
kashroot seed-import               # apply
kashroot seed-import --dry-run --prune   # diff review incl. planned deletions
kashroot seed-import --apply --prune     # apply, and HARD-DELETE stale seed rows
kashroot geocode                   # dry run: free, no API calls
kashroot geocode --apply           # geocode + write, cache-first
kashroot places-resolve            # dry run: prints candidates, writes nothing
kashroot places-resolve --apply    # resolve business place ids + write
kashroot places-usage [--month YYYY-MM]   # Google API calls + month-end cost forecast
"""

from __future__ import annotations

import datetime as dt
from pathlib import Path
from typing import Annotated

import typer

from app.ingestion.geocode import GeocodeError, GoogleGeocoder, geocode_restaurants
from app.ingestion.places_resolve import PlacesResolveError, resolve_places
from app.ingestion.seed_import import DEFAULT_CSV_PATH, SeedImportError, import_seed

app = typer.Typer(help="Kashroot backend admin commands.", no_args_is_help=True)


@app.command("seed-import")
def seed_import(
    csv_path: Annotated[
        Path,
        typer.Option("--csv", help="Seed corpus CSV (UTF-8 with BOM)."),
    ] = DEFAULT_CSV_PATH,
    dry_run: Annotated[
        bool,
        typer.Option("--dry-run/--apply", help="Report the diff and roll back (default)."),
    ] = True,
    actor: Annotated[
        str, typer.Option("--actor", help="Who is running this, for the audit log.")
    ] = "cli",
    prune: Annotated[
        bool,
        typer.Option(
            "--prune/--no-prune",
            help=(
                "HARD-DELETE seed-origin restaurants/certificates this CSV no longer "
                "lists, after the upsert pass. Off by default. Restaurants carrying "
                "any non-seed data (owner/moderator activity) are never touched — see "
                "app.ingestion.seed_prune. Respects --dry-run like every other write "
                "here."
            ),
        ),
    ] = False,
) -> None:
    """Import `data/seed/kashroot_seed_corpus.csv` into the database.

    Establishes certifier + status only — no attributes, no expiry dates (data/README.md).
    Defaults to --dry-run; pass --apply to write. Pass --prune to also hard-delete
    seed-origin rows the CSV no longer names — review with --dry-run --prune first,
    since deletion cannot be undone.
    """
    from app.db.session import session_scope

    try:
        with session_scope() as session:
            stats = import_seed(session, csv_path, dry_run=dry_run, actor=actor, prune=prune)
    except SeedImportError as exc:
        typer.secho(f"seed import failed: {exc}", fg=typer.colors.RED, err=True)
        raise typer.Exit(code=1) from exc

    mode = "DRY RUN (rolled back)" if dry_run else "APPLIED"
    typer.secho(f"\nseed-import — {mode}", fg=typer.colors.CYAN, bold=True)
    typer.echo(f"  rows read              {stats.rows_read}")
    typer.echo(f"  branch rows split      {stats.branch_rows_split}")
    typer.echo(f"  certifiers created     {stats.certifiers_created}")
    typer.echo(f"  source docs created    {stats.source_documents_created}")
    typer.echo(
        f"  restaurants            +{stats.restaurants_created} "
        f"~{stats.restaurants_updated} ={stats.restaurants_unchanged}"
    )
    typer.echo(
        f"  certificates           +{stats.certificates_created} "
        f"~{stats.certificates_updated} ={stats.certificates_unchanged}"
    )
    typer.echo(f"  needs_review records   {stats.needs_review}")
    typer.echo(f"  pending certificates   {stats.pending_certificates}")
    typer.echo(f"  source docs ignored    {stats.source_documents_ignored}")
    if stats.ignored_source_slugs:
        typer.echo("  ignored source slugs (unregistered — data/README.md):")
        for slug, count in sorted(stats.ignored_source_slugs.items(), key=lambda kv: -kv[1]):
            typer.echo(f"    {slug:<34} {count}")
    if stats.changed_fields:
        typer.echo("  changed fields:")
        for name, count in sorted(stats.changed_fields.items(), key=lambda kv: -kv[1]):
            typer.echo(f"    {name:<34} {count}")
    if stats.prune is not None:
        typer.secho("\n  prune (HARD DELETE)", fg=typer.colors.RED, bold=True)
        typer.echo(f"    restaurants deleted    {stats.prune.restaurants_deleted}")
        typer.echo(f"    certificates deleted   {stats.prune.certificates_deleted}")
        typer.echo(f"    skipped (kept)         {stats.prune.prune_skipped}")
        if stats.prune.deleted_restaurant_names:
            typer.echo("    deleted restaurants:")
            for name in stats.prune.deleted_restaurant_names:
                typer.echo(f"      - {name}")
        if stats.prune.skipped_restaurants:
            typer.echo("    skipped (not seed-origin — review):")
            for entry in stats.prune.skipped_restaurants:
                typer.echo(f"      - {entry['name']}: {entry['reason']}")
    if dry_run:
        typer.secho("\n  nothing written — re-run with --apply to commit", fg=typer.colors.YELLOW)


@app.command("geocode")
def geocode(
    dry_run: Annotated[
        bool,
        typer.Option("--dry-run/--apply", help="Report the diff and roll back (default)."),
    ] = True,
    actor: Annotated[
        str, typer.Option("--actor", help="Who is running this, for the audit log.")
    ] = "cli",
    limit: Annotated[
        int | None,
        typer.Option("--limit", help="Geocode at most N restaurants (incremental runs)."),
    ] = None,
    city: Annotated[
        str | None,
        typer.Option("--city", help="Only this city_slug (e.g. bnei-brak)."),
    ] = None,
    allow_api_calls: Annotated[
        bool,
        typer.Option(
            "--allow-api-calls",
            help="Let a dry run call the paid API for uncached entries. "
            "--apply always allows API calls; a plain dry run is free.",
        ),
    ] = False,
    force: Annotated[
        bool,
        typer.Option(
            "--force",
            help=(
                "Also re-geocode restaurants that already have a point (never "
                "needs_review rows); overwrites geo and clears text-search business "
                "place ids (CSV-provided ids are kept)."
            ),
        ),
    ] = False,
) -> None:
    """Populate restaurant geo points via Google Geocoding (cache-first, fail-safe).

    Precise, city-confirmed results are written with provenance + audit; anything
    ambiguous is flagged needs_review with no point. Defaults to --dry-run, which is
    free: uncached entries are reported as "would call API".
    """
    from app.core.config import settings
    from app.db.session import session_scope

    use_api = allow_api_calls or not dry_run
    geocoder = None
    if use_api:
        if not settings.google_maps_api_key:
            typer.secho(
                "no Google API key — set KASHROOT_GOOGLE_MAPS_API_KEY (or run a plain "
                "dry run, which needs no key)",
                fg=typer.colors.RED,
                err=True,
            )
            raise typer.Exit(code=1)
        geocoder = GoogleGeocoder(settings.google_maps_api_key, delay_ms=settings.geocode_delay_ms)

    try:
        with session_scope() as session:
            stats = geocode_restaurants(
                session,
                geocoder,
                dry_run=dry_run,
                allow_api_calls=use_api,
                actor=actor,
                limit=limit,
                city=city,
                force=force,
            )
    except GeocodeError as exc:
        typer.secho(f"geocode failed: {exc}", fg=typer.colors.RED, err=True)
        raise typer.Exit(code=1) from exc

    mode = "DRY RUN (rolled back)" if dry_run else "APPLIED"
    typer.secho(f"\ngeocode — {mode}", fg=typer.colors.CYAN, bold=True)
    typer.echo(f"  candidates (geo missing)   {stats.candidates}")
    typer.echo(f"  already geocoded           {stats.already_geocoded}")
    typer.echo(f"  excluded (needs_review)    {stats.excluded_needs_review}")
    typer.echo(f"  cache hits                 {stats.cache_hits}")
    typer.echo(f"  API calls made             {stats.api_calls}")
    typer.echo(f"  would call API (uncached)  {stats.would_call_api}")
    typer.echo(f"  accepted points            {stats.accepted}")
    if force:
        typer.echo(f"  overwritten (had a point)  {stats.overwritten}")
    typer.echo(f"  flagged needs_review       {stats.flagged_needs_review}")
    typer.echo(f"  skipped (changed mid-run)  {stats.skipped_concurrent}")
    if stats.review_reasons:
        typer.echo("  review reasons:")
        for reason, n in sorted(stats.review_reasons.items(), key=lambda kv: -kv[1]):
            typer.echo(f"    {reason:<26} {n}")
    if dry_run:
        typer.secho("\n  nothing written — re-run with --apply to commit", fg=typer.colors.YELLOW)


@app.command("places-resolve")
def places_resolve(
    dry_run: Annotated[
        bool,
        typer.Option("--dry-run/--apply", help="Report candidates and roll back (default)."),
    ] = True,
    actor: Annotated[
        str, typer.Option("--actor", help="Who is running this, for the audit log.")
    ] = "cli",
    limit: Annotated[
        int | None,
        typer.Option("--limit", help="Resolve at most N restaurants (incremental runs)."),
    ] = None,
    city: Annotated[
        str | None,
        typer.Option("--city", help="Only this city_slug (e.g. bnei-brak)."),
    ] = None,
    force: Annotated[
        bool,
        typer.Option(
            "--force",
            help=(
                "Re-search restaurants already decided (accepted or rejected); "
                "CSV-provided ids are never touched."
            ),
        ),
    ] = False,
) -> None:
    """Resolve each restaurant's *business* Places (New) place id via Text Search.

    Fills ``google_business_place_id`` (distinct from ``google_place_id``, the legacy
    Geocoding API's street-address place id) so PlacesService.enrichment can find
    photos/hours for the business itself. Run after ``geocode`` — only restaurants
    with a geocoded point are candidates. Defaults to --dry-run, which still calls the
    (one-off, low-volume) Text Search API but writes nothing; pass --apply to write.
    """
    from app.core.config import settings
    from app.db.session import session_scope
    from app.services.places import GooglePlacesClient

    if not settings.places_api_key:
        typer.secho(
            "no Google Places API key — set KASHROOT_GOOGLE_PLACES_API_KEY "
            "(or KASHROOT_GOOGLE_MAPS_API_KEY)",
            fg=typer.colors.RED,
            err=True,
        )
        raise typer.Exit(code=1)
    searcher = GooglePlacesClient(settings.places_api_key)

    try:
        with session_scope() as session:
            stats = resolve_places(
                session,
                searcher,
                dry_run=dry_run,
                actor=actor,
                limit=limit,
                city=city,
                force=force,
                delay_ms=settings.geocode_delay_ms,
            )
    except PlacesResolveError as exc:
        typer.secho(f"places-resolve failed: {exc}", fg=typer.colors.RED, err=True)
        raise typer.Exit(code=1) from exc

    mode = "DRY RUN (rolled back)" if dry_run else "APPLIED"
    typer.secho(f"\nplaces-resolve — {mode}", fg=typer.colors.CYAN, bold=True)
    typer.echo(f"  candidates                 {stats.candidates}")
    typer.echo(f"  already resolved           {stats.already_resolved}")
    typer.echo(f"  excluded (no geo)          {stats.excluded_no_geo}")
    typer.echo(f"  API calls made             {stats.api_calls}")
    typer.echo(f"  accepted                   {stats.accepted}")
    typer.echo(f"  rejected                   {stats.rejected}")
    typer.echo(f"  skipped (changed mid-run)  {stats.skipped_concurrent}")
    typer.echo(f"  protected (seed CSV id)    {stats.protected_seed}")
    if stats.reasons:
        typer.echo("  decision reasons:")
        for reason, n in sorted(stats.reasons.items(), key=lambda kv: -kv[1]):
            typer.echo(f"    {reason:<20} {n}")
    if dry_run and stats.rows:
        typer.echo(
            "\n  restaurant / address / lat,lng -> candidate / distance / radius / decision:"
        )
        for row in stats.rows:
            distance = f"{row.distance_m:.0f}m" if row.distance_m is not None else "-"
            radius = f"{row.radius_m:.0f}m" if row.radius_m is not None else "-"
            candidate = row.candidate_name or "-"
            address = row.address_he or "-"
            coords = f"{row.lat:.5f},{row.lng:.5f}" if row.lat is not None else "-"
            typer.echo(
                f"    {row.name_he:<30} {address:<28} {coords:<19} {candidate:<30} "
                f"{distance:>8} {radius:>8}  {row.decision}"
            )
    if dry_run:
        typer.secho("\n  nothing written — re-run with --apply to commit", fg=typer.colors.YELLOW)


@app.command("places-usage")
def places_usage(
    month: Annotated[
        str | None,
        typer.Option("--month", help="Month to report, YYYY-MM (default: current month)."),
    ] = None,
) -> None:
    """Report Google API calls, projected month-end cost and repeat-call savings."""
    from app.core.consts import ISRAEL_TZ
    from app.db.session import session_scope
    from app.services.places_usage import today_il
    from app.services.places_usage_consts import ERROR_BAD_MONTH, MONTH_FORMAT
    from app.services.places_usage_report import (
        days_in_month,
        elapsed_days,
        forecast_month,
        load_month_rows,
        repeat_stats,
        total_cost_usd,
        totals_by_sku,
    )

    now = dt.datetime.now(ISRAEL_TZ)
    today = today_il()
    try:
        month_start = (
            dt.datetime.strptime(month, MONTH_FORMAT).date() if month else today.replace(day=1)
        )
    except ValueError as exc:
        typer.secho(ERROR_BAD_MONTH, fg=typer.colors.RED, err=True)
        raise typer.Exit(code=2) from exc

    with session_scope() as session:
        rows = load_month_rows(session, month_start)

    forecasts = forecast_month(
        totals_by_sku(rows), elapsed_days(month_start, now), days_in_month(month_start)
    )
    typer.secho(f"\nplaces-usage {month_start:%Y-%m}", fg=typer.colors.CYAN, bold=True)
    typer.echo(f"  {'sku':<22}{'to date':>10}{'projected':>11}{'cost USD':>11}")
    for f in forecasts:
        typer.echo(
            f"  {f.sku:<22}{f.month_to_date:>10}{f.projected:>11}{f.projected_cost_usd:>11.2f}"
        )
    typer.echo(f"  {'TOTAL projected USD':<43}{total_cost_usd(forecasts):>11.2f}")
    typer.echo("\n  repeat calls (place-level SKUs)")
    typer.echo(f"  {'sku':<22}{'places/day':>12}{'avoidable':>11}")
    for r in repeat_stats(rows):
        typer.echo(f"  {r.sku:<22}{r.avg_distinct_places_per_day:>12.1f}{r.avoidable_calls:>11}")


@app.command("db-check")
def db_check() -> None:
    """Verify the configured database is reachable and correctly provisioned.

    Reports how the connection was tuned (Supabase TLS, transaction-pooler prepared
    statement handling), whether PostGIS is installed and reachable on the current
    search_path, which Alembic revision the database is at, and whether every table
    in `public` has Row-Level Security enabled and is withheld from PostgREST's `anon`
    and `authenticated` roles. An unprotected or still-granted table fails the check:
    on Supabase it is world-readable through PostgREST (see migrations 0008, 0013).
    """
    from sqlalchemy import text

    from app.core.config import settings as app_settings
    from app.db.connection import profile_for_url
    from app.db.consts import (
        ALEMBIC_REVISION_QUERY,
        DIRECT_HOST_HINT,
        POSTGIS_VERSION_QUERY,
        POSTGREST_CLEAN_TEXT,
        POSTGREST_EXPOSED_TEMPLATE,
        POSTGREST_EXTENSION_HINT,
        POSTGREST_PRIVILEGE_QUERY,
        PUBLIC_TABLE_RLS_QUERY,
        RLS_CLEAN_TEMPLATE,
        RLS_EXTENSION_TABLE_HINT,
        RLS_UNPROTECTED_TEMPLATE,
        SERVER_VERSION_QUERY,
    )
    from app.db.rls import classify_postgrest_privileges, classify_public_tables
    from app.db.session import engine

    profile = profile_for_url(app_settings.database_url)
    typer.secho("\ndb-check", fg=typer.colors.CYAN, bold=True)
    typer.echo(f"  host                   {engine.url.host}:{engine.url.port}")
    typer.echo(f"  supabase-hosted        {profile.is_supabase}")
    typer.echo(f"  transaction pooler     {profile.is_transaction_pooler}")
    typer.echo(f"  prepared statements    {not profile.is_transaction_pooler}")
    if profile.is_direct_host:
        typer.secho(
            f"  WARNING: {DIRECT_HOST_HINT.format(host=engine.url.host)}",
            fg=typer.colors.YELLOW,
        )

    try:
        with engine.connect() as connection:
            server = connection.execute(text(SERVER_VERSION_QUERY)).scalar_one()
            postgis = connection.execute(text(POSTGIS_VERSION_QUERY)).scalar_one_or_none()
            revision = connection.execute(text(ALEMBIC_REVISION_QUERY)).scalar_one_or_none()
            rls_rows = connection.execute(text(PUBLIC_TABLE_RLS_QUERY)).all()
            privilege_rows = connection.execute(text(POSTGREST_PRIVILEGE_QUERY)).all()
    except Exception as exc:
        typer.secho(f"  connection FAILED: {exc}", fg=typer.colors.RED, err=True)
        raise typer.Exit(code=1) from exc

    typer.secho(f"  server                 {server.split(',')[0]}", fg=typer.colors.GREEN)
    if postgis:
        typer.secho(f"  postgis                {postgis}", fg=typer.colors.GREEN)
    else:
        typer.secho(
            "  postgis                NOT INSTALLED — run `alembic upgrade head`",
            fg=typer.colors.RED,
        )
    typer.echo(f"  alembic revision       {revision or 'none — run `alembic upgrade head`'}")

    rls = classify_public_tables(rls_rows)
    if rls.is_clean:
        typer.secho(
            f"  row-level security     {RLS_CLEAN_TEMPLATE.format(count=len(rls.protected))}",
            fg=typer.colors.GREEN,
        )
    else:
        typer.secho(
            "  row-level security     "
            f"{RLS_UNPROTECTED_TEMPLATE.format(tables=', '.join(rls.unprotected))}",
            fg=typer.colors.RED,
        )
    if rls.unprotected_extension_tables:
        hint = RLS_EXTENSION_TABLE_HINT.format(tables=", ".join(rls.unprotected_extension_tables))
        typer.secho(f"  NOTE: {hint}", fg=typer.colors.YELLOW)

    exposure = classify_postgrest_privileges(privilege_rows)
    if exposure.is_clean:
        typer.secho(f"  postgrest privileges   {POSTGREST_CLEAN_TEXT}", fg=typer.colors.GREEN)
    else:
        message = POSTGREST_EXPOSED_TEMPLATE.format(tables=", ".join(exposure.app_tables))
        typer.secho(f"  postgrest privileges   {message}", fg=typer.colors.RED)
    if exposure.extension_tables:
        hint = POSTGREST_EXTENSION_HINT.format(tables=", ".join(exposure.extension_tables))
        typer.secho(f"  NOTE: {hint}", fg=typer.colors.YELLOW)

    if postgis is None or revision is None or not rls.is_clean or not exposure.is_clean:
        raise typer.Exit(code=1)


@app.command("storage-check")
def storage_check(
    create_bucket: Annotated[
        bool,
        typer.Option("--create-bucket", help="Create the bucket (private) if missing."),
    ] = False,
) -> None:
    """Round-trip a probe object through the configured media-storage backend.

    Writes a throwaway object under a dedicated `_healthcheck/` prefix, signs it,
    confirms it exists and deletes it again — so a green run proves the credentials,
    the bucket and the signing endpoint all work before any evidence photo depends
    on them. `--create-bucket` provisions a fresh Supabase project's bucket first.
    """
    import uuid as uuid_module

    from app.core.config import settings as app_settings
    from app.storage import (
        SupabaseMediaStorage,
        media_storage_from_settings,
        resolve_storage_backend,
    )
    from app.storage.consts import (
        HEALTHCHECK_BODY,
        HEALTHCHECK_CONTENT_TYPE,
        HEALTHCHECK_KEY_TEMPLATE,
    )

    backend = resolve_storage_backend(app_settings)
    typer.secho("\nstorage-check", fg=typer.colors.CYAN, bold=True)
    typer.echo(f"  backend                {backend.value}")

    try:
        storage = media_storage_from_settings(app_settings)
    except Exception as exc:
        typer.secho(f"  configuration FAILED: {exc}", fg=typer.colors.RED, err=True)
        raise typer.Exit(code=1) from exc

    key = HEALTHCHECK_KEY_TEMPLATE.format(token=uuid_module.uuid4())
    try:
        if create_bucket and isinstance(storage, SupabaseMediaStorage):
            created = storage.ensure_bucket()
            typer.echo(f"  bucket                 {'created' if created else 'already existed'}")

        storage.put(key, HEALTHCHECK_BODY, HEALTHCHECK_CONTENT_TYPE)
        url = storage.get_url(key)
        present = storage.exists(key)
        storage.delete(key)
    except Exception as exc:
        typer.secho(f"  round-trip FAILED: {exc}", fg=typer.colors.RED, err=True)
        raise typer.Exit(code=1) from exc

    typer.secho(f"  put/sign/stat/delete   OK (signed URL {len(url)} chars)", fg=typer.colors.GREEN)
    if not present:
        typer.secho("  exists() returned False after put", fg=typer.colors.RED, err=True)
        raise typer.Exit(code=1)


if __name__ == "__main__":  # pragma: no cover
    app()
