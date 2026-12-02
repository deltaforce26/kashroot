"""Tests for the Google API usage counter, the photo-redirect field mask and the forecast."""

from __future__ import annotations

import datetime as dt
import queue
import unittest
from unittest import mock

import httpx

from app.core.consts import ISRAEL_TZ
from app.ingestion.geocode import GoogleGeocoder
from app.services import places_usage
from app.services.places import GooglePlacesClient, PlacesError, PlacesService
from app.services.places_cache import InMemoryPlacesCache
from app.services.places_consts import (
    CACHE_KEY_DETAILS_TEMPLATE,
    PLACES_FIELD_MASK,
    PLACES_PHOTOS_ONLY_FIELD_MASK,
)
from app.services.places_usage_consts import (
    SKU_DETAILS_ENTERPRISE,
    SKU_DETAILS_IDS_ONLY,
    SKU_GEOCODING,
    SKU_PLACE_PHOTO,
    SKU_TEXT_SEARCH_PRO,
)
from app.services.places_usage_report import (
    elapsed_days,
    forecast_month,
    repeat_stats,
    sku_cost_usd,
    total_cost_usd,
)

PLACE_ID = "abc123"
DETAILS_JSON = {"photos": [{"name": f"places/{PLACE_ID}/photos/p0"}]}


class RecorderMixin:
    """Patches the DB writer and captures what would have been written."""

    def setUp(self) -> None:  # noqa: N802
        self._writes: list[tuple[str, str]] = []
        patcher = mock.patch.object(
            places_usage, "_write_count", lambda day, sku, pid: self._writes.append((sku, pid))
        )
        patcher.start()
        self.addCleanup(patcher.stop)

    @property
    def writes(self) -> list[tuple[str, str]]:
        """The writes so far, after draining the background queue."""
        places_usage.flush(5)

        return self._writes


class ClientRecordingTests(RecorderMixin, unittest.TestCase):
    def _client(self, handler) -> GooglePlacesClient:
        return GooglePlacesClient("k", transport=httpx.MockTransport(handler))

    def test_details_full_mask_records_enterprise_once(self) -> None:
        client = self._client(lambda r: httpx.Response(200, json=DETAILS_JSON))
        client.place_details(PLACE_ID)
        self.assertEqual(self.writes, [(SKU_DETAILS_ENTERPRISE, PLACE_ID)])

    def test_details_photos_mask_records_ids_only_and_sends_mask(self) -> None:
        seen: list[str] = []

        def handler(request: httpx.Request) -> httpx.Response:
            seen.append(request.headers["X-Goog-FieldMask"])
            return httpx.Response(200, json=DETAILS_JSON)

        self._client(handler).place_details(PLACE_ID, PLACES_PHOTOS_ONLY_FIELD_MASK)
        self.assertEqual(seen, [PLACES_PHOTOS_ONLY_FIELD_MASK])
        self.assertEqual(self.writes, [(SKU_DETAILS_IDS_ONLY, PLACE_ID)])

    def test_photo_uri_records_place_photo_with_parsed_place_id(self) -> None:
        client = self._client(lambda r: httpx.Response(200, json={"photoUri": "https://x/p"}))
        client.photo_uri(f"places/{PLACE_ID}/photos/p0", 800)
        self.assertEqual(self.writes, [(SKU_PLACE_PHOTO, PLACE_ID)])

    def test_photo_without_uri_still_records_then_raises(self) -> None:
        client = self._client(lambda r: httpx.Response(200, json={}))
        with self.assertRaises(PlacesError):
            client.photo_uri(f"places/{PLACE_ID}/photos/p0", 800)
        self.assertEqual(self.writes, [(SKU_PLACE_PHOTO, PLACE_ID)])

    def test_search_text_records_once_without_place_id(self) -> None:
        client = self._client(lambda r: httpx.Response(200, json={"places": []}))
        client.search_text({"textQuery": "x"})
        self.assertEqual(self.writes, [(SKU_TEXT_SEARCH_PRO, "")])

    def test_failed_responses_record_nothing(self) -> None:
        client = self._client(lambda r: httpx.Response(500))
        for call in (
            lambda: client.place_details(PLACE_ID),
            lambda: client.photo_uri("places/a/photos/b", 800),
            lambda: client.search_text({}),
        ):
            with self.assertRaises(Exception):  # noqa: B017
                call()
        self.assertEqual(self.writes, [])

    def test_geocode_records_once_on_http_success_only(self) -> None:
        ok = GoogleGeocoder(
            "k",
            delay_ms=0,
            transport=httpx.MockTransport(
                lambda r: httpx.Response(200, json={"status": "OK", "results": []})
            ),
        )
        ok.geocode("tel aviv")
        self.assertEqual(self.writes, [(SKU_GEOCODING, "")])

        self.writes.clear()
        bad = GoogleGeocoder(
            "k", delay_ms=0, transport=httpx.MockTransport(lambda r: httpx.Response(403))
        )
        with self.assertRaises(Exception):  # noqa: B017
            bad.geocode("x")
        self.assertEqual(self.writes, [])


class RecordFailOpenTests(unittest.TestCase):
    def test_failing_writer_does_not_raise(self) -> None:
        def boom(day: dt.date, sku: str, place_id: str) -> None:
            raise RuntimeError("db down")

        with mock.patch.object(places_usage, "_write_count", boom):
            places_usage.record(SKU_PLACE_PHOTO, PLACE_ID)
            self.assertTrue(places_usage.flush(5))

    def test_full_queue_drops_without_raising(self) -> None:
        with mock.patch.object(places_usage._queue, "put_nowait", side_effect=queue.Full):
            places_usage.record(SKU_PLACE_PHOTO, PLACE_ID)

    def test_place_id_parsing(self) -> None:
        self.assertEqual(places_usage.place_id_from_photo_name("places/Z/photos/1"), "Z")
        self.assertEqual(places_usage.place_id_from_photo_name("garbage"), "")


class FakeClient:
    def __init__(self) -> None:
        self.masks: list[str] = []

    def place_details(self, place_id: str, field_mask: str = PLACES_FIELD_MASK) -> dict:
        self.masks.append(field_mask)
        return DETAILS_JSON

    def photo_uri(self, photo_name: str, max_width_px: int) -> str:
        return "https://x/p"


class PhotoRedirectMaskTests(unittest.TestCase):
    def test_cold_cache_sends_photos_only_mask_then_reuses_it(self) -> None:
        client = FakeClient()
        service = PlacesService(client=client, cache=InMemoryPlacesCache())
        self.assertEqual(service.photo_redirect_uri(PLACE_ID, 0, 800), "https://x/p")
        self.assertEqual(service.photo_redirect_uri(PLACE_ID, 0, 400), "https://x/p")
        self.assertEqual(client.masks, [PLACES_PHOTOS_ONLY_FIELD_MASK])

    def test_cached_full_details_are_reused_for_photos(self) -> None:
        client = FakeClient()
        cache = InMemoryPlacesCache()
        cache.set(CACHE_KEY_DETAILS_TEMPLATE.format(place_id=PLACE_ID), DETAILS_JSON, 600)
        service = PlacesService(client=client, cache=cache)
        self.assertEqual(service.photo_redirect_uri(PLACE_ID, 0, 800), "https://x/p")
        self.assertEqual(client.masks, [])

    def test_enrichment_keeps_full_mask(self) -> None:
        client = FakeClient()
        PlacesService(client=client, cache=InMemoryPlacesCache()).enrichment(
            __import__("uuid").uuid4(), PLACE_ID
        )
        self.assertEqual(client.masks, [PLACES_FIELD_MASK])


class ForecastTests(unittest.TestCase):
    def test_cost_respects_free_tier(self) -> None:
        self.assertEqual(sku_cost_usd(SKU_PLACE_PHOTO, 1000), 0.0)
        self.assertAlmostEqual(sku_cost_usd(SKU_PLACE_PHOTO, 3000), 14.0)
        self.assertEqual(sku_cost_usd(SKU_DETAILS_IDS_ONLY, 10**6), 0.0)
        self.assertAlmostEqual(sku_cost_usd(SKU_DETAILS_ENTERPRISE, 2500), 30.0)

    def test_straight_line_projection_uses_month_length(self) -> None:
        result = forecast_month({SKU_PLACE_PHOTO: 1000}, elapsed=10, month_length=30)
        self.assertEqual(result[0].projected, 3000)
        self.assertAlmostEqual(result[0].projected_cost_usd, 14.0)
        feb = forecast_month({SKU_PLACE_PHOTO: 100}, elapsed=14, month_length=28)
        self.assertEqual(feb[0].projected, 200)

    def test_total_and_zero_elapsed_guard(self) -> None:
        result = forecast_month(
            {SKU_PLACE_PHOTO: 3000, SKU_DETAILS_ENTERPRISE: 2000}, elapsed=0, month_length=30
        )
        self.assertEqual({f.sku: f.projected for f in result}[SKU_PLACE_PHOTO], 3000 * 30 * 24)
        self.assertGreater(total_cost_usd(result), 0)

    def test_elapsed_days_counts_today_fractionally_in_israel_time(self) -> None:
        month = dt.date(2026, 12, 1)
        noon = dt.datetime(2026, 12, 2, 12, 0, tzinfo=ISRAEL_TZ)
        self.assertAlmostEqual(elapsed_days(month, noon), 1.5)
        utc_noon = dt.datetime(2026, 12, 2, 10, 0, tzinfo=dt.UTC)
        self.assertAlmostEqual(elapsed_days(month, utc_noon), 1.5)
        past = dt.datetime(2027, 1, 5, 12, 0, tzinfo=ISRAEL_TZ)
        self.assertEqual(elapsed_days(month, past), 31)
        future = dt.datetime(2026, 11, 5, 12, 0, tzinfo=ISRAEL_TZ)
        self.assertGreater(elapsed_days(month, future), 0)

    def test_repeat_stats_ignore_blank_place_and_count_extra_calls(self) -> None:
        d1, d2 = dt.date(2026, 12, 1), dt.date(2026, 12, 2)
        rows = [
            (d1, SKU_PLACE_PHOTO, "a", 3),
            (d1, SKU_PLACE_PHOTO, "b", 1),
            (d2, SKU_PLACE_PHOTO, "a", 2),
            (d1, SKU_GEOCODING, "", 50),
        ]
        stats = repeat_stats(rows)
        self.assertEqual(len(stats), 1)
        self.assertEqual(stats[0].sku, SKU_PLACE_PHOTO)
        self.assertEqual(stats[0].avoidable_calls, 3)
        self.assertAlmostEqual(stats[0].avg_distinct_places_per_day, 1.5)


if __name__ == "__main__":
    unittest.main()
