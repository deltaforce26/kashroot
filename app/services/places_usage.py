"""Counts every billable Google API call, per day, SKU and place.

Fail-open by design: a counting error is logged and swallowed, so it can never break
the request that made the Google call. The database writer is a module-level function
(:func:`_write_count`) so tests can replace it and never need Postgres.
"""

from __future__ import annotations

import atexit
import datetime as dt
import logging
import queue
import threading
import time
from collections.abc import Callable

from sqlalchemy import text

from app.core.consts import ISRAEL_TZ
from app.db.session import session_scope
from app.services.places_usage_consts import (
    HOURS_FIELD_MARKER,
    LOG_GOOGLE_API_CALL,
    LOG_PLACES_USAGE_QUEUE_FULL,
    LOG_PLACES_USAGE_WRITE_FAILED,
    NO_PLACE_ID,
    PHOTO_NAME_PLACE_ID_INDEX,
    PHOTO_NAME_PREFIX,
    PHOTO_NAME_SEPARATOR,
    SKU_DETAILS_ENTERPRISE,
    SKU_DETAILS_IDS_ONLY,
    UPSERT_USAGE_SQL,
    USAGE_EXIT_FLUSH_TIMEOUT_S,
    USAGE_QUEUE_MAX_SIZE,
    USAGE_WORKER_THREAD_NAME,
)

logger = logging.getLogger(__name__)

Writer = Callable[[dt.date, str, str], None]

_queue: queue.Queue[tuple[dt.date, str, str]] = queue.Queue(maxsize=USAGE_QUEUE_MAX_SIZE)
_worker_lock = threading.Lock()
_worker: threading.Thread | None = None
_exit_hook_registered = False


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


def _drain_forever() -> None:
    """
    Worker loop: take queued increments and write them, swallowing every error.

    Return:
        None
    """
    while True:
        day, sku, place_id = _queue.get()
        try:
            _write_count(day, sku, place_id)
        except Exception as exc:  # noqa: BLE001 - counting must never break anything
            logger.warning(LOG_PLACES_USAGE_WRITE_FAILED, sku, place_id, exc)
        finally:
            _queue.task_done()


def _ensure_worker() -> None:
    """
    Start the single daemon writer thread (and the exit flush hook) on first use.

    Return:
        None
    """
    global _worker, _exit_hook_registered
    with _worker_lock:
        if _worker is not None and _worker.is_alive():
            return
        _worker = threading.Thread(
            target=_drain_forever, name=USAGE_WORKER_THREAD_NAME, daemon=True
        )
        _worker.start()
        if not _exit_hook_registered:
            atexit.register(flush, USAGE_EXIT_FLUSH_TIMEOUT_S)
            _exit_hook_registered = True


def flush(timeout_s: float | None = None) -> bool:
    """
    Wait until every queued increment has been written (or the bound elapses).

    Used by the atexit hook so short-lived CLI runs are counted, and by tests.

    Parameters:
        timeout_s (float | None): Maximum seconds to wait; ``None`` waits indefinitely.

    Return:
        bool: ``True`` when the queue drained, ``False`` on timeout.
    """
    deadline = None if timeout_s is None else time.monotonic() + timeout_s
    while _queue.unfinished_tasks:
        if deadline is not None and time.monotonic() >= deadline:
            return False
        time.sleep(0.005)

    return True


def record(sku: str, place_id: str = NO_PLACE_ID) -> None:
    """
    Count one billable Google call: log it and enqueue today's counter bump.

    Never raises and never touches the database on the caller's thread; a background
    worker performs the upsert. A full queue drops the count with a warning.

    Parameters:
        sku (str): The billing SKU key (see ``places_usage_consts``).
        place_id (str): The Google place id, or ``''`` when the call has none.

    Return:
        None
    """
    logger.info(LOG_GOOGLE_API_CALL, sku, place_id)
    try:
        _ensure_worker()
        _queue.put_nowait((today_il(), sku, place_id))
    except queue.Full:
        logger.warning(LOG_PLACES_USAGE_QUEUE_FULL, sku, place_id)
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
