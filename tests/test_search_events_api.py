"""Endpoint tests: ``POST /v1/search`` logs one anonymous row on page 1 only, never
breaks search, never stores forbidden fields; admin stats; purge CLI.

unittest classes run under pytest so they can reuse the SQLite ``session`` fixture.
"""

from __future__ import annotations

import datetime as dt
import unittest
import uuid
from unittest import mock

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import inspect, select
from typer.testing import CliRunner

from app.cli import app as cli_app
from app.core.config import settings
from app.db.session import get_session
from app.main import create_app
from app.models import RecordState, Restaurant, RestaurantStatus, SearchEvent
from app.services import search_events as search_events_module

SECRET_QUERY = "sekret-shawarma-query"
SECRET_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) Mobile/15E148 Safari/604.1"
ADMIN = {"Authorization": "Bearer tok-admin"}
EXPECTED_COLUMNS = {
    "id",
    "searched_at",
    "city_slug",
    "city_source",
    "had_query",
    "total_results",
    "match_count",
    "unknown_count",
    "no_match_count",
    "device_type",
    "os_family",
    "client",
}


def make_restaurant(session, name: str) -> Restaurant:
    restaurant = Restaurant(
        dedupe_key=f"test:{uuid.uuid4().hex}",
        name_he=name,
        city_he="ירושלים",
        city_slug="jerusalem",
        record_state=RecordState.LIST_VERIFIED,
        needs_review=False,
        corroboration_count=1,
        status=RestaurantStatus.OPEN,
        amenities={},
    )
    session.add(restaurant)
    session.flush()

    return restaurant


class SearchEventApiTests(unittest.TestCase):
    @pytest.fixture(autouse=True)
    def _inject(self, session, monkeypatch) -> None:
        self.session = session
        monkeypatch.setattr(settings, "admin_api_tokens", {"tok-admin": "admin"})
        application = create_app()

        def _override_session():
            yield session
            session.commit()

        application.dependency_overrides[get_session] = _override_session
        with TestClient(application) as test_client:
            self.client = test_client
            yield

    def _events(self) -> list[SearchEvent]:
        return list(self.session.scalars(select(SearchEvent)).all())

    def _search(self, **body) -> dict:
        payload = {"profile": {}, **body}
        response = self.client.post(
            "/v1/search",
            json=payload,
            headers={"User-Agent": SECRET_UA, "X-Kashroot-Client": "web"},
        )
        self.assertEqual(response.status_code, 200)

        return response.json()

    def test_page_one_logs_one_row_with_counts(self) -> None:
        make_restaurant(self.session, "א")
        make_restaurant(self.session, "ב")
        self.session.commit()
        body = self._search(city="jerusalem", query="א", page_size=1)
        self.assertEqual(body["total"], 1)
        (event,) = self._events()
        self.assertEqual(event.city_slug, "jerusalem")
        self.assertEqual(event.city_source, "explicit")
        self.assertTrue(event.had_query)
        self.assertEqual(event.total_results, 1)
        self.assertEqual(event.match_count + event.unknown_count + event.no_match_count, 1)
        self.assertEqual(
            (event.device_type, event.os_family, event.client), ("mobile", "ios", "web")
        )
        self.assertEqual(event.searched_at.minute, 0)

    def test_counts_cover_whole_result_set_not_page(self) -> None:
        for name in ("א", "ב", "ג"):
            make_restaurant(self.session, name)
        self.session.commit()
        self._search(page_size=1)
        (event,) = self._events()
        self.assertEqual(event.total_results, 3)
        self.assertEqual(event.unknown_count, 3)

    def test_page_two_not_logged(self) -> None:
        for name in ("א", "ב"):
            make_restaurant(self.session, name)
        self.session.commit()
        self._search(page=2, page_size=1)
        self.assertEqual(self._events(), [])

    def test_no_city_no_center_is_none_source(self) -> None:
        self._search()
        (event,) = self._events()
        self.assertEqual(
            (event.city_slug, event.city_source, event.had_query), (None, "none", False)
        )

    def test_logging_failure_does_not_break_search(self) -> None:
        make_restaurant(self.session, "א")
        self.session.commit()
        with mock.patch.object(
            search_events_module, "SearchEvent", side_effect=RuntimeError("boom")
        ):
            with self.assertLogs(search_events_module.logger, level="WARNING"):
                body = self._search()
        self.assertEqual(body["total"], 1)
        self.assertEqual(self._events(), [])

    def test_failing_flush_is_rolled_back_to_savepoint(self) -> None:
        make_restaurant(self.session, "א")
        self.session.commit()
        with mock.patch.object(self.session, "begin_nested", side_effect=RuntimeError("db down")):
            with self.assertLogs(search_events_module.logger, level="WARNING"):
                body = self._search()
        self.assertEqual(body["total"], 1)

    def test_no_forbidden_data_stored(self) -> None:
        make_restaurant(self.session, SECRET_QUERY)
        self.session.commit()
        self._search(
            query=SECRET_QUERY,
            city="jerusalem",
            profile={"certifier_whitelist": []},
        )
        columns = {c["name"] for c in inspect(self.session.get_bind()).get_columns("search_events")}
        self.assertEqual(columns, EXPECTED_COLUMNS)
        (event,) = self._events()
        stored = " ".join(str(getattr(event, name)) for name in EXPECTED_COLUMNS)
        for forbidden in (
            SECRET_QUERY,
            SECRET_UA,
            "31.77",
            "35.21",
            "iPhone",
            "17_4",
            "testclient",
        ):
            self.assertNotIn(forbidden, stored)

    def test_unknown_client_header_is_whitelisted(self) -> None:
        self.client.post("/v1/search", json={"profile": {}}, headers={"X-Kashroot-Client": "x"})
        (event,) = self._events()
        self.assertEqual(event.client, "unknown")

    def test_admin_stats_per_city_and_device(self) -> None:
        self._search(city="jerusalem")
        self._search(city="jerusalem")
        today = dt.datetime.now(dt.UTC).date().isoformat()
        params = {"from": today, "to": today}
        self.assertEqual(
            self.client.get("/api/admin/stats/searches", params=params).status_code, 401
        )
        response = self.client.get("/api/admin/stats/searches", params=params, headers=ADMIN)
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertEqual(data["total"], 2)
        self.assertEqual(
            data["rows"], [{"city_slug": "jerusalem", "device_type": "mobile", "searches": 2}]
        )
        bad = self.client.get(
            "/api/admin/stats/searches", params={"from": today, "to": "2000-01-01"}, headers=ADMIN
        )
        self.assertEqual(bad.status_code, 422)

    def _add_event(self, city: str | None, match_count: int, total: int, **overrides) -> None:
        fields = {
            "searched_at": dt.datetime.now(dt.UTC).replace(minute=0, second=0, microsecond=0),
            "city_slug": city,
            "city_source": "explicit",
            "had_query": False,
            "total_results": total,
            "match_count": match_count,
            "unknown_count": total - match_count,
            "no_match_count": 0,
            "device_type": "mobile",
            "os_family": "ios",
            "client": "web",
        }
        self.session.add(SearchEvent(**{**fields, **overrides}))

    def test_admin_stats_insights_aggregates(self) -> None:
        self._add_event("jerusalem", 4, 10)
        self._add_event("jerusalem", 0, 0, device_type="desktop", os_family="windows")
        self._add_event("haifa", 2, 2, client="app")
        self._add_event(None, 0, 0, device_type="unknown", os_family="other", client="unknown")
        self._add_event(
            "jerusalem",
            1,
            1,
            searched_at=dt.datetime.now(dt.UTC) - dt.timedelta(days=2),
        )
        self.session.commit()
        today = dt.datetime.now(dt.UTC).date()
        params = {"from": (today - dt.timedelta(days=3)).isoformat(), "to": today.isoformat()}
        data = self.client.get("/api/admin/stats/searches", params=params, headers=ADMIN).json()
        self.assertEqual(data["total"], 5)
        self.assertEqual(
            data["cities"][0],
            {
                "city_slug": "jerusalem",
                "searches": 3,
                "avg_match_count": 5 / 3,
                "zero_match_searches": 1,
                "avg_total_results": 11 / 3,
            },
        )
        self.assertEqual([c["city_slug"] for c in data["cities"]], ["jerusalem", "haifa", None])
        self.assertEqual(data["cities"][2]["zero_match_searches"], 1)
        self.assertEqual(data["devices"][0], {"value": "mobile", "searches": 3})
        self.assertEqual(sum(r["searches"] for r in data["os_families"]), 5)
        self.assertEqual({r["value"]: r["searches"] for r in data["clients"]}["app"], 1)
        self.assertEqual(
            data["by_day"],
            [
                {"day": (today - dt.timedelta(days=2)).isoformat(), "searches": 1},
                {"day": today.isoformat(), "searches": 4},
            ],
        )

    def test_admin_stats_empty_range(self) -> None:
        today = dt.datetime.now(dt.UTC).date().isoformat()
        params = {"from": today, "to": today}
        data = self.client.get("/api/admin/stats/searches", params=params, headers=ADMIN).json()
        self.assertEqual(data["total"], 0)
        for key in ("rows", "cities", "devices", "os_families", "clients", "by_day"):
            self.assertEqual(data[key], [])


class PurgeCommandTests(unittest.TestCase):
    @pytest.fixture(autouse=True)
    def _inject(self, session) -> None:
        self.session = session

    def _seed(self) -> None:
        now = dt.datetime.now(dt.UTC)
        for age_days in (10, 400, 800):
            self.session.add(
                SearchEvent(
                    searched_at=now - dt.timedelta(days=age_days),
                    city_slug=None,
                    city_source="none",
                    had_query=False,
                    total_results=0,
                    match_count=0,
                    unknown_count=0,
                    no_match_count=0,
                    device_type="unknown",
                    os_family="other",
                    client="unknown",
                )
            )
        self.session.commit()

    def _run(self, *args: str):
        from contextlib import contextmanager

        @contextmanager
        def _scope():
            yield self.session
            self.session.commit()

        with mock.patch("app.db.session.session_scope", _scope):
            return CliRunner().invoke(cli_app, ["purge-search-events", *args])

    def test_dry_run_deletes_nothing(self) -> None:
        self._seed()
        result = self._run()
        self.assertEqual(result.exit_code, 0, result.output)
        self.assertIn("would delete 2", result.output)
        self.assertEqual(len(self.session.scalars(select(SearchEvent)).all()), 3)

    def test_apply_deletes_only_expired(self) -> None:
        self._seed()
        result = self._run("--apply")
        self.assertEqual(result.exit_code, 0, result.output)
        self.assertIn("deleted 2", result.output)
        self.assertEqual(len(self.session.scalars(select(SearchEvent)).all()), 1)


if __name__ == "__main__":
    unittest.main()
