"""Anonymous search-event logging for ``POST /v1/search``.

Everything except :func:`record_search_event` is a pure function. Only coarse facts are
ever derived: a launch-city slug, hour-truncated UTC time, verdict counts, and a device
class / OS family / client kind. The profile, coordinates, query text, raw User-Agent,
IP and any user or session id never reach this module's output.
"""

from __future__ import annotations

import calendar
import datetime as dt
import logging
import math
from collections.abc import Iterable

from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from app.api.consts import EARTH_RADIUS_KM
from app.match import Verdict
from app.models.search_event import SearchEvent
from app.services.search_events_consts import (
    CITY_MATCH_THRESHOLD_KM,
    LAUNCH_CITY_CENTERS,
    LOG_SEARCH_EVENT_FAILED,
    MONTHS_PER_YEAR,
    SEARCH_EVENT_RETENTION_MONTHS,
    UA_ANDROID,
    UA_IPAD,
    UA_IPHONE_TOKENS,
    UA_LINUX_TOKENS,
    UA_MAC_TOKENS,
    UA_MOBILE,
    UA_WINDOWS_TOKENS,
    CitySource,
    ClientKind,
    DeviceType,
    OsFamily,
)

logger = logging.getLogger(__name__)


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """
    Great-circle distance between two WGS-84 points.

    Parameters:
        lat1 (float): First latitude, degrees.
        lon1 (float): First longitude, degrees.
        lat2 (float): Second latitude, degrees.
        lon2 (float): Second longitude, degrees.

    Return:
        float: Distance in kilometres.
    """
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    d_phi = phi2 - phi1
    d_lambda = math.radians(lon2 - lon1)
    a = math.sin(d_phi / 2) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(d_lambda / 2) ** 2

    return 2 * EARTH_RADIUS_KM * math.asin(math.sqrt(a))


def resolve_city(
    city: str | None, center: tuple[float, float] | None
) -> tuple[str | None, CitySource]:
    """
    Decide which launch city a search is attributed to.

    An explicit ``city`` wins, but only a launch-city slug is kept: anything else is
    logged as ``None`` (source still ``explicit``) so callers cannot write arbitrary
    text into the log. Otherwise a ``center`` is mapped to the nearest launch
    city within :data:`CITY_MATCH_THRESHOLD_KM` (``None`` slug when none qualifies, the
    source stays ``from_center``). With neither, the source is ``none``.

    Parameters:
        city (str | None): The request's city slug, if any.
        center (tuple[float, float] | None): The request's (lat, lon), if any.

    Return:
        tuple[str | None, CitySource]: Slug (or None) and how it was determined.
    """
    if city:
        slug = city if city in LAUNCH_CITY_CENTERS else None
        return slug, CitySource.EXPLICIT
    if center is None:
        return None, CitySource.NONE
    distances = (
        (haversine_km(center[0], center[1], lat, lon), slug)
        for slug, (lat, lon) in LAUNCH_CITY_CENTERS.items()
    )
    best_km, best_slug = min(distances)
    if best_km <= CITY_MATCH_THRESHOLD_KM:
        return best_slug, CitySource.FROM_CENTER

    return None, CitySource.FROM_CENTER


def _contains_any(text: str, tokens: Iterable[str]) -> bool:
    """
    Whether ``text`` contains any of the substrings.

    Parameters:
        text (str): Lower-cased haystack.
        tokens (Iterable[str]): Substrings to look for.

    Return:
        bool: True when at least one token occurs.
    """
    return any(token in text for token in tokens)


def parse_user_agent(user_agent: str | None) -> tuple[DeviceType, OsFamily]:
    """
    Derive a coarse device class and OS family from a User-Agent by substring rules.

    Only these two enums leave the function; the string itself is never kept. iPad
    and Android without the ``Mobile`` token are tablets. Empty input is ``unknown`` / ``other``.

    Parameters:
        user_agent (str | None): The raw User-Agent header value.

    Return:
        tuple[DeviceType, OsFamily]: Device class and OS family.
    """
    ua = (user_agent or "").lower()
    if not ua:
        return DeviceType.UNKNOWN, OsFamily.OTHER
    if UA_IPAD in ua:
        return DeviceType.TABLET, OsFamily.IOS
    if _contains_any(ua, UA_IPHONE_TOKENS):
        return DeviceType.MOBILE, OsFamily.IOS
    if UA_ANDROID in ua:
        tablet = UA_MOBILE not in ua

        return (DeviceType.TABLET if tablet else DeviceType.MOBILE), OsFamily.ANDROID
    if _contains_any(ua, UA_WINDOWS_TOKENS):
        return DeviceType.DESKTOP, OsFamily.WINDOWS
    if _contains_any(ua, UA_MAC_TOKENS):
        return DeviceType.DESKTOP, OsFamily.MACOS
    if _contains_any(ua, UA_LINUX_TOKENS):
        return DeviceType.DESKTOP, OsFamily.LINUX

    return DeviceType.UNKNOWN, OsFamily.OTHER


def parse_client(header_value: str | None) -> ClientKind:
    """
    Whitelist the ``X-Kashroot-Client`` header value.

    Parameters:
        header_value (str | None): Raw header value.

    Return:
        ClientKind: ``web`` / ``app`` when exactly recognised, else ``unknown``.
    """
    try:
        return ClientKind((header_value or "").strip().lower())
    except ValueError:
        return ClientKind.UNKNOWN


def truncate_to_hour(moment: dt.datetime) -> dt.datetime:
    """
    Truncate a moment to the start of its UTC hour.

    Parameters:
        moment (dt.datetime): Timezone-aware datetime.

    Return:
        dt.datetime: The same hour in UTC with minutes and below zeroed.
    """
    return moment.astimezone(dt.UTC).replace(minute=0, second=0, microsecond=0)


def count_verdicts(verdicts: Iterable[Verdict]) -> tuple[int, int, int]:
    """
    Count verdicts by class.

    Parameters:
        verdicts (Iterable[Verdict]): One verdict per candidate restaurant.

    Return:
        tuple[int, int, int]: (match, unknown, no_match) counts.
    """
    verdict_list = list(verdicts)

    return (
        verdict_list.count(Verdict.MATCH),
        verdict_list.count(Verdict.UNKNOWN),
        verdict_list.count(Verdict.NO_MATCH),
    )


def retention_cutoff(now: dt.datetime) -> dt.datetime:
    """
    The instant ``SEARCH_EVENT_RETENTION_MONTHS`` calendar months before ``now``.

    The day of month is clamped to the target month's length (31 Mar -> 28/29 Feb).

    Parameters:
        now (dt.datetime): Reference time.

    Return:
        dt.datetime: Rows with ``searched_at`` before this are expired.
    """
    month_index = now.year * MONTHS_PER_YEAR + (now.month - 1) - SEARCH_EVENT_RETENTION_MONTHS
    year, month_zero = divmod(month_index, MONTHS_PER_YEAR)
    month = month_zero + 1
    last_day = calendar.monthrange(year, month)[1]

    return now.replace(year=year, month=month, day=min(now.day, last_day))


def record_search_event(
    session: Session,
    *,
    city: str | None,
    center: tuple[float, float] | None,
    had_query: bool,
    verdicts: Iterable[Verdict],
    user_agent: str | None,
    client_header: str | None,
    now: dt.datetime,
) -> None:
    """
    Insert one anonymous search event, swallowing any failure.

    The insert runs in a SAVEPOINT so a failure (missing table, constraint, DB hiccup)
    rolls back only this write, never the request's session. Failures are logged as a
    warning and never raised.

    Parameters:
        session (Session): The request's DB session.
        city (str | None): Request city slug.
        center (tuple[float, float] | None): Request (lat, lon); used only to pick a city.
        had_query (bool): Whether free text was supplied; the text is never passed in.
        verdicts (Iterable[Verdict]): Verdicts for every candidate (the full result set).
        user_agent (str | None): Raw User-Agent; reduced to two enums.
        client_header (str | None): Raw ``X-Kashroot-Client`` value.
        now (dt.datetime): Current time (tz-aware).

    Return:
        None
    """
    try:
        slug, source = resolve_city(city, center)
        device, os_family = parse_user_agent(user_agent)
        match_n, unknown_n, no_match_n = count_verdicts(verdicts)
        event = SearchEvent(
            searched_at=truncate_to_hour(now),
            city_slug=slug,
            city_source=source.value,
            had_query=had_query,
            total_results=match_n + unknown_n + no_match_n,
            match_count=match_n,
            unknown_count=unknown_n,
            no_match_count=no_match_n,
            device_type=device.value,
            os_family=os_family.value,
            client=parse_client(client_header).value,
        )
        with session.begin_nested():
            session.add(event)
    except Exception as exc:
        logger.warning(LOG_SEARCH_EVENT_FAILED, exc)


def count_expired(session: Session, cutoff: dt.datetime) -> int:
    """
    Number of rows older than the cutoff.

    Parameters:
        session (Session): DB session.
        cutoff (dt.datetime): Expiry instant.

    Return:
        int: Row count.
    """
    return (
        session.scalar(
            select(func.count()).select_from(SearchEvent).where(SearchEvent.searched_at < cutoff)
        )
        or 0
    )


def purge_expired(session: Session, cutoff: dt.datetime) -> int:
    """
    Delete rows older than the cutoff.

    Parameters:
        session (Session): DB session (caller commits).
        cutoff (dt.datetime): Expiry instant.

    Return:
        int: Rows deleted.
    """
    result = session.execute(delete(SearchEvent).where(SearchEvent.searched_at < cutoff))

    return result.rowcount or 0
