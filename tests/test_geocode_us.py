"""Geocoding US (NY/NJ) rows beside Israeli ones — offline, stubbed provider."""

from __future__ import annotations

from typing import Any

import httpx
from sqlalchemy import select

from app.ingestion.geocode import (
    GoogleGeocoder,
    build_geocode_query,
    classify_response,
    geocode_restaurants,
)
from app.ingestion.normalize import restaurant_dedupe_key, slugify_city
from app.models import RecordState, Restaurant
from tests.test_geocode import StubGeocoder, ok_response

US_QUERY = "628 Avenue U, Brooklyn, NY, US"


def us_result(
    *,
    locality: str | None = None,
    sublocality: str | None = "Brooklyn",
    state: str = "NY",
    location_type: str = "ROOFTOP",
) -> dict[str, Any]:
    components: list[dict[str, Any]] = [
        {"long_name": "628", "short_name": "628", "types": ["street_number"]},
        {"long_name": "Avenue U", "short_name": "Avenue U", "types": ["route"]},
    ]
    if sublocality:
        components.append(
            {
                "long_name": sublocality,
                "short_name": sublocality,
                "types": ["political", "sublocality", "sublocality_level_1"],
            }
        )
    if locality:
        components.append(
            {"long_name": locality, "short_name": locality, "types": ["locality", "political"]}
        )
    components += [
        {
            "long_name": "New York" if state == "NY" else "New Jersey",
            "short_name": state,
            "types": ["administrative_area_level_1", "political"],
        },
        {"long_name": "United States", "short_name": "US", "types": ["country", "political"]},
    ]
    return {
        "address_components": components,
        "formatted_address": f"628 Avenue U, Brooklyn, {state} 11223, USA",
        "geometry": {"location": {"lat": 40.5975, "lng": -73.9707}, "location_type": location_type},
        "place_id": "ChIJus-test-place",
    }


def make_us_restaurant(session, **overrides: Any) -> Restaurant:
    values: dict[str, Any] = {
        "name_he": "Holy Toast",
        "address_he": "628 Avenue U",
        "city_he": "Brooklyn",
        "city_en": "Brooklyn",
        "country_code": "US",
        "state": "NY",
        "timezone": "America/New_York",
        "record_state": RecordState.LIST_VERIFIED,
        "needs_review": False,
    }
    values.update(overrides)
    values["dedupe_key"] = restaurant_dedupe_key(
        values["name_he"], values["city_he"], values["address_he"], "US", values["state"]
    )
    values["city_slug"] = slugify_city(values["city_en"], values["city_he"], "US", values["state"])
    restaurant = Restaurant(**values)
    session.add(restaurant)
    session.commit()
    return restaurant


def test_israeli_query_is_unchanged_so_its_cache_still_matches():
    assert build_geocode_query("רבי עקיבא 15", "בני ברק") == "רבי עקיבא 15, בני ברק"
    assert build_geocode_query("רבי עקיבא 15", "בני ברק", None, "IL") == "רבי עקיבא 15, בני ברק"


def test_us_query_carries_state_and_country():
    assert build_geocode_query("628 Avenue U", "Brooklyn", "NY", "US") == US_QUERY


def test_us_request_is_english_and_restricted_to_the_us():
    seen: dict[str, str] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen.update(dict(request.url.params))
        return httpx.Response(200, json=ok_response(us_result()))

    geocoder = GoogleGeocoder("KEY", delay_ms=0, transport=httpx.MockTransport(handler))
    geocoder.geocode(US_QUERY, country_code="US")

    assert seen["region"] == "us"
    assert seen["language"] == "en"
    assert seen["components"] == "country:US"


def test_brooklyn_as_sublocality_is_accepted():
    decision = classify_response(
        ok_response(us_result()), ("Brooklyn", "Brooklyn"), country_code="US", state="NY"
    )

    assert decision.accept
    assert decision.locality == "Brooklyn"


def test_manhattan_matches_googles_new_york_locality():
    result = us_result(locality="New York", sublocality="Manhattan")
    decision = classify_response(
        ok_response(result),
        ("Manhattan", "Manhattan"),
        city_slug="manhattan-ny-us",
        country_code="US",
        state="NY",
    )

    assert decision.accept


def test_same_city_name_in_another_state_is_refused():
    result = us_result(locality="Springfield", sublocality=None, state="MA")
    decision = classify_response(
        ok_response(result), ("Springfield", "Springfield"), country_code="US", state="NJ"
    )

    assert not decision.accept
    assert decision.reason == "state_mismatch"


def test_wrong_city_is_still_refused():
    result = us_result(locality="Paterson", sublocality=None, state="NJ")
    decision = classify_response(
        ok_response(result), ("Teaneck", "Teaneck"), country_code="US", state="NJ"
    )

    assert decision.reason == "city_mismatch"


def test_israeli_rows_ignore_sublocality():
    result = us_result(locality=None, sublocality="בני ברק", state="IL")
    decision = classify_response(ok_response(result), ("בני ברק", "Bnei Brak"))

    assert decision.reason == "no_locality"


def test_pipeline_geocodes_a_us_row_with_a_us_request(session):
    restaurant = make_us_restaurant(session)
    stub = StubGeocoder({US_QUERY: ok_response(us_result())})

    stats = geocode_restaurants(session, stub, dry_run=False, allow_api_calls=True)

    assert stub.calls == [US_QUERY]
    assert stub.countries == ["US"]
    assert stats.accepted == 1
    refreshed = session.scalar(select(Restaurant).where(Restaurant.id == restaurant.id))
    assert refreshed.geo is not None
    assert refreshed.needs_review is False


def test_places_text_search_uses_the_rows_country():
    from app.ingestion.places_resolve import build_search_text_body

    israeli = build_search_text_body("q", 32.0, 34.8)
    us = build_search_text_body("q", 40.6, -73.9, "US")

    assert (israeli["languageCode"], israeli["regionCode"]) == ("he", "IL")
    assert (us["languageCode"], us["regionCode"]) == ("en", "US")
