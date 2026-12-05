"""Pure-function tests for anonymous search-event logging: city, UA, client, time."""

from __future__ import annotations

import datetime as dt
import unittest

from app.match import Verdict
from app.services.search_events import (
    count_verdicts,
    haversine_km,
    parse_client,
    parse_user_agent,
    resolve_city,
    retention_cutoff,
    truncate_to_hour,
)
from app.services.search_events_consts import (
    LAUNCH_CITY_CENTERS,
    CitySource,
    ClientKind,
    DeviceType,
    OsFamily,
)

UA_IPHONE = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 "
    "(KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1"
)
UA_IPAD = (
    "Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X) AppleWebKit/605.1.15 "
    "(KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1"
)
UA_ANDROID_PHONE = (
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/124.0.0.0 Mobile Safari/537.36"
)
UA_ANDROID_TABLET = (
    "Mozilla/5.0 (Linux; Android 13; SM-X700) AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/124.0.0.0 Safari/537.36"
)
UA_WINDOWS = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/124.0.0.0 Safari/537.36"
)
UA_MAC = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 "
    "(KHTML, like Gecko) Version/17.4 Safari/605.1.15"
)
UA_LINUX = "Mozilla/5.0 (X11; Linux x86_64; rv:125.0) Gecko/20100101 Firefox/125.0"


class ResolveCityTests(unittest.TestCase):
    def test_explicit_city_wins_over_center(self) -> None:
        self.assertEqual(resolve_city("haifa", (31.7683, 35.2137)), ("haifa", CitySource.EXPLICIT))

    def test_center_inside_threshold(self) -> None:
        self.assertEqual(resolve_city(None, (31.77, 35.21)), ("jerusalem", CitySource.FROM_CENTER))

    def test_center_picks_nearest(self) -> None:
        self.assertEqual(resolve_city(None, (32.0807, 34.8338))[0], "bnei-brak")

    def test_center_outside_threshold_has_null_city(self) -> None:
        self.assertEqual(resolve_city(None, (32.3, 35.0)), (None, CitySource.FROM_CENTER))

    def test_unknown_explicit_city_is_not_stored(self) -> None:
        self.assertEqual(resolve_city("x" * 500, None), (None, CitySource.EXPLICIT))

    def test_launch_city_keys_are_corpus_slugs(self) -> None:
        self.assertEqual(
            set(LAUNCH_CITY_CENTERS),
            {"tel-aviv", "jerusalem", "bnei-brak", "haifa", "beer-sheva"},
        )

    def test_neither_is_none_source(self) -> None:
        self.assertEqual(resolve_city(None, None), (None, CitySource.NONE))

    def test_haversine_known_distance(self) -> None:
        self.assertAlmostEqual(haversine_km(32.0853, 34.7818, 31.7683, 35.2137), 54.0, delta=2.0)
        self.assertEqual(haversine_km(1.0, 1.0, 1.0, 1.0), 0.0)


class UserAgentTests(unittest.TestCase):
    def test_known_agents(self) -> None:
        cases = {
            UA_IPHONE: (DeviceType.MOBILE, OsFamily.IOS),
            UA_IPAD: (DeviceType.TABLET, OsFamily.IOS),
            UA_ANDROID_PHONE: (DeviceType.MOBILE, OsFamily.ANDROID),
            UA_ANDROID_TABLET: (DeviceType.TABLET, OsFamily.ANDROID),
            UA_WINDOWS: (DeviceType.DESKTOP, OsFamily.WINDOWS),
            UA_MAC: (DeviceType.DESKTOP, OsFamily.MACOS),
            UA_LINUX: (DeviceType.DESKTOP, OsFamily.LINUX),
        }
        for user_agent, expected in cases.items():
            with self.subTest(user_agent=user_agent):
                self.assertEqual(parse_user_agent(user_agent), expected)

    def test_empty_and_none(self) -> None:
        self.assertEqual(parse_user_agent(""), (DeviceType.UNKNOWN, OsFamily.OTHER))
        self.assertEqual(parse_user_agent(None), (DeviceType.UNKNOWN, OsFamily.OTHER))

    def test_unrecognised(self) -> None:
        self.assertEqual(parse_user_agent("curl/8.0"), (DeviceType.UNKNOWN, OsFamily.OTHER))


class MiscPureTests(unittest.TestCase):
    def test_client_whitelist(self) -> None:
        self.assertEqual(parse_client("web"), ClientKind.WEB)
        self.assertEqual(parse_client(" APP "), ClientKind.APP)
        self.assertEqual(parse_client("evil"), ClientKind.UNKNOWN)
        self.assertEqual(parse_client(None), ClientKind.UNKNOWN)

    def test_truncate_to_hour_is_utc(self) -> None:
        tz = dt.timezone(dt.timedelta(hours=2))
        moment = dt.datetime(2026, 12, 5, 10, 47, 12, 345, tzinfo=tz)
        self.assertEqual(truncate_to_hour(moment), dt.datetime(2026, 12, 5, 8, 0, tzinfo=dt.UTC))

    def test_count_verdicts(self) -> None:
        verdicts = [Verdict.MATCH, Verdict.UNKNOWN, Verdict.UNKNOWN, Verdict.NO_MATCH]
        self.assertEqual(count_verdicts(verdicts), (1, 2, 1))

    def test_retention_cutoff_clamps_day(self) -> None:
        now = dt.datetime(2026, 12, 5, 9, 0, tzinfo=dt.UTC)
        self.assertEqual(retention_cutoff(now), dt.datetime(2025, 12, 5, 9, 0, tzinfo=dt.UTC))
        leap = dt.datetime(2025, 2, 28, tzinfo=dt.UTC)
        self.assertEqual(retention_cutoff(leap), dt.datetime(2024, 2, 28, tzinfo=dt.UTC))
        month_end = dt.datetime(2025, 3, 31, tzinfo=dt.UTC)
        self.assertEqual(retention_cutoff(month_end).month, 3)
        jan = dt.datetime(2026, 1, 15, tzinfo=dt.UTC)
        self.assertEqual(retention_cutoff(jan), dt.datetime(2025, 1, 15, tzinfo=dt.UTC))


if __name__ == "__main__":
    unittest.main()
