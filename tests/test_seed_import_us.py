"""Seed import of US (NY/NJ) rows beside Israeli ones (SQLite-backed — see conftest).

Covers the optional locale / English / claim columns, ``restaurant_claim``
certificates, cross-country dedupe keys and city slugs, header validation, and that a
corpus with none of the new columns imports exactly as before.
"""

from __future__ import annotations

import csv
import datetime as dt
from pathlib import Path
from unittest import mock

import pytest
from sqlalchemy import select

from app.ingestion import seed_import
from app.ingestion.seed_import import SeedImportError, import_seed
from app.models import (
    Certificate,
    CertificateSource,
    CertificateState,
    CertifierType,
    Restaurant,
)

BASE_COLUMNS = [
    "restaurant_name_he",
    "address_he",
    "city_he",
    "city_en",
    "phone",
    "business_type_he",
    "diet_type",
    "certifier_ids",
    "corroboration_count",
    "source_documents",
    "source_date",
    "record_state",
    "needs_review",
    "notes",
]
US_COLUMNS = [
    *BASE_COLUMNS,
    "source_url",
    "country_code",
    "state",
    "postal_code",
    "timezone",
    "restaurant_name_en",
    "address_en",
    "website",
    "certificate_source",
]

#: A stand-in US certifier, so these tests don't depend on which US certifiers the
#: real CERTIFIER_SEED will eventually carry.
TEST_US_CERTIFIER = "test_us_certifier"
CLAIM_URL = "https://example-kosher-deli.test/kosher"


@pytest.fixture(autouse=True)
def _us_certifier():
    """Register the stand-in US certifier for the duration of each test."""
    spec = {
        "name_he": "Test US Certifier",
        "name_en": "Test US Certifier",
        "type": CertifierType.PRIVATE,
    }
    with mock.patch.dict(seed_import.CERTIFIER_SEED, {TEST_US_CERTIFIER: spec}):
        yield


def _israeli_row(**overrides: str) -> dict[str, str]:
    row = {
        "restaurant_name_he": "מסעדת בדיקה",
        "address_he": "הרצל 1",
        "city_he": "אשקלון",
        "city_en": "Ashkelon",
        "phone": "0500000000",
        "business_type_he": "מסעדה בשרית",
        "diet_type": "meat",
        "certifier_ids": "badatz_eda_haredit",
        "corroboration_count": "1",
        "source_documents": "eda_haredit_south_poster",
        "source_date": "Summer 5786 (2026)",
        "record_state": "LIST_VERIFIED",
        "needs_review": "FALSE",
        "notes": "",
    }
    row.update(overrides)
    return row


def _us_row(**overrides: str) -> dict[str, str]:
    row = {
        "restaurant_name_he": "Kosher Deli",
        "address_he": "100 Main St",
        "city_he": "Teaneck",
        "city_en": "Teaneck",
        "phone": "+12015550100",
        "business_type_he": "Restaurant",
        "diet_type": "meat",
        "certifier_ids": TEST_US_CERTIFIER,
        "corroboration_count": "1",
        "source_documents": "",
        "source_date": "2026-12-20",
        "record_state": "LIST_VERIFIED",
        "needs_review": "FALSE",
        "notes": "",
        "source_url": CLAIM_URL,
        "country_code": "US",
        "state": "NJ",
        "postal_code": "07666",
        "timezone": "America/New_York",
        "restaurant_name_en": "Kosher Deli",
        "address_en": "100 Main St",
        "website": "https://example-kosher-deli.test",
        "certificate_source": "restaurant_claim",
    }
    row.update(overrides)
    return row


def _write(tmp_path: Path, rows: list[dict[str, str]], columns: list[str] = US_COLUMNS) -> Path:
    path = tmp_path / "corpus.csv"
    with path.open("w", encoding="utf-8-sig", newline="") as fh:
        writer = csv.DictWriter(fh, fieldnames=columns, extrasaction="ignore")
        writer.writeheader()
        writer.writerows([{c: row.get(c, "") for c in columns} for row in rows])
    return path


def _restaurants(session) -> list[Restaurant]:
    return list(session.scalars(select(Restaurant).order_by(Restaurant.dedupe_key)))


# ------------------------------------------------------------------ US restaurant rows


def test_us_row_stores_locale_and_english_fields(session, tmp_path):
    import_seed(session, _write(tmp_path, [_us_row()]), dry_run=False, actor="pytest")

    restaurant = session.scalar(select(Restaurant))
    assert restaurant.country_code == "US"
    assert restaurant.state == "NJ"
    assert restaurant.postal_code == "07666"
    assert restaurant.timezone == "America/New_York"
    assert restaurant.name_he == "Kosher Deli"
    assert restaurant.name_en == "Kosher Deli"
    assert restaurant.address_en == "100 Main St"
    assert restaurant.website == "https://example-kosher-deli.test"
    assert restaurant.city_slug == "teaneck-nj-us"
    assert restaurant.dedupe_key == "us|nj|kosher deli|teaneck|100 main st"


def test_country_and_state_are_upper_cased(session, tmp_path):
    csv_path = _write(tmp_path, [_us_row(country_code="us", state="nj")])
    import_seed(session, csv_path, dry_run=False, actor="pytest")

    restaurant = session.scalar(select(Restaurant))
    assert (restaurant.country_code, restaurant.state) == ("US", "NJ")


def test_israeli_row_in_the_new_schema_defaults_to_israel(session, tmp_path):
    import_seed(session, _write(tmp_path, [_israeli_row()]), dry_run=False, actor="pytest")

    restaurant = session.scalar(select(Restaurant))
    assert restaurant.country_code == "IL"
    assert restaurant.state is None
    assert restaurant.timezone == "Asia/Jerusalem"
    assert restaurant.city_slug == "ashkelon"
    assert restaurant.dedupe_key == "מסעדת בדיקה|אשקלון|הרצל 1"


def test_same_city_name_in_two_states_never_collides(session, tmp_path):
    rows = [
        _us_row(city_he="Springfield", city_en="Springfield", state="NJ"),
        _us_row(city_he="Springfield", city_en="Springfield", state="NY"),
    ]
    import_seed(session, _write(tmp_path, rows), dry_run=False, actor="pytest")

    restaurants = _restaurants(session)
    assert len(restaurants) == 2
    assert {r.city_slug for r in restaurants} == {"springfield-nj-us", "springfield-ny-us"}
    assert len({r.dedupe_key for r in restaurants}) == 2


def test_same_name_city_address_in_israel_and_us_are_two_records(session, tmp_path):
    rows = [
        _israeli_row(restaurant_name_he="Deli", address_he="Main 1", city_he="X", city_en="X"),
        _us_row(restaurant_name_he="Deli", address_he="Main 1", city_he="X", city_en="X"),
    ]
    import_seed(session, _write(tmp_path, rows), dry_run=False, actor="pytest")

    restaurants = _restaurants(session)
    assert len(restaurants) == 2
    assert {r.city_slug for r in restaurants} == {"x", "x-nj-us"}


def test_us_zip_without_its_leading_zero_is_refused(session, tmp_path):
    csv_path = _write(tmp_path, [_us_row(postal_code="7666")])

    with pytest.raises(SeedImportError, match="leading 0"):
        import_seed(session, csv_path, dry_run=True, actor="pytest")


def test_us_zip_plus_four_is_accepted(session, tmp_path):
    import_seed(
        session,
        _write(tmp_path, [_us_row(postal_code="07666-1234")]),
        dry_run=False,
        actor="pytest",
    )

    assert session.scalar(select(Restaurant)).postal_code == "07666-1234"


def test_non_israeli_row_without_timezone_is_refused(session, tmp_path):
    csv_path = _write(tmp_path, [_us_row(timezone="")])

    with pytest.raises(SeedImportError, match="timezone"):
        import_seed(session, csv_path, dry_run=False, actor="pytest")


def test_invalid_timezone_is_refused(session, tmp_path):
    csv_path = _write(tmp_path, [_us_row(timezone="America/Nowhere")])

    with pytest.raises(SeedImportError, match="timezone"):
        import_seed(session, csv_path, dry_run=False, actor="pytest")


def test_invalid_country_code_is_refused(session, tmp_path):
    csv_path = _write(tmp_path, [_us_row(country_code="USA")])

    with pytest.raises(SeedImportError, match="country_code"):
        import_seed(session, csv_path, dry_run=False, actor="pytest")


def test_blank_english_cells_never_clear_a_moderators_values(session, tmp_path):
    csv_path = _write(tmp_path, [_israeli_row()])
    import_seed(session, csv_path, dry_run=False, actor="pytest")
    restaurant = session.scalar(select(Restaurant))
    restaurant.name_en = "Test Restaurant"
    restaurant.website = "https://moderator-entered.test"
    session.commit()

    stats = import_seed(session, csv_path, dry_run=False, actor="pytest")

    refreshed = session.get(Restaurant, restaurant.id)
    assert refreshed.name_en == "Test Restaurant"
    assert refreshed.website == "https://moderator-entered.test"
    assert stats.restaurants_unchanged == 1


def test_address_en_on_a_multi_branch_row_is_refused(session, tmp_path):
    csv_path = _write(tmp_path, [_us_row(address_he="100 Main St / 200 Oak Ave")])

    with pytest.raises(SeedImportError, match="address_en"):
        import_seed(session, csv_path, dry_run=False, actor="pytest")


# ------------------------------------------------------------ restaurant_claim certs


def test_restaurant_claim_is_active_with_traceability_but_no_verification(session, tmp_path):
    import_seed(session, _write(tmp_path, [_us_row()]), dry_run=False, actor="pytest")

    certificate = session.scalar(select(Certificate))
    assert certificate.source is CertificateSource.RESTAURANT_CLAIM
    assert certificate.state is CertificateState.ACTIVE
    assert certificate.source_url == CLAIM_URL
    assert certificate.source_date == dt.date(2026, 12, 20)
    assert certificate.verified_at is None
    assert certificate.valid_from is None
    assert certificate.source_document_id is None


def test_restaurant_claim_never_dated_from_a_cited_list(session, tmp_path):
    row = _us_row(source_documents="eda_haredit_south_poster")
    import_seed(session, _write(tmp_path, [row]), dry_run=False, actor="pytest")

    certificate = session.scalar(select(Certificate))
    assert certificate.verified_at is None
    assert certificate.source_document_id is None


def test_restaurant_claim_needing_review_is_pending(session, tmp_path):
    csv_path = _write(tmp_path, [_us_row(needs_review="TRUE")])
    import_seed(session, csv_path, dry_run=False, actor="pytest")

    certificate = session.scalar(select(Certificate))
    assert certificate.source is CertificateSource.RESTAURANT_CLAIM
    assert certificate.state is CertificateState.PENDING


def test_restaurant_claim_with_bad_source_date_is_refused(session, tmp_path):
    csv_path = _write(tmp_path, [_us_row(source_date="last week")])

    with pytest.raises(SeedImportError, match="source_date"):
        import_seed(session, csv_path, dry_run=False, actor="pytest")


def test_blank_certificate_source_means_official_list(session, tmp_path):
    csv_path = _write(tmp_path, [_israeli_row(certificate_source="")])
    import_seed(session, csv_path, dry_run=False, actor="pytest")

    certificate = session.scalar(select(Certificate))
    assert certificate.source is CertificateSource.OFFICIAL_LIST
    assert certificate.verified_at is not None
    assert certificate.source_url is None
    assert certificate.source_date is None


def test_unknown_certificate_source_is_refused(session, tmp_path):
    csv_path = _write(tmp_path, [_us_row(certificate_source="owner_submitted")])

    with pytest.raises(SeedImportError, match="certificate_source"):
        import_seed(session, csv_path, dry_run=False, actor="pytest")


def test_us_rows_reimport_idempotently(session, tmp_path):
    csv_path = _write(tmp_path, [_israeli_row(), _us_row()])
    import_seed(session, csv_path, dry_run=False, actor="pytest")

    second = import_seed(session, csv_path, dry_run=False, actor="pytest")

    assert second.restaurants_unchanged == 2
    assert second.certificates_unchanged == 2
    assert second.changed_fields == {}


# ------------------------------------------------------------------- header schema


def test_header_without_the_new_columns_still_imports(session, tmp_path):
    csv_path = _write(tmp_path, [_israeli_row()], columns=BASE_COLUMNS)

    stats = import_seed(session, csv_path, dry_run=False, actor="pytest")

    assert stats.restaurants_created == 1
    assert session.scalar(select(Restaurant)).timezone == "Asia/Jerusalem"


def test_header_with_an_unknown_column_is_refused(session, tmp_path):
    csv_path = _write(tmp_path, [_us_row()], columns=[*US_COLUMNS, "contry_code"])

    with pytest.raises(SeedImportError, match="contry_code"):
        import_seed(session, csv_path, dry_run=False, actor="pytest")


def test_header_missing_a_required_column_is_refused(session, tmp_path):
    columns = [c for c in BASE_COLUMNS if c != "certifier_ids"]
    csv_path = _write(tmp_path, [_israeli_row()], columns=columns)

    with pytest.raises(SeedImportError, match="certifier_ids"):
        import_seed(session, csv_path, dry_run=False, actor="pytest")


def test_prune_removes_a_us_row_dropped_from_the_csv(session, tmp_path):
    import_seed(session, _write(tmp_path, [_israeli_row(), _us_row()]), dry_run=False)
    only_israel = _write(tmp_path, [_israeli_row()])

    stats = import_seed(session, only_israel, dry_run=False, prune=True)

    assert stats.prune.restaurants_deleted == 1
    assert [r.country_code for r in _restaurants(session)] == ["IL"]
