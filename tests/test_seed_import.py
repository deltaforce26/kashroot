"""End-to-end seed import over the real corpus (SQLite-backed — see conftest)."""

import collections
import datetime as dt
import unittest
from pathlib import Path

import pytest
from sqlalchemy import func, select

from app.ingestion.normalize import split_branch_addresses
from app.ingestion.places_resolve_consts import BUSINESS_PLACE_SOURCE_SEED_CSV
from app.ingestion.seed_import import (
    CERTIFIER_SEED,
    DEFAULT_CSV_PATH,
    SOURCE_DOCUMENT_SEED,
    SeedImportError,
    _row_certifier_slugs,
    import_seed,
    read_rows,
)
from app.models import (
    AuditLog,
    Certificate,
    CertificateSource,
    CertificateState,
    CertificationLevel,
    Certifier,
    IngestionRun,
    IngestionRunState,
    RecordState,
    Restaurant,
    SourceDocument,
)

pytestmark = pytest.mark.skipif(not DEFAULT_CSV_PATH.exists(), reason="seed corpus not present")


def count(session, model) -> int:
    return session.scalar(select(func.count()).select_from(model))


def _write_seed_csv(tmp_path: Path, rows: list[str]) -> Path:
    """
    Write a minimal seed CSV (the columns the importer actually reads) for a synthetic
    scenario that would be awkward to reproduce from the real corpus.

    Parameters:
        tmp_path (Path): A pytest ``tmp_path`` directory to write the file under.
        rows (list[str]): Pre-built, comma-joined data rows (no header, no trailing
            newline handling needed).

    Return:
        Path: The path of the CSV file written.
    """
    header = (
        "restaurant_name_he,address_he,city_he,city_en,phone,business_type_he,"
        "diet_type,certifier_ids,corroboration_count,source_documents,source_date,"
        "record_state,needs_review,notes"
    )
    csv_path = tmp_path / "synthetic.csv"
    csv_path.write_text("\n".join([header, *rows, ""]), encoding="utf-8-sig")

    return csv_path


def _source_row(name_he: str, phone: str, source_documents: str) -> str:
    return (
        f"{name_he},הרצל 1,אשקלון,Ashkelon,{phone},מסעדה בשרית,"
        f"meat,badatz_eda_haredit,1,{source_documents},Summer 5786 (2026),"
        "LIST_VERIFIED,FALSE,"
    )


@pytest.fixture
def imported(session):
    stats = import_seed(session, DEFAULT_CSV_PATH, dry_run=False, actor="pytest")
    return stats


def test_import_creates_certifiers_and_source_documents(session, imported):
    # 23, not 4: rabbanut_bnei_brak was merged into landa_bnei_brak (Aug 2026), and the
    # Tishrei 5787 corpus refresh (misadot_mehadrin_restaurants_csv, a multi-certifier
    # directory) added 20 more certifiers. Source-document count grew to 7 with the Elul
    # 5786 Landa restaurants refresh, then 8 with that same Tishrei 5787 refresh.
    assert count(session, Certifier) == len(CERTIFIER_SEED)
    assert count(session, SourceDocument) == len(SOURCE_DOCUMENT_SEED)
    doc = session.scalar(
        select(SourceDocument).where(SourceDocument.slug == "rubin_restaurants_pdf")
    )
    assert doc.source_date_label == "5786 (2026)"
    # Conservative: the earliest date the Hebrew-year label can mean.
    assert doc.source_date == dt.date(2025, 9, 23)


def test_each_document_carries_its_own_list_date(session, imported):
    """A document's date is its own, never the date of whichever row cites it first.

    ``landa_vacation_cities_poster`` is the case that proves it: every row citing it also
    cites the older ``rabbanut_bb_kitchens_pdf``, so a date derived from row order labels
    the Av poster Tamuz. The reverse error is the dangerous one — once a newer list cites
    an older document, row order would stamp the newer date on the older document and
    make every record it establishes look fresher than its evidence supports.
    """
    dates = {
        doc.slug: (doc.source_date_label, doc.source_date)
        for doc in session.scalars(select(SourceDocument))
    }

    assert dates["landa_vacation_cities_poster"] == (
        "Av 5786 (Jul-Aug 2026)",
        dt.date(2026, 7, 15),
    )
    assert dates["rabbanut_bb_kitchens_pdf"] == (
        "Tamuz 5786 (Jun-Jul 2026)",
        dt.date(2026, 6, 16),
    )
    assert dates["landa_restaurants_elul_5786"] == (
        "Elul 5786 (Aug-Sep 2026)",
        dt.date(2026, 8, 14),
    )


def test_refreshed_rows_are_dated_by_their_freshest_source(session, imported):
    """A certificate is as fresh as the newest list that establishes it, not the oldest.

    ``שניצלשף`` is carried by both the Tamuz kitchens PDF and the Elul restaurants
    refresh. Dating it from the older document would leave the refresh with no effect on
    the freshness maths that is the whole reason to ingest a newer list.
    """
    restaurant = session.scalar(select(Restaurant).where(Restaurant.name_he == "שניצלשף"))
    certificate = restaurant.certificates[0]

    assert certificate.valid_from == dt.date(2026, 8, 14)
    assert certificate.verified_at.date() == dt.date(2026, 8, 14)


def test_the_csv_is_the_whole_of_each_certifier(session, imported):
    """The CSV is the sole source of truth: the DB holds exactly the records it lists.

    For every certifier, the number of certificates after import equals the number of
    (row, branch) records the CSV itself assigns to that certifier -- no more (nothing
    invented) and no fewer (nothing dropped), with no per-certifier count assumed.
    """
    expected = collections.Counter()
    for row in read_rows(DEFAULT_CSV_PATH):
        branches = len(split_branch_addresses(row["address_he"]))
        for slug in _row_certifier_slugs(row):
            expected[slug] += branches

    actual = collections.Counter(
        slug
        for (slug,) in session.execute(
            select(Certifier.slug).join(Certificate, Certificate.certifier_id == Certifier.id)
        )
    )

    assert expected
    assert actual == expected


def test_import_creates_one_restaurant_per_branch(session, imported):
    """A row listing "רשב\"י 15 / קק\"ל 13" is two businesses, not one."""
    rows = list(read_rows(DEFAULT_CSV_PATH))
    expected = sum(len(split_branch_addresses(row["address_he"])) for row in rows)

    assert imported.rows_read == len(rows)
    assert expected > len(rows), "corpus should contain multi-branch rows"
    assert imported.branch_rows_split > 0
    assert count(session, Restaurant) == expected
    assert imported.restaurants_created == expected

    branched = session.scalars(select(Restaurant).where(Restaurant.branch_label.is_not(None))).all()
    assert branched
    assert all(r.branch_label == r.address_he for r in branched)


def test_certificates_carry_no_attributes_and_no_expiry(session, imported):
    """The sources establish certifier + status only — anything more would be invented.

    A certificate's ``source_document_id`` is unset only when every source its row cites
    is a deliberately-unregistered slug (product decision 2026-09-26, see
    data/README.md) — those certificates must also carry no ``verified_at``, never a
    guessed one.
    """
    certs = session.scalars(select(Certificate)).all()
    assert certs
    assert all(c.attributes == {} for c in certs)
    assert all(c.valid_until is None for c in certs)
    assert all(c.level is CertificationLevel.UNKNOWN for c in certs)
    allowed = {CertificateSource.OFFICIAL_LIST, CertificateSource.RESTAURANT_CLAIM}
    assert all(c.source in allowed for c in certs)
    claims = [c for c in certs if c.source is CertificateSource.RESTAURANT_CLAIM]
    assert all(c.source_document_id is None and c.verified_at is None for c in claims)

    with_known_source = [c for c in certs if c.source_document_id is not None]
    without_known_source = [c for c in certs if c.source_document_id is None]
    assert with_known_source
    assert without_known_source
    assert all(c.verified_at is None for c in without_known_source)


def test_rows_needing_review_never_produce_active_certificates(session, imported):
    pending_restaurants = session.scalars(
        select(Restaurant).where(Restaurant.needs_review.is_(True))
    ).all()
    assert pending_restaurants
    for restaurant in pending_restaurants:
        assert all(c.state is CertificateState.PENDING for c in restaurant.certificates)


def test_clean_rows_produce_active_certificates(session, imported):
    clean = session.scalars(
        select(Restaurant)
        .where(Restaurant.needs_review.is_(False))
        .where(Restaurant.record_state == RecordState.LIST_VERIFIED)
    ).all()
    assert clean
    assert all(c.state is CertificateState.ACTIVE for r in clean for c in r.certificates)


def test_corroborated_rows_keep_every_source_document(session, imported):
    """``corroboration_count`` counts *source documents*, and must keep doing so.

    It is the assertion that catches provenance quietly thrown away — by the
    rabbanut_bnei_brak -> landa_bnei_brak merge, which collapsed two certifier slugs onto
    one certificate without touching the documents behind it, or by a list refresh, which
    adds a document to rows an older list already established. Pinned against the corpus
    rather than a literal so it keeps checking the database against the data, not against
    whatever the count happened to be when the test was written.
    """
    expected = sorted(
        len(row["source_documents"].split(";"))
        for row in read_rows(DEFAULT_CSV_PATH)
        for _ in split_branch_addresses(row["address_he"])
    )
    restaurants = session.scalars(select(Restaurant)).all()

    assert sorted(r.corroboration_count for r in restaurants) == expected

    corroborated = [r for r in restaurants if r.corroboration_count > 1]
    assert corroborated
    # Corroboration is about documents, not certifiers: a row under two certifiers (the
    # Tishrei 5787 Burgers Bar rows, badatz + Machpud meat) is legitimate and covered by
    # test_multi_certifier_rows_get_one_certificate_each below.
    assert all(r.certificates for r in corroborated)


def test_multi_certifier_rows_get_one_certificate_each(session, tmp_path):
    """One certificate per certifier ID on the row.

    Driven by a synthetic CSV rather than the corpus: the real corpus stopped containing
    multi-certifier rows at the Aug 2026 merge, but the ingestion logic still handles them
    and must stay covered.
    """
    csv_path = tmp_path / "multi_certifier.csv"
    header = (
        "restaurant_name_he,address_he,city_he,city_en,phone,business_type_he,"
        "diet_type,certifier_ids,corroboration_count,source_documents,source_date,"
        "record_state,needs_review,notes"
    )
    row = (
        "מסעדת בדיקה,הרצל 1,אשקלון,Ashkelon,0500000000,מסעדה בשרית,"
        "meat,badatz_eda_haredit;badatz_mehadrin_rubin,2,"
        "eda_haredit_south_poster;rubin_restaurants_pdf,Tamuz 5786 (Jun-Jul 2026),"
        "LIST_VERIFIED,FALSE,"
    )
    csv_path.write_text("\n".join([header, row, ""]), encoding="utf-8-sig")

    import_seed(session, csv_path, dry_run=False, actor="pytest")

    restaurant = session.scalar(select(Restaurant))
    assert restaurant.corroboration_count == 2
    assert len(restaurant.certificates) == 2
    assert len({c.certifier_id for c in restaurant.certificates}) == 2


def test_import_is_idempotent(session, imported):
    restaurants_before = count(session, Restaurant)
    certificates_before = count(session, Certificate)

    second = import_seed(session, DEFAULT_CSV_PATH, dry_run=False, actor="pytest")

    assert count(session, Restaurant) == restaurants_before
    assert count(session, Certificate) == certificates_before
    assert second.restaurants_created == 0
    assert second.certificates_created == 0
    assert second.restaurants_updated == 0
    assert second.certificates_updated == 0
    assert second.changed_fields == {}


def test_dry_run_writes_no_data_but_records_the_run(session):
    stats = import_seed(session, DEFAULT_CSV_PATH, dry_run=True, actor="pytest")

    assert stats.restaurants_created > 0  # it planned the work…
    assert count(session, Restaurant) == 0  # …and wrote none of it
    assert count(session, Certificate) == 0
    assert count(session, Certifier) == 0

    run = session.scalar(select(IngestionRun))
    assert run is not None
    assert run.dry_run is True
    assert run.state is IngestionRunState.COMPLETED
    assert run.stats["restaurants_created"] == stats.restaurants_created


def test_apply_run_is_recorded_with_stats(session, imported):
    run = session.scalar(select(IngestionRun).where(IngestionRun.dry_run.is_(False)))
    assert run.state is IngestionRunState.COMPLETED
    assert run.pipeline == "seed_corpus"
    assert run.actor == "pytest"
    assert run.stats["rows_read"] == len(list(read_rows(DEFAULT_CSV_PATH)))
    assert run.finished_at is not None


def test_every_created_certificate_is_audited(session, imported):
    """Audit evidence names the source document, unless the certificate has none — every
    source its row cited was a deliberately-unregistered slug (product decision
    2026-09-26) — in which case evidence is honestly empty rather than a guess.
    """
    audited = session.scalars(select(AuditLog).where(AuditLog.entity_type == "certificate")).all()
    certificates_by_id = {c.id: c for c in session.scalars(select(Certificate))}
    assert len(audited) == count(session, Certificate)
    assert all(entry.ingestion_run_id is not None for entry in audited)

    for entry in audited:
        certificate = certificates_by_id[entry.entity_id]
        if certificate.source_document_id is None:
            assert entry.evidence == {}
        else:
            assert entry.evidence.get("source_document")


def test_row_with_a_known_and_unknown_source_keeps_the_known_one_as_primary(session, tmp_path):
    """An unregistered slug (product decision 2026-09-26) is dropped, not fatal — the row
    still imports on whatever registered evidence it also cites, and the drop is counted.
    """
    csv_path = _write_seed_csv(
        tmp_path,
        [_source_row("מסעדת מקור", "0500000001", "eda_haredit_south_poster;unregistered_slug_x")],
    )

    stats = import_seed(session, csv_path, dry_run=False, actor="pytest")

    assert stats.source_documents_ignored == 1
    assert stats.ignored_source_slugs == {"unregistered_slug_x": 1}
    known_doc = session.scalar(
        select(SourceDocument).where(SourceDocument.slug == "eda_haredit_south_poster")
    )
    certificate = session.scalar(select(Certificate))
    assert certificate.source_document_id == known_doc.id
    assert certificate.verified_at is not None


def test_row_with_only_unknown_sources_imports_with_no_primary_document(session, tmp_path):
    """Zero known sources still imports the restaurant — with no date, per the fail-safe
    rule, not a crash.
    """
    csv_path = _write_seed_csv(
        tmp_path,
        [_source_row("מסעדת אלמונית", "0500000002", "unregistered_slug_a;unregistered_slug_b")],
    )

    stats = import_seed(session, csv_path, dry_run=False, actor="pytest")

    assert stats.source_documents_ignored == 2
    assert stats.ignored_source_slugs == {
        "unregistered_slug_a": 1,
        "unregistered_slug_b": 1,
    }
    restaurant = session.scalar(select(Restaurant))
    assert restaurant is not None
    certificate = session.scalar(select(Certificate))
    assert certificate.source_document_id is None
    assert certificate.verified_at is None
    assert certificate.valid_from is None


def test_unregistered_source_slug_is_logged_once_per_run_not_once_per_row(session, tmp_path):
    """Two different rows citing the same unregistered slug must produce one warning, not
    two — the log exists to tell a reviewer *which* provenance was discarded, and it would
    be useless noise repeated once per row in a corpus of hundreds.
    """
    csv_path = _write_seed_csv(
        tmp_path,
        [
            _source_row("מסעדה א", "0500000003", "unregistered_slug_repeat"),
            _source_row("מסעדה ב", "0500000004", "unregistered_slug_repeat"),
        ],
    )
    case = unittest.TestCase()

    with case.assertLogs("app.ingestion.seed_import", level="WARNING") as logs:
        stats = import_seed(session, csv_path, dry_run=False, actor="pytest")

    matching = [line for line in logs.output if "unregistered_slug_repeat" in line]
    assert len(matching) == 1
    assert stats.ignored_source_slugs == {"unregistered_slug_repeat": 2}


# --------------------------------------------------------------------------------------
# google_business_place_id (seed-CSV-provided business place ids)
# --------------------------------------------------------------------------------------

_PLACE_ID_HEADER = (
    "restaurant_name_he,address_he,city_he,city_en,phone,business_type_he,"
    "diet_type,certifier_ids,corroboration_count,source_documents,source_date,"
    "record_state,needs_review,notes,google_business_place_id"
)


def _place_id_row(place_id: str = "", address: str = "הרצל 1") -> str:
    return (
        f"מסעדת בדיקה,{address},אשקלון,Ashkelon,0500000000,מסעדה בשרית,"
        "meat,badatz_eda_haredit,1,"
        "eda_haredit_south_poster,Tamuz 5786 (Jun-Jul 2026),"
        f"LIST_VERIFIED,FALSE,,{place_id}"
    )


def _write_csv(tmp_path, name: str, *rows: str):
    path = tmp_path / name
    path.write_text("\n".join([_PLACE_ID_HEADER, *rows, ""]), encoding="utf-8-sig")
    return path


def test_csv_id_imported_with_source_and_timestamp(session, tmp_path):
    csv_path = _write_csv(tmp_path, "place_id.csv", _place_id_row("ChIJfromseed"))

    import_seed(session, csv_path, dry_run=False, actor="pytest")

    restaurant = session.scalar(select(Restaurant))
    assert restaurant.google_business_place_id == "ChIJfromseed"
    assert restaurant.business_place_source == BUSINESS_PLACE_SOURCE_SEED_CSV
    assert restaurant.business_place_resolved_at is not None


def test_blank_cell_on_reimport_keeps_a_search_found_id(session, tmp_path):
    csv_path = _write_csv(tmp_path, "place_id.csv", _place_id_row(""))
    import_seed(session, csv_path, dry_run=False, actor="pytest")
    restaurant = session.scalar(select(Restaurant))
    restaurant.google_business_place_id = "ChIJfromsearch"
    restaurant.business_place_source = "google_places_text_search"
    session.commit()

    import_seed(session, csv_path, dry_run=False, actor="pytest")

    refreshed = session.get(Restaurant, restaurant.id)
    assert refreshed.google_business_place_id == "ChIJfromsearch"
    assert refreshed.business_place_source == "google_places_text_search"


def test_same_id_on_reimport_logs_no_change(session, tmp_path):
    csv_path = _write_csv(tmp_path, "place_id.csv", _place_id_row("ChIJsame"))
    import_seed(session, csv_path, dry_run=False, actor="pytest")

    second = import_seed(session, csv_path, dry_run=False, actor="pytest")

    assert "restaurant.google_business_place_id" not in second.changed_fields
    assert "restaurant.business_place_resolved_at" not in second.changed_fields


def test_invalid_id_raises_seed_import_error(session, tmp_path):
    csv_path = _write_csv(tmp_path, "place_id.csv", _place_id_row("has a space"))

    with pytest.raises(SeedImportError):
        import_seed(session, csv_path, dry_run=False, actor="pytest")


def test_id_on_multi_branch_row_raises_seed_import_error(session, tmp_path):
    csv_path = _write_csv(
        tmp_path,
        "place_id.csv",
        _place_id_row("ChIJshouldnotbeallowed", address="הרצל 1 / אלנבי 2"),
    )

    with pytest.raises(SeedImportError):
        import_seed(session, csv_path, dry_run=False, actor="pytest")
