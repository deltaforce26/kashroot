"""Text normalization shared by every ingestion pipeline.

Hebrew source data is messy in predictable ways: nikud, geresh/gershayim typed four
different ways, doubled spaces from OCR, multi-branch addresses crammed into one cell.
Normalize once, here, so dedupe keys are stable across pipelines and re-runs.
"""

from __future__ import annotations

import re
import unicodedata

#: Hebrew points, cantillation marks and the like — dropped before comparison.
_NIKUD = re.compile("[֑-ׇ]")
_WHITESPACE = re.compile(r"\s+")
#: Punctuation that carries no identity information in a business name.
_KEY_NOISE = re.compile(r"[\"'`.,()\[\]{}\-–—_/\\|:;!?*]")
_NON_SLUG = re.compile(r"[^a-z0-9]+")

#: Hebrew geresh/gershayim and lookalikes → plain ASCII quotes.
_QUOTE_MAP = str.maketrans(
    {
        "׳": "'",  # HEBREW PUNCTUATION GERESH
        "״": '"',  # HEBREW PUNCTUATION GERSHAYIM
        "‘": "'",
        "’": "'",
        "“": '"',
        "”": '"',
        "´": "'",
        "′": "'",
        "″": '"',
    }
)

#: Separator used when one published row covers several branches
#: ("רשב\"י 15 / קק\"ל 13"). Requires surrounding spaces so apartment numbers
#: ("שבזי 33/2") are never split.
_BRANCH_SEPARATOR = re.compile(r"\s+/\s+")

#: Rows in this country with no state keep the pre-US dedupe key and city slug, so
#: the existing Israeli corpus re-imports onto the same records.
LEGACY_COUNTRY_CODE = "IL"


def normalize_text(value: str | None) -> str | None:
    """NFC, drop nikud, unify quotes, collapse whitespace. ``None`` for empty input."""
    if value is None:
        return None
    text = unicodedata.normalize("NFC", value)
    text = _NIKUD.sub("", text)
    text = text.translate(_QUOTE_MAP)
    text = _WHITESPACE.sub(" ", text).strip()
    return text or None


def normalize_for_key(value: str | None) -> str:
    """Aggressive normalization for dedupe keys — punctuation and case are dropped."""
    text = normalize_text(value) or ""
    text = _KEY_NOISE.sub(" ", text)
    text = _WHITESPACE.sub(" ", text).strip().lower()
    return text


def normalize_phone(value: str | None) -> str | None:
    """Keep digits, ``*`` short codes and a leading ``+``. Everything else is noise."""
    text = normalize_text(value)
    if not text:
        return None
    cleaned = re.sub(r"[^\d*+]", "", text)
    return cleaned or None


def _is_legacy_locale(country_code: str | None, state: str | None) -> bool:
    """
    Whether a row keeps the pre-US key format: Israel (or no country) and no state.

    Parameters:
        country_code (str | None): ISO country code, any case.
        state (str | None): State / province code.

    Return:
        bool: True for the legacy (Israeli) format.
    """
    country = (country_code or LEGACY_COUNTRY_CODE).strip().upper()

    return country == LEGACY_COUNTRY_CODE and not (state or "").strip()


def _locale_parts(country_code: str | None, state: str | None) -> list[str]:
    """
    The lower-case, ASCII-safe locale parts appended to non-legacy keys.

    Parameters:
        country_code (str | None): ISO country code.
        state (str | None): State / province code.

    Return:
        list[str]: ``[state, country]``, with a blank state left out.
    """
    parts = [state or "", country_code or LEGACY_COUNTRY_CODE]

    return [slug for part in parts if (slug := _NON_SLUG.sub("-", part.lower()).strip("-"))]


def slugify_city(
    city_en: str | None,
    city_he: str | None,
    country_code: str | None = None,
    state: str | None = None,
) -> str | None:
    """
    Stable city key for filters and coverage reporting.

    Prefers the English name (ASCII slug). Falls back to the normalized Hebrew name
    when a source gave no English — better a Hebrew key than no key at all. Israeli
    rows (no state) keep the bare slug (``jerusalem``). Every other row gets its state
    and country appended (``brooklyn-ny-us``), so two cities of one name in different
    states or countries never share a slug, and none can equal an Israeli one.

    Parameters:
        city_en (str | None): English city name.
        city_he (str | None): Hebrew city name.
        country_code (str | None): ISO country code; ``None`` means Israel.
        state (str | None): State / province code.

    Return:
        str | None: The slug, or None when the row names no city.
    """
    base: str | None = None
    if city_en:
        base = _NON_SLUG.sub("-", (normalize_text(city_en) or "").lower()).strip("-") or None
    if base is None and city_he:
        base = normalize_for_key(city_he).replace(" ", "-") or None
    if base is None or _is_legacy_locale(country_code, state):
        return base

    return "-".join([base, *_locale_parts(country_code, state)])


def split_branch_addresses(address: str | None) -> list[str | None]:
    """Split a multi-branch address cell into one address per branch.

    ``"לבוש מרדכי 2 / בריינדס 3"`` → two addresses; ``"שבזי 33/2"`` → unchanged.
    Always returns at least one element (``[None]`` for an empty address).
    """
    text = normalize_text(address)
    if not text:
        return [None]
    parts = [p.strip() for p in _BRANCH_SEPARATOR.split(text)]
    parts = [p for p in parts if p]
    return list(parts) if len(parts) > 1 else [text]


def restaurant_dedupe_key(
    name_he: str | None,
    city_he: str | None,
    address_he: str | None,
    country_code: str | None = None,
    state: str | None = None,
) -> str:
    """
    Natural key for a restaurant record. Pipelines upsert on this.

    Israeli rows (no state) keep the three-part ``name|city|address`` key, so the
    existing corpus upserts onto its existing records. Every other row is prefixed
    with its country and state (``us|nj|name|city|address``). ``normalize_for_key``
    strips ``|`` from each part, so a five-part key can never equal a three-part one,
    and the same name/city/address in two states gives two keys.

    Parameters:
        name_he (str | None): Business name as stored in ``name_he``.
        city_he (str | None): City as stored in ``city_he``.
        address_he (str | None): One branch's address.
        country_code (str | None): ISO country code; ``None`` means Israel.
        state (str | None): State / province code.

    Return:
        str: The dedupe key.
    """
    parts = [normalize_for_key(name_he), normalize_for_key(city_he), normalize_for_key(address_he)]
    if _is_legacy_locale(country_code, state):
        return "|".join(parts)

    locale = [normalize_for_key(country_code or LEGACY_COUNTRY_CODE), normalize_for_key(state)]

    return "|".join([*locale, *parts])


def parse_csv_bool(value: str | None) -> bool:
    return (value or "").strip().upper() in {"TRUE", "1", "YES", "Y"}
