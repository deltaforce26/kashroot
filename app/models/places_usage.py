"""Daily counter of billable Google API calls (see ``app.services.places_usage``)."""

from __future__ import annotations

import datetime as dt

from sqlalchemy import Date, Integer, String, text
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class PlacesUsageDaily(Base):
    __tablename__ = "places_usage_daily"

    day: Mapped[dt.date] = mapped_column(Date, primary_key=True)
    sku: Mapped[str] = mapped_column(String, primary_key=True)
    #: ``''`` for calls with no single place (Text Search, Geocoding).
    place_id: Mapped[str] = mapped_column(
        String, primary_key=True, nullable=False, server_default=text("''")
    )
    count: Mapped[int] = mapped_column(Integer, nullable=False)


__all__ = ["PlacesUsageDaily"]
