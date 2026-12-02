"""Month-to-date Google API usage, straight-line forecast and repeat-call statistics.

The maths (:func:`forecast_month`, :func:`repeat_stats`) is pure; only
:func:`load_month_rows` touches the database.
"""

from __future__ import annotations

import calendar
import datetime as dt
from collections import defaultdict
from collections.abc import Iterable, Mapping
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.consts import ISRAEL_TZ
from app.models.places_usage import PlacesUsageDaily
from app.services.places_usage_consts import (
    CALLS_PER_PRICE_UNIT,
    MIN_ELAPSED_DAYS,
    NO_PLACE_ID,
    SECONDS_PER_DAY,
    SKU_PRICING,
)

UsageRow = tuple[dt.date, str, str, int]


@dataclass(frozen=True)
class SkuForecast:
    """Forecast for one SKU over one calendar month."""

    sku: str
    month_to_date: int
    projected: int
    projected_cost_usd: float


@dataclass(frozen=True)
class RepeatStats:
    """Per-SKU repeat-call statistics (calls with a place id only)."""

    sku: str
    avg_distinct_places_per_day: float
    avoidable_calls: int


def days_in_month(month_start: dt.date) -> int:
    """
    Number of days in the month containing ``month_start``.

    Parameters:
        month_start (dt.date): Any date in the month.

    Return:
        int: 28 to 31.
    """
    return calendar.monthrange(month_start.year, month_start.month)[1]


def elapsed_days(month_start: dt.date, now: dt.datetime) -> float:
    """
    Days of the month elapsed for a straight-line projection, counting today fractionally.

    Parameters:
        month_start (dt.date): First day of the month being reported.
        now (dt.datetime): The current moment; converted to Israel time.

    Return:
        float: For the current month, completed days plus the fraction of today elapsed
            in Israel time; the full month length for a past month; and the minimum
            floor (never zero) for a future month.
    """
    local = now.astimezone(ISRAEL_TZ)
    today = local.date()
    length = days_in_month(month_start)
    if (today.year, today.month) == (month_start.year, month_start.month):
        midnight = local.replace(hour=0, minute=0, second=0, microsecond=0)
        fraction = (local - midnight).total_seconds() / SECONDS_PER_DAY

        return max(MIN_ELAPSED_DAYS, today.day - 1 + fraction)
    if (today.year, today.month) > (month_start.year, month_start.month):
        return float(length)

    return MIN_ELAPSED_DAYS


def sku_cost_usd(sku: str, calls: int) -> float:
    """
    Cost of ``calls`` calls in a month for one SKU, after its free tier.

    Parameters:
        sku (str): The SKU key. Unknown SKUs cost nothing.
        calls (int): Calls in the month.

    Return:
        float: ``max(0, calls - free) / 1000 * price``; 0 for an unlimited free tier.
    """
    price, free = SKU_PRICING.get(sku, (0.0, None))
    if free is None:
        return 0.0

    return max(0, calls - free) / CALLS_PER_PRICE_UNIT * price


def forecast_month(
    month_to_date: Mapping[str, int], elapsed: float, month_length: int
) -> list[SkuForecast]:
    """
    Project month-to-date counts to month end, in a straight line, and price them.

    Parameters:
        month_to_date (Mapping[str, int]): Calls so far, per SKU.
        elapsed (float): Days elapsed (fractional; floored at a small minimum).
        month_length (int): Days in the month.

    Return:
        list[SkuForecast]: One entry per SKU, sorted by SKU name.
    """
    days = max(MIN_ELAPSED_DAYS, elapsed)

    return [
        SkuForecast(
            sku=sku,
            month_to_date=calls,
            projected=(projected := round(calls * month_length / days)),
            projected_cost_usd=sku_cost_usd(sku, projected),
        )
        for sku, calls in sorted(month_to_date.items())
    ]


def total_cost_usd(forecasts: Iterable[SkuForecast]) -> float:
    """
    Sum the projected cost of every SKU.

    Parameters:
        forecasts (Iterable[SkuForecast]): The per-SKU forecasts.

    Return:
        float: Total projected USD.
    """
    return sum(f.projected_cost_usd for f in forecasts)


def repeat_stats(rows: Iterable[UsageRow]) -> list[RepeatStats]:
    """
    Per SKU: average distinct places per day, and calls a once-per-day cache would save.

    Rows with ``place_id == ''`` are ignored. For each (day, sku, place) the first call
    is needed; every further call that day is avoidable (``count - 1``).

    Parameters:
        rows (Iterable[UsageRow]): ``(day, sku, place_id, count)`` rows.

    Return:
        list[RepeatStats]: One entry per SKU with at least one place-level row.
    """
    places_per_day: dict[str, dict[dt.date, int]] = defaultdict(lambda: defaultdict(int))
    avoidable: dict[str, int] = defaultdict(int)
    for day, sku, place_id, count in rows:
        if place_id == NO_PLACE_ID:
            continue
        places_per_day[sku][day] += 1
        avoidable[sku] += count - 1

    return [
        RepeatStats(
            sku=sku,
            avg_distinct_places_per_day=sum(per_day.values()) / len(per_day),
            avoidable_calls=avoidable[sku],
        )
        for sku, per_day in sorted(places_per_day.items())
    ]


def month_bounds(month_start: dt.date) -> tuple[dt.date, dt.date]:
    """
    First day of the month and first day of the next.

    Parameters:
        month_start (dt.date): Any date in the month.

    Return:
        tuple[dt.date, dt.date]: ``[start, next_start)``.
    """
    start = month_start.replace(day=1)
    next_start = start + dt.timedelta(days=days_in_month(start))

    return start, next_start


def load_month_rows(session: Session, month_start: dt.date) -> list[UsageRow]:
    """
    Read every usage row of one month.

    Parameters:
        session (Session): An open session.
        month_start (dt.date): Any date in the month.

    Return:
        list[UsageRow]: ``(day, sku, place_id, count)`` rows.
    """
    start, next_start = month_bounds(month_start)
    stmt = select(
        PlacesUsageDaily.day,
        PlacesUsageDaily.sku,
        PlacesUsageDaily.place_id,
        PlacesUsageDaily.count,
    ).where(PlacesUsageDaily.day >= start, PlacesUsageDaily.day < next_start)

    return [(r.day, r.sku, r.place_id, r.count) for r in session.execute(stmt)]


def totals_by_sku(rows: Iterable[UsageRow]) -> dict[str, int]:
    """
    Sum calls per SKU.

    Parameters:
        rows (Iterable[UsageRow]): Usage rows.

    Return:
        dict[str, int]: SKU to total calls.
    """
    totals: dict[str, int] = defaultdict(int)
    for _day, sku, _place, count in rows:
        totals[sku] += count

    return dict(totals)
