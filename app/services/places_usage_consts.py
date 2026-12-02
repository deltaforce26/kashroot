"""Constants for the Google API usage counter and its cost forecast.

STANDARDS.md: no plain strings or magic numbers in service code.
"""

from __future__ import annotations

SKU_PLACE_PHOTO = "place_photo"
SKU_DETAILS_ENTERPRISE = "details_enterprise"
SKU_DETAILS_IDS_ONLY = "details_ids_only"
SKU_TEXT_SEARCH_PRO = "text_search_pro"
SKU_GEOCODING = "geocoding"

#: Any field-mask entry containing this marker bills Place Details at the Enterprise tier.
HOURS_FIELD_MARKER = "OpeningHours"

#: ``place_id`` stored for calls that concern no single place (Text Search, Geocoding).
NO_PLACE_ID = ""

PHOTO_NAME_PREFIX = "places/"
PHOTO_NAME_SEPARATOR = "/"
PHOTO_NAME_PLACE_ID_INDEX = 1

#: ``sku -> (usd_per_1000, free_per_month)``. ``None`` free tier means unlimited.
#: Google list prices; verify against the billing console.
SKU_PRICING: dict[str, tuple[float, int | None]] = {
    SKU_PLACE_PHOTO: (7.0, 1000),
    SKU_DETAILS_ENTERPRISE: (20.0, 1000),
    SKU_DETAILS_IDS_ONLY: (0.0, None),
    SKU_TEXT_SEARCH_PRO: (32.0, 5000),
    SKU_GEOCODING: (5.0, 10000),
}

CALLS_PER_PRICE_UNIT = 1000

LOG_GOOGLE_API_CALL = "google_api_call sku=%s place_id=%s"
LOG_PLACES_USAGE_QUEUE_FULL = "places usage queue full, dropping count (sku=%s place_id=%s)"
LOG_PLACES_USAGE_WRITE_FAILED = "places usage counter write failed (sku=%s place_id=%s): %s"

UPSERT_USAGE_SQL = (
    "INSERT INTO places_usage_daily (day, sku, place_id, count) "
    "VALUES (:day, :sku, :place_id, 1) "
    "ON CONFLICT (day, sku, place_id) "
    "DO UPDATE SET count = places_usage_daily.count + 1"
)

MONTH_FORMAT = "%Y-%m"
ERROR_BAD_MONTH = "--month must look like YYYY-MM"

USAGE_QUEUE_MAX_SIZE = 10000
USAGE_WORKER_THREAD_NAME = "places-usage-writer"
USAGE_EXIT_FLUSH_TIMEOUT_S = 3.0
SECONDS_PER_DAY = 86400
MIN_ELAPSED_DAYS = 1 / 24
