"""Seed corpus header schema and the optional locale / English / claim columns.

Split out of ``app.ingestion.seed_import`` (already past STANDARDS.md's file-size
limit). Every optional column here may be missing from the header or blank on a row:
the existing Israeli corpus has none of them and must import exactly as before. A blank
country means Israel, and an Israeli row with a blank timezone gets Asia/Jerusalem.
Any other country must name its timezone — the pipeline refuses to guess one.
"""

from __future__ import annotations

import csv
import datetime as dt
import re
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from app.ingestion.normalize import normalize_text
from app.ingestion.seed_errors import SeedImportError
from app.ingestion.seed_import_consts import (
    ADDRESS_EN_MAX_LENGTH,
    CSV_ENCODING,
    INVALID_COUNTRY_CODE_ERROR,
    INVALID_SOURCE_DATE_ERROR,
    INVALID_TIMEZONE_ERROR,
    INVALID_US_POSTAL_CODE_ERROR,
    ISRAEL_COUNTRY_CODE,
    ISRAEL_TIMEZONE,
    MISSING_COLUMNS_ERROR,
    MISSING_TIMEZONE_ERROR,
    NAME_EN_MAX_LENGTH,
    OPTIONAL_COLUMNS,
    POSTAL_CODE_MAX_LENGTH,
    REQUIRED_COLUMNS,
    STATE_MAX_LENGTH,
    TIMEZONE_MAX_LENGTH,
    TOO_LONG_ERROR,
    UNKNOWN_CERTIFICATE_SOURCE_ERROR,
    UNKNOWN_COLUMNS_ERROR,
    US_COUNTRY_CODE,
)
from app.models import CertificateSource

_COUNTRY_CODE_PATTERN = re.compile(r"^[A-Z]{2}$")
_US_ZIP_PATTERN = re.compile(r"^\d{5}(-\d{4})?$")

#: The certificate sources a seed row may declare. Everything else is entered by
#: moderators or owners through the API, never by the CSV.
SEED_CERTIFICATE_SOURCES: tuple[CertificateSource, ...] = (
    CertificateSource.OFFICIAL_LIST,
    CertificateSource.RESTAURANT_CLAIM,
)


@dataclass(frozen=True)
class RowClaim:
    """Traceability for a ``restaurant_claim`` row: where and when the claim was read."""

    source_url: str | None
    source_date: dt.date | None


@dataclass(frozen=True)
class RowLocale:
    """Where a row's restaurant is: country, state, postal code and IANA timezone."""

    country_code: str
    state: str | None
    postal_code: str | None
    timezone: str


def read_header(csv_path: Path) -> list[str]:
    """
    Read the header line of a seed corpus CSV.

    Parameters:
        csv_path (Path): Path of the seed corpus CSV.

    Return:
        list[str]: The column names, empty for an empty file.
    """
    with csv_path.open(encoding=CSV_ENCODING, newline="") as fh:
        header = next(csv.reader(fh), None)

    return [column.strip() for column in header or []]


def validate_header(header: Sequence[str]) -> None:
    """
    Refuse a header that lacks a required column or names one the importer doesn't know.

    Optional columns may be absent, so the existing corpus header stays valid. An
    unknown column fails loudly because a misspelt ``contry_code`` would otherwise be
    ignored and every row would silently default to Israel.

    Parameters:
        header (Sequence[str]): The CSV's column names.

    Return:
        None
    """
    columns = set(header)
    missing = sorted(REQUIRED_COLUMNS - columns)
    if missing:
        raise SeedImportError(MISSING_COLUMNS_ERROR.format(columns=missing))
    unknown = sorted(columns - REQUIRED_COLUMNS - OPTIONAL_COLUMNS)
    if unknown:
        raise SeedImportError(UNKNOWN_COLUMNS_ERROR.format(columns=unknown))


def _cell(row: dict[str, str], column: str) -> str | None:
    """
    Read one optional cell, normalized, with ``None`` for missing or blank.

    Parameters:
        row (dict[str, str]): The CSV row.
        column (str): Column name.

    Return:
        str | None: The normalized value.
    """
    return normalize_text(row.get(column))


def _bounded(value: str | None, column: str, limit: int) -> str | None:
    """
    Reject a value longer than its database column rather than truncating it.

    Parameters:
        value (str | None): The value.
        column (str): Column name, for the error message.
        limit (int): Maximum length.

    Return:
        str | None: The value unchanged.
    """
    if value is not None and len(value) > limit:
        raise SeedImportError(TOO_LONG_ERROR.format(column=column, value=value, limit=limit))

    return value


def _parse_timezone(raw: str | None, country_code: str) -> str:
    """
    Validate a row's IANA timezone, defaulting Israeli rows to Asia/Jerusalem.

    Parameters:
        raw (str | None): The ``timezone`` cell.
        country_code (str): The row's (already validated) country code.

    Return:
        str: A timezone name ``zoneinfo`` can load.
    """
    if raw is None:
        if country_code == ISRAEL_COUNTRY_CODE:
            return ISRAEL_TIMEZONE
        raise SeedImportError(MISSING_TIMEZONE_ERROR.format(country=country_code))
    _bounded(raw, "timezone", TIMEZONE_MAX_LENGTH)
    try:
        ZoneInfo(raw)
    except (ZoneInfoNotFoundError, ValueError) as exc:
        raise SeedImportError(INVALID_TIMEZONE_ERROR.format(value=raw)) from exc

    return raw


def parse_row_locale(row: dict[str, str]) -> RowLocale:
    """
    Parse ``country_code`` / ``state`` / ``postal_code`` / ``timezone``.

    Country and state are upper-cased (``us`` → ``US``). A blank country is Israel.
    A US postal code must be a 5-digit ZIP or ZIP+4.

    Parameters:
        row (dict[str, str]): The CSV row.

    Return:
        RowLocale: The validated locale.
    """
    country_code = (_cell(row, "country_code") or ISRAEL_COUNTRY_CODE).upper()
    if not _COUNTRY_CODE_PATTERN.match(country_code):
        raise SeedImportError(INVALID_COUNTRY_CODE_ERROR.format(value=country_code))
    state = _bounded(_cell(row, "state"), "state", STATE_MAX_LENGTH)
    postal_code = _bounded(_cell(row, "postal_code"), "postal_code", POSTAL_CODE_MAX_LENGTH)
    if country_code == US_COUNTRY_CODE and postal_code and not _US_ZIP_PATTERN.match(postal_code):
        raise SeedImportError(INVALID_US_POSTAL_CODE_ERROR.format(value=postal_code))

    return RowLocale(
        country_code=country_code,
        state=state.upper() if state else None,
        postal_code=postal_code,
        timezone=_parse_timezone(_cell(row, "timezone"), country_code),
    )


def parse_row_english_fields(row: dict[str, str]) -> dict[str, str]:
    """
    Map ``restaurant_name_en`` / ``address_en`` / ``website`` onto restaurant fields.

    Only non-blank cells are returned. A blank cell means "no opinion" and never clears
    a value a moderator entered — the same rule as ``google_business_place_id``.

    Parameters:
        row (dict[str, str]): The CSV row.

    Return:
        dict[str, str]: Restaurant attribute → value, for the non-blank cells only.
    """
    fields = {
        "name_en": _bounded(
            _cell(row, "restaurant_name_en"), "restaurant_name_en", NAME_EN_MAX_LENGTH
        ),
        "address_en": _bounded(_cell(row, "address_en"), "address_en", ADDRESS_EN_MAX_LENGTH),
        "website": _cell(row, "website"),
    }

    return {key: value for key, value in fields.items() if value is not None}


def parse_certificate_source(row: dict[str, str]) -> CertificateSource:
    """
    Parse ``certificate_source``; blank means ``official_list``.

    Parameters:
        row (dict[str, str]): The CSV row.

    Return:
        CertificateSource: OFFICIAL_LIST or RESTAURANT_CLAIM.
    """
    raw = (_cell(row, "certificate_source") or CertificateSource.OFFICIAL_LIST.value).lower()
    allowed = {source.value: source for source in SEED_CERTIFICATE_SOURCES}
    if raw not in allowed:
        raise SeedImportError(
            UNKNOWN_CERTIFICATE_SOURCE_ERROR.format(value=raw, allowed=sorted(allowed))
        )

    return allowed[raw]


def parse_claim_source_date(row: dict[str, str], label_dates: dict[str, dt.date]) -> dt.date | None:
    """
    Parse a restaurant claim's ``source_date``: when the claim was read.

    Accepts an ISO date (``2026-12-20``) or one of the corpus's own list labels.

    Parameters:
        row (dict[str, str]): The CSV row.
        label_dates (dict[str, dt.date]): Known list labels → earliest date.

    Return:
        dt.date | None: The date, or None when the cell is blank.
    """
    raw = _cell(row, "source_date")
    if raw is None:
        return None
    if raw in label_dates:
        return label_dates[raw]
    try:
        return dt.date.fromisoformat(raw)
    except ValueError as exc:
        raise SeedImportError(INVALID_SOURCE_DATE_ERROR.format(value=raw)) from exc


def parse_claim_source_url(row: dict[str, str]) -> str | None:
    """
    Read a restaurant claim's ``source_url``.

    Parameters:
        row (dict[str, str]): The CSV row.

    Return:
        str | None: The URL, or None when the cell is blank.
    """
    return _cell(row, "source_url")


def parse_row_claim(row: dict[str, str], label_dates: dict[str, dt.date]) -> RowClaim | None:
    """
    Parse ``certificate_source`` and, for a restaurant claim, its source URL and date.

    Parameters:
        row (dict[str, str]): The CSV row.
        label_dates (dict[str, dt.date]): Known list labels → earliest date.

    Return:
        RowClaim | None: The claim's traceability, or None for an official-list row.
    """
    if parse_certificate_source(row) is not CertificateSource.RESTAURANT_CLAIM:
        return None

    return RowClaim(
        source_url=parse_claim_source_url(row),
        source_date=parse_claim_source_date(row, label_dates),
    )
