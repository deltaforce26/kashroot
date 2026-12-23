"""Country-aware pieces of the geocoding pipeline.

Split out of ``app.ingestion.geocode`` (already past STANDARDS.md's file-size limit).
Israeli rows keep exactly the behaviour they had before US rows existed: the same
query string (so every cached response still matches), Hebrew results restricted to
Israel, and a locality check against ``locality`` / ``postal_town`` only.

US rows differ in three ways, all still exact-match and fail-safe:

* the query carries state and country (``628 Avenue U, Brooklyn, NY, US``), which also
  keeps their cache keys apart from any Israeli query;
* Google is asked in English, restricted to the row's own country;
* NYC boroughs come back as ``sublocality_level_1`` (Brooklyn, Queens) or as the
  locality ``New York`` (Manhattan), so those names count too, and the result's state
  (``administrative_area_level_1``) must equal the row's state.
"""

from __future__ import annotations

from typing import Any

from app.ingestion.normalize import normalize_text

ISRAEL_COUNTRY_CODE = "IL"
ISRAEL_LANGUAGE = "he"
OTHER_LANGUAGE = "en"
LOCALITY_TYPES = frozenset({"locality", "postal_town"})
NON_ISRAELI_LOCALITY_TYPES = LOCALITY_TYPES | {"sublocality_level_1"}
STATE_TYPE = "administrative_area_level_1"
QUERY_SEPARATOR = ", "

#: Curated US spellings Google uses for a seed city slug, on top of the city's own name.
US_CITY_LOCALITY_ALIASES: dict[str, frozenset[str]] = {
    "manhattan-ny-us": frozenset({"New York"}),
}


def is_israeli(country_code: str | None) -> bool:
    """
    Whether a row is Israeli (a null country predates the column and is Israeli).

    Parameters:
        country_code (str | None): ``Restaurant.country_code``.

    Return:
        bool: True for Israel.
    """
    return (country_code or ISRAEL_COUNTRY_CODE).upper() == ISRAEL_COUNTRY_CODE


def build_locale_query(
    address: str, city: str | None, state: str | None, country_code: str | None
) -> str:
    """
    Build the provider query (and cache key) for one normalized street address.

    Parameters:
        address (str): The normalized street address.
        city (str | None): The normalized city.
        state (str | None): ``Restaurant.state``.
        country_code (str | None): ``Restaurant.country_code``.

    Return:
        str: ``address, city`` for Israel (unchanged from before US support);
            ``address, city, state, country`` otherwise, blanks left out.
    """
    parts = [address, city]
    if not is_israeli(country_code):
        parts += [normalize_text(state), (country_code or "").upper()]

    return QUERY_SEPARATOR.join(part for part in parts if part)


def geocode_params(country_code: str | None) -> dict[str, str]:
    """
    The Geocoding API's region / language / components parameters for one country.

    Parameters:
        country_code (str | None): ``Restaurant.country_code``.

    Return:
        dict[str, str]: Request parameters, without the address or key.
    """
    country = (country_code or ISRAEL_COUNTRY_CODE).upper()
    language = ISRAEL_LANGUAGE if is_israeli(country) else OTHER_LANGUAGE

    return {"region": country.lower(), "language": language, "components": f"country:{country}"}


def result_place_names(result: dict[str, Any], country_code: str | None) -> list[str]:
    """
    The names in a Google result that may match the row's city, most specific first.

    Parameters:
        result (dict[str, Any]): One Geocoding API result.
        country_code (str | None): ``Restaurant.country_code``.

    Return:
        list[str]: ``long_name`` of each matching address component.
    """
    types_wanted = LOCALITY_TYPES if is_israeli(country_code) else NON_ISRAELI_LOCALITY_TYPES

    return [
        component.get("long_name")
        for component in result.get("address_components", [])
        if types_wanted & set(component.get("types", [])) and component.get("long_name")
    ]


def result_state(result: dict[str, Any]) -> str | None:
    """
    The state code (``short_name`` of ``administrative_area_level_1``) of a result.

    Parameters:
        result (dict[str, Any]): One Geocoding API result.

    Return:
        str | None: E.g. ``NY``, or None when the result names no state.
    """
    for component in result.get("address_components", []):
        if STATE_TYPE in component.get("types", []):
            return component.get("short_name")

    return None
