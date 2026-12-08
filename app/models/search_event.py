"""Anonymous search-event log (see ``app.services.search_events``).

Deliberately holds no profile, coordinates, query text, User-Agent, IP or session id —
only coarse, hour-truncated aggregates-in-waiting.
"""

from __future__ import annotations

import datetime as dt
import uuid

from sqlalchemy import Boolean, CheckConstraint, DateTime, Index, Integer, String, text
from sqlalchemy.dialects.postgresql import UUID as PGUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base
from app.services.search_events_consts import (
    CK_CITY_SOURCE,
    CK_CLIENT,
    CK_DEVICE_TYPE,
    CK_OS_FAMILY,
    IX_CITY_SEARCHED_AT,
    IX_SEARCHED_AT,
    SEARCH_EVENTS_TABLE,
    CitySource,
    ClientKind,
    DeviceType,
    OsFamily,
)


def _in_list(column: str, enum: type) -> str:
    """
    Build a ``column IN ('a', 'b')`` check expression from a StrEnum.

    Parameters:
        column (str): Column name.
        enum (type): StrEnum whose values are allowed.

    Return:
        str: SQL boolean expression.
    """
    values = ", ".join(f"'{member.value}'" for member in enum)  # type: ignore[attr-defined]

    return f"{column} IN ({values})"


class SearchEvent(Base):
    __tablename__ = SEARCH_EVENTS_TABLE
    __table_args__ = (
        Index(IX_SEARCHED_AT, "searched_at"),
        Index(IX_CITY_SEARCHED_AT, "city_slug", "searched_at"),
        CheckConstraint(_in_list("city_source", CitySource), name=CK_CITY_SOURCE),
        CheckConstraint(_in_list("device_type", DeviceType), name=CK_DEVICE_TYPE),
        CheckConstraint(_in_list("os_family", OsFamily), name=CK_OS_FAMILY),
        CheckConstraint(_in_list("client", ClientKind), name=CK_CLIENT),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        PGUUID(as_uuid=True), primary_key=True, server_default=text("gen_random_uuid()")
    )
    #: UTC, truncated to the hour.
    searched_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    city_slug: Mapped[str | None] = mapped_column(String)
    city_source: Mapped[str] = mapped_column(String, nullable=False)
    had_query: Mapped[bool] = mapped_column(Boolean, nullable=False)
    total_results: Mapped[int] = mapped_column(Integer, nullable=False)
    match_count: Mapped[int] = mapped_column(Integer, nullable=False)
    unknown_count: Mapped[int] = mapped_column(Integer, nullable=False)
    no_match_count: Mapped[int] = mapped_column(Integer, nullable=False)
    device_type: Mapped[str] = mapped_column(String, nullable=False)
    os_family: Mapped[str] = mapped_column(String, nullable=False)
    client: Mapped[str] = mapped_column(String, nullable=False)


__all__ = ["SearchEvent"]
