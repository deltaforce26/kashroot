"""``kashroot purge-search-events`` — 12-month retention for ``search_events``."""

from __future__ import annotations

import datetime as dt
from typing import Annotated

import typer

from app.services.search_events_consts import (
    LOG_PURGE_SEARCH_EVENTS,
    MSG_PURGE_APPLIED,
    MSG_PURGE_DRY_RUN,
    MSG_PURGE_HINT,
)


def purge_search_events(
    apply: Annotated[
        bool, typer.Option("--apply", help="Delete the rows (default: dry run).")
    ] = False,
) -> None:
    """Delete search_events rows older than the retention window (dry run by default)."""
    import logging

    from app.db.session import session_scope
    from app.services.search_events import count_expired, purge_expired, retention_cutoff

    cutoff = retention_cutoff(dt.datetime.now(dt.UTC))
    with session_scope() as session:
        count = purge_expired(session, cutoff) if apply else count_expired(session, cutoff)
    logging.getLogger(__name__).info(LOG_PURGE_SEARCH_EVENTS, cutoff, count, apply)
    if apply:
        typer.secho(MSG_PURGE_APPLIED.format(count=count, cutoff=cutoff), fg=typer.colors.GREEN)
    else:
        typer.echo(MSG_PURGE_DRY_RUN.format(count=count, cutoff=cutoff))
        typer.secho(MSG_PURGE_HINT, fg=typer.colors.YELLOW)
