"""Constants for anonymous search-event logging (``POST /v1/search``).

STANDARDS.md: no plain strings or magic numbers in service code. City centres are
approximate municipal centroids, used only to bucket a coordinate into a launch city.
"""

from __future__ import annotations

from enum import StrEnum

#: Header the first-party clients send; any other value is recorded as ``unknown``.
CLIENT_HEADER = "X-Kashroot-Client"
USER_AGENT_HEADER = "User-Agent"

#: A ``center`` further than this from every launch city is attributed to no city.
CITY_MATCH_THRESHOLD_KM = 5.0

#: Rows older than this many months are deleted by ``kashroot purge-search-events``.
SEARCH_EVENT_RETENTION_MONTHS = 12
MONTHS_PER_YEAR = 12

#: ``Restaurant.city_slug`` -> (latitude, longitude) of the launch city's centre.
LAUNCH_CITY_CENTERS: dict[str, tuple[float, float]] = {
    "tel-aviv": (32.0853, 34.7818),
    "jerusalem": (31.7683, 35.2137),
    "bnei-brak": (32.0807, 34.8338),
    "haifa": (32.7940, 34.9896),
    "beer-sheva": (31.2530, 34.7915),
}


class CitySource(StrEnum):
    """How the logged city was determined."""

    EXPLICIT = "explicit"
    FROM_CENTER = "from_center"
    NONE = "none"


class DeviceType(StrEnum):
    """Coarse device class derived from the User-Agent."""

    MOBILE = "mobile"
    TABLET = "tablet"
    DESKTOP = "desktop"
    UNKNOWN = "unknown"


class OsFamily(StrEnum):
    """Coarse OS family derived from the User-Agent (no versions)."""

    IOS = "ios"
    ANDROID = "android"
    WINDOWS = "windows"
    MACOS = "macos"
    LINUX = "linux"
    OTHER = "other"


class ClientKind(StrEnum):
    """First-party client, from ``X-Kashroot-Client``."""

    WEB = "web"
    APP = "app"
    UNKNOWN = "unknown"


UA_IPAD = "ipad"
UA_IPHONE_TOKENS = ("iphone", "ipod")
UA_ANDROID = "android"
UA_MOBILE = "mobile"
UA_WINDOWS_TOKENS = ("windows",)
UA_MAC_TOKENS = ("macintosh", "mac os x")
UA_LINUX_TOKENS = ("linux", "x11", "cros")

SEARCH_EVENTS_TABLE = "search_events"
IX_SEARCHED_AT = "ix_search_events_searched_at"
IX_CITY_SEARCHED_AT = "ix_search_events_city_slug_searched_at"
CK_CITY_SOURCE = "ck_search_events_city_source"
CK_DEVICE_TYPE = "ck_search_events_device_type"
CK_OS_FAMILY = "ck_search_events_os_family"
CK_CLIENT = "ck_search_events_client"

LOG_SEARCH_EVENT_FAILED = "search event logging failed: %s"
LOG_PURGE_SEARCH_EVENTS = "purge-search-events cutoff=%s rows=%d apply=%s"

MSG_PURGE_DRY_RUN = "would delete {count} search_events row(s) older than {cutoff:%Y-%m-%d}"
MSG_PURGE_APPLIED = "deleted {count} search_events row(s) older than {cutoff:%Y-%m-%d}"
MSG_PURGE_HINT = "nothing deleted — re-run with --apply to commit"

MAX_STATS_RANGE_DAYS = 366
ERROR_STATS_RANGE = "'to' must not be before 'from' and the range may not exceed 366 days"
STATS_RANGE_ERROR_STATUS = 422

POSTGRES_DIALECT = "postgresql"
AT_TIME_ZONE_OPERATOR = "AT TIME ZONE"
UTC_TIMEZONE_LITERAL = "'UTC'"
