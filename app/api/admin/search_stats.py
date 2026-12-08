"""Search-event statistics (read-only): searches per city and per device type."""

from __future__ import annotations

import datetime as dt

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.api.deps import require_moderator
from app.db.session import get_session
from app.models.search_event import SearchEvent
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


class SearchStatsOut(BaseModel):
    """Searches in ``[from, to]`` (inclusive UTC dates), per city and device type."""

    date_from: dt.date
    date_to: dt.date
    total: int
    rows: list[SearchStatRow]


@router.get("/stats/searches", response_model=SearchStatsOut)
def search_stats(
    date_from: dt.date = Query(alias="from"),
    date_to: dt.date = Query(alias="to"),
    actor: str = Depends(require_moderator),
    session: Session = Depends(get_session),
) -> SearchStatsOut:
    """Searches per city and device type over an inclusive UTC date range."""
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

    return SearchStatsOut(
        date_from=date_from, date_to=date_to, total=sum(r.searches for r in rows), rows=rows
    )
