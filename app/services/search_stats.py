"""Read-only SQL aggregations over ``search_events`` for the admin insights page.

Every function returns aggregates only; individual rows never leave the database.
"""

from __future__ import annotations

import datetime as dt
from dataclasses import dataclass

from sqlalchemy import ColumnElement, Date, Select, case, func, literal_column, select
from sqlalchemy.orm import Session

from app.models.search_event import SearchEvent
from app.services.search_events_consts import (
    AT_TIME_ZONE_OPERATOR,
    POSTGRES_DIALECT,
    UTC_TIMEZONE_LITERAL,
)


@dataclass(frozen=True)
class CityCoverage:
    """Per-city search volume and result coverage."""

    city_slug: str | None
    searches: int
    avg_match_count: float
    zero_match_searches: int
    avg_total_results: float


def _in_range(start: dt.datetime, end: dt.datetime) -> tuple[ColumnElement[bool], ...]:
    """
    Build the half-open ``[start, end)`` filter on ``searched_at``.

    Parameters:
        start (dt.datetime): Inclusive lower bound.
        end (dt.datetime): Exclusive upper bound.

    Return:
        tuple[ColumnElement[bool], ...]: WHERE clauses.
    """
    return (SearchEvent.searched_at >= start, SearchEvent.searched_at < end)


def city_coverage(session: Session, start: dt.datetime, end: dt.datetime) -> list[CityCoverage]:
    """
    Searches, average match count, zero-match searches and average total results per city.

    A null city is returned as ``None`` (its own bucket). Sorted by searches descending,
    ties broken by slug for a stable order.

    Parameters:
        session (Session): DB session.
        start (dt.datetime): Inclusive lower bound.
        end (dt.datetime): Exclusive upper bound.

    Return:
        list[CityCoverage]: One entry per city bucket.
    """
    searches = func.count().label("searches")
    zero = func.coalesce(func.sum(case((SearchEvent.match_count == 0, 1), else_=0)), 0)
    result = session.execute(
        select(
            SearchEvent.city_slug,
            searches,
            func.avg(SearchEvent.match_count),
            zero,
            func.avg(SearchEvent.total_results),
        )
        .where(*_in_range(start, end))
        .group_by(SearchEvent.city_slug)
        .order_by(searches.desc(), SearchEvent.city_slug.asc().nulls_last())
    ).all()

    return [
        CityCoverage(city, int(n), float(avg_m or 0), int(z), float(avg_t or 0))
        for city, n, avg_m, z, avg_t in result
    ]


def count_by_column(
    session: Session, column: ColumnElement[str], start: dt.datetime, end: dt.datetime
) -> list[tuple[str, int]]:
    """
    Search count per distinct value of one column, sorted descending.

    Parameters:
        session (Session): DB session.
        column (ColumnElement[str]): Column to group by (device_type, os_family, client).
        start (dt.datetime): Inclusive lower bound.
        end (dt.datetime): Exclusive upper bound.

    Return:
        list[tuple[str, int]]: (value, searches) pairs.
    """
    searches = func.count().label("searches")
    result = session.execute(
        select(column, searches)
        .where(*_in_range(start, end))
        .group_by(column)
        .order_by(searches.desc(), column)
    ).all()

    return [(value, int(n)) for value, n in result]


def _utc_day(session: Session) -> ColumnElement[dt.date]:
    """
    Expression for the UTC calendar day of ``searched_at``.

    On PostgreSQL the timestamptz is converted with an explicit ``AT TIME ZONE 'UTC'``
    first so the result does not depend on the connection's time zone.

    Parameters:
        session (Session): DB session (selects the dialect).

    Return:
        ColumnElement[dt.date]: Date expression.
    """
    column: ColumnElement[dt.datetime] = SearchEvent.searched_at
    if session.get_bind().dialect.name == POSTGRES_DIALECT:
        column = column.op(AT_TIME_ZONE_OPERATOR)(literal_column(UTC_TIMEZONE_LITERAL))

    return func.date(column, type_=Date)


def searches_per_day(
    session: Session, start: dt.datetime, end: dt.datetime
) -> list[tuple[dt.date, int]]:
    """
    Search count per UTC day that has at least one search, ascending by date.

    Parameters:
        session (Session): DB session.
        start (dt.datetime): Inclusive lower bound.
        end (dt.datetime): Exclusive upper bound.

    Return:
        list[tuple[dt.date, int]]: (day, searches) pairs; empty days are omitted.
    """
    day = _utc_day(session).label("day")
    stmt: Select[tuple[dt.date, int]] = (
        select(day, func.count()).where(*_in_range(start, end)).group_by(day).order_by(day)
    )
    result = session.execute(stmt).all()

    return [(d, int(n)) for d, n in result]
