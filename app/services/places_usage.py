"""Counts every billable Google API call, per day, SKU and place.

Fail-open by design: a counting error is logged and swallowed, so it can never break
the request that made the Google call. The database writer is a module-level function
(:func:`_write_count`) so tests can replace it and never need Postgres.
"""

from __future__ import annotations

import datetime as dt
import logging
from collections.abc import Callable

from sqlalchemy import text

from app.api.admin.consts import ISRAEL_TZ
from app.db.session import session_scope
from app.services.places_usage_consts import (
    HOURS_FIELD_MARKER,
    LOG_GOOGLE_API_CALL,
    LOG_PLACES_USAGE_WRITE_FAILED,
    NO_PLACE_ID,
    PHOTO_NAME_PLACE_ID_INDEX,
    PHOTO_NAME_PREFIX,
    PHOTO_NAME_SEPARATOR,
    SKU_DETAILS_ENTERPRISE,
    SKU_DETAILS_IDS_ONLY,
    UPSERT_USAGE_SQL,
)

logger = logging.getLogger(__name__)

Writer = Callable[[dt.date, str, str], None]


def today_il() -> dt.date:
    """
    Today's date in Israel local time.

    Return:
        dt.date: The current Israel-local calendar day.
    """
    return dt.datetime.now(ISRAEL_TZ).date()


def _write_count(day: dt.date, sku: str, place_id: str) -> None:
    """
    Upsert ``count + 1`` for ``(day, sku, place_id)`` in its own short session.

    Parameters:
        day (dt.date): The Israel-local day.
        sku (str): The billing SKU key.
        place_id (str): The Google place id, or ``''``.

    Return:
        None
    """
    with session_scope() as session:
        session.execute(text(UPSERT_USAGE_SQL), {"day": day, "sku": sku, "place_id": place_id})


def record(sku: str, place_id: str = NO_PLACE_ID) -> None:
    """
    Count one billable Google call: log it and bump today's counter. Never raises.

    Parameters:
        sku (str): The billing SKU key (see ``places_usage_consts``).
        place_id (str): The Google place id, or ``''`` when the call has none.

    Return:
        None
    """
    logger.info(LOG_GOOGLE_API_CALL, sku, place_id)
    try:
        _write_count(today_il(), sku, place_id)
    except Exception as exc:  # noqa: BLE001 - counting must never break a request
        logger.warning(LOG_PLACES_USAGE_WRITE_FAILED, sku, place_id, exc)


def details_sku(field_mask: str) -> str:
    """
    Pick the Place Details SKU a field mask bills at.

    Parameters:
        field_mask (str): The ``X-Goog-FieldMask`` value.

    Return:
        str: Enterprise when any hours field is requested, otherwise IDs Only.
    """
    if HOURS_FIELD_MARKER in field_mask:
        return SKU_DETAILS_ENTERPRISE

    return SKU_DETAILS_IDS_ONLY


def place_id_from_photo_name(photo_name: str) -> str:
    """
    Extract the place id from ``places/{place_id}/photos/{photo_id}``.

    Parameters:
        photo_name (str): A ``photos[].name`` value.

    Return:
        str: The place id, or ``''`` when the name has an unexpected shape.
    """
    parts = photo_name.split(PHOTO_NAME_SEPARATOR)
    if not photo_name.startswith(PHOTO_NAME_PREFIX) or len(parts) <= PHOTO_NAME_PLACE_ID_INDEX:
        return NO_PLACE_ID

    return parts[PHOTO_NAME_PLACE_ID_INDEX]
