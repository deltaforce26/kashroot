"""Search-event statistics (read-only): per city, device / OS / client, coverage, per day."""

from __future__ import annotations

import datetime as dt
from dataclasses import asdict

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.api.deps import require_moderator
from app.db.session import get_session
from app.models.search_event import SearchEvent
from app.services import search_stats as stats_service
from app.services.search_events_consts import (
    ERROR_STATS_RANGE,
    MAX_STATS_RANGE_DAYS,
    STATS_RANGE_ERROR_STATUS,
)

router = APIRouter()


class SearchStatRow(BaseModel):
    """Search count for one (city, device type) bucket."""

    city_slug: str | None
    device_type: str
    searches: int


class CityStat(BaseModel):
    """Search volume and result coverage for one city (``None`` = unknown city)."""

    city_slug: str | None
    searches: int
    avg_match_count: float
    zero_match_searches: int
    avg_total_results: float


class BreakdownRow(BaseModel):
    """Search count for one value of a dimension (device type, OS family or client)."""

    value: str
    searches: int


class DayStat(BaseModel):
    """Search count for one UTC day."""

    day: dt.date
    searches: int


class SearchStatsOut(BaseModel):
    """
    Searches in ``[from, to]`` (inclusive UTC dates).

    ``rows`` (city x device) and ``total`` are the original fields; the rest are
    additive. ``by_day`` omits days with no searches.
    """

    date_from: dt.date
    date_to: dt.date
    total: int
    rows: list[SearchStatRow]
    cities: list[CityStat]
    devices: list[BreakdownRow]
    os_families: list[BreakdownRow]
    clients: list[BreakdownRow]
    by_day: list[DayStat]


@router.get("/stats/searches", response_model=SearchStatsOut)
def search_stats(
    date_from: dt.date = Query(alias="from"),
    date_to: dt.date = Query(alias="to"),
    actor: str = Depends(require_moderator),
    session: Session = Depends(get_session),
) -> SearchStatsOut:
    """Search aggregates (per city, device, OS, client and day) over an inclusive UTC date range."""
    if date_to < date_from or (date_to - date_from).days > MAX_STATS_RANGE_DAYS:
        raise HTTPException(STATS_RANGE_ERROR_STATUS, detail=ERROR_STATS_RANGE)
    start = dt.datetime.combine(date_from, dt.time.min, tzinfo=dt.UTC)
    end = dt.datetime.combine(date_to + dt.timedelta(days=1), dt.time.min, tzinfo=dt.UTC)
    count = func.count().label("searches")
    result = session.execute(
        select(SearchEvent.city_slug, SearchEvent.device_type, count)
        .where(SearchEvent.searched_at >= start, SearchEvent.searched_at < end)
        .group_by(SearchEvent.city_slug, SearchEvent.device_type)
        .order_by(count.desc(), SearchEvent.city_slug, SearchEvent.device_type)
    ).all()
    rows = [SearchStatRow(city_slug=c, device_type=d, searches=n) for c, d, n in result]

    def breakdown(column: object) -> list[BreakdownRow]:
        """Breakdown rows for one column over the requested range."""
        pairs = stats_service.count_by_column(session, column, start, end)  # type: ignore[arg-type]

        return [BreakdownRow(value=v, searches=n) for v, n in pairs]

    return SearchStatsOut(
        date_from=date_from,
        date_to=date_to,
        total=sum(r.searches for r in rows),
        rows=rows,
        cities=[CityStat(**asdict(c)) for c in stats_service.city_coverage(session, start, end)],
        devices=breakdown(SearchEvent.device_type),
        os_families=breakdown(SearchEvent.os_family),
        clients=breakdown(SearchEvent.client),
        by_day=[
            DayStat(day=d, searches=n)
            for d, n in stats_service.searches_per_day(session, start, end)
        ],
    )
