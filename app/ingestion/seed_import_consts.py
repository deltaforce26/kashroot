"""Constants and messages for reading the seed corpus CSV."""

CSV_ENCODING = "utf-8-sig"
ROW_WIDTH_ERROR_TEMPLATE = (
    "Seed corpus row at line {line} ({name!r}) has {actual} fields; "
    "the header declares {expected}. A missing or extra comma shifts values into "
    "the wrong columns."
)
EMPTY_NAME_PLACEHOLDER = ""

#: Columns every seed corpus header must carry.
REQUIRED_COLUMNS: frozenset[str] = frozenset(
    {
        "restaurant_name_he",
        "address_he",
        "city_he",
        "city_en",
        "phone",
        "business_type_he",
        "diet_type",
        "certifier_ids",
        "corroboration_count",
        "source_documents",
        "source_date",
        "record_state",
        "needs_review",
        "notes",
    }
)

#: Columns a header may carry. Any of them may be absent, or blank on a row.
OPTIONAL_COLUMNS: frozenset[str] = frozenset(
    {
        "dedupe_hash_sha256",
        "source_url",
        "opening_hours_he",
        "google_business_place_id",
        "country_code",
        "state",
        "postal_code",
        "timezone",
        "restaurant_name_en",
        "address_en",
        "website",
        "certificate_source",
    }
)

MISSING_COLUMNS_ERROR = "seed corpus header is missing required column(s): {columns}"
UNKNOWN_COLUMNS_ERROR = (
    "seed corpus header has unknown column(s): {columns} — a misspelt optional column "
    "would otherwise be silently ignored"
)
INVALID_COUNTRY_CODE_ERROR = "invalid country_code {value!r}; expected two letters, e.g. IL or US"
INVALID_TIMEZONE_ERROR = (
    "invalid timezone {value!r}; expected an IANA name such as America/New_York"
)
MISSING_TIMEZONE_ERROR = (
    "row in country {country!r} has no timezone; only IL rows default to Asia/Jerusalem"
)
TOO_LONG_ERROR = "{column} {value!r} is longer than {limit} characters"
INVALID_US_POSTAL_CODE_ERROR = (
    "US postal_code {value!r} is not a 5-digit ZIP or ZIP+4; "
    "a 4-digit value has usually lost its leading 0 (8701 -> 08701)"
)
US_COUNTRY_CODE = "US"
UNKNOWN_CERTIFICATE_SOURCE_ERROR = (
    "unknown certificate_source {value!r}; expected one of: {allowed}"
)
INVALID_SOURCE_DATE_ERROR = (
    "restaurant_claim row has source_date {value!r}; expected YYYY-MM-DD or a known list label"
)

ISRAEL_COUNTRY_CODE = "IL"
ISRAEL_TIMEZONE = "Asia/Jerusalem"
STATE_MAX_LENGTH = 40
POSTAL_CODE_MAX_LENGTH = 20
TIMEZONE_MAX_LENGTH = 64
NAME_EN_MAX_LENGTH = 300
ADDRESS_EN_MAX_LENGTH = 300
