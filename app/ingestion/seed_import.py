"""Seed corpus importer — `data/seed/kashroot_seed_corpus.csv` → the database.

What this pipeline does and does *not* establish (see data/README.md):

* It establishes **status + certifier** only. Those source documents are official
  published lists — source-hierarchy level 1 (PRD §13) — except
  ``misadot_mehadrin_restaurants_csv``, a consolidated multi-certifier directory (see
  its entry in ``SOURCE_DOCUMENT_SEED``).
* It establishes **no certificate attributes** (glatt, pas yisrael…) and **no expiry
  dates**, because the sources contain none. Certificates are therefore written with
  ``attributes = {}`` (every attribute *unknown*) and ``valid_until = NULL``. A profile
  that requires any attribute will resolve to UNKNOWN against these records — never to
  MATCH. That is the fail-safe rule working as designed, not a gap to patch later by
  guessing.
* Rows flagged ``needs_review`` (ambiguous poster layout) land as PENDING certificates
  so they never serve a MATCH before a moderator has seen them.
* Rows with ``certificate_source = restaurant_claim`` (a restaurant's own website
  claim, used for US listings) land with source RESTAURANT_CLAIM. They stay ACTIVE
  (PENDING under ``needs_review``), keep the claim's ``source_url`` / ``source_date`` on
  the certificate for traceability, and never get a ``verified_at``, ``valid_from`` or
  source document — a restaurant's claim is not a list verification. The locale and
  English columns are parsed by ``app.ingestion.seed_columns``.

The pipeline is idempotent: restaurants upsert on ``dedupe_key``, certificates on
``import_key``. Re-running after a corpus rebuild produces updates, not duplicates.

``--prune`` (off by default) additionally hard-deletes seed-origin restaurants and
certificates this run's CSV no longer names — see ``app.ingestion.seed_prune`` for the
exact rule that decides what "seed-origin" means and what it refuses to touch.
"""

from __future__ import annotations

import csv
import datetime as dt
import logging
import re
import uuid
from collections.abc import Iterator
from dataclasses import asdict, dataclass, field
from enum import StrEnum
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.ingestion.normalize import (
    normalize_phone,
    normalize_text,
    parse_csv_bool,
    restaurant_dedupe_key,
    slugify_city,
    split_branch_addresses,
)
from app.ingestion.places_resolve_consts import BUSINESS_PLACE_SOURCE_SEED_CSV
from app.ingestion.seed_columns import (
    RowClaim,
    parse_row_claim,
    parse_row_english_fields,
    parse_row_locale,
    read_header,
    validate_header,
)
from app.ingestion.seed_errors import SeedImportError
from app.ingestion.seed_import_consts import (
    CSV_ENCODING,
    EMPTY_NAME_PLACEHOLDER,
    ROW_WIDTH_ERROR_TEMPLATE,
)
from app.ingestion.seed_prune import PruneStats, prune_seed_data
from app.models import (
    AuditAction,
    AuditLog,
    Certificate,
    CertificateSource,
    CertificateState,
    CertificationLevel,
    Certifier,
    CertifierType,
    DietType,
    IngestionRun,
    IngestionRunState,
    RecordState,
    Restaurant,
    SourceDocument,
    SourceDocumentKind,
)

PIPELINE = "seed_corpus"
PIPELINE_VERSION = "1.0.0"
DEFAULT_CSV_PATH = Path("data/seed/kashroot_seed_corpus.csv")
SOURCES_DIR = Path("data/archive/sources")

logger = logging.getLogger(__name__)

#: A Google Place ID is opaque but always ASCII letters/digits/underscore/hyphen —
#: same character class the corpus uses for its own certifier slugs, reused here so
#: an ambiguous/garbled CSV cell fails loudly instead of being stored as a guess.
_GOOGLE_BUSINESS_PLACE_ID_PATTERN = re.compile(r"^[A-Za-z0-9_-]{1,200}$")


#: Certifiers referenced by the seed corpus. Rabbanut entries are *local religious
#: councils*, never a single national body (PRD §16) — the corpus currently holds
#: none, since ``rabbanut_bnei_brak`` was merged into ``landa_bnei_brak`` (see the
#: note on that entry below).
CERTIFIER_SEED: dict[str, dict[str, Any]] = {
    "badatz_mehadrin_rubin": {
        "name_he": 'בד"ץ מהדרין - הרב רובין',
        "name_en": "Badatz Mehadrin (Rubin)",
        "type": CertifierType.BADATZ,
    },
    "badatz_eda_haredit": {
        "name_he": 'בד"ץ העדה החרדית',
        "name_en": "Badatz Eda Haredit",
        "type": CertifierType.BADATZ,
    },
    # MERGED (Aug 2026, product decision): the former ``rabbanut_bnei_brak`` slug was
    # folded into this entry — 122 corpus records reassigned, 9 of which had held both
    # slugs. Both source documents survive the merge, so provenance and
    # ``corroboration_count`` (which counts source documents, not certifiers) are
    # unchanged; only the certifier attribution moved.
    #
    # Product-owner confirmation (2026-09-25): bare "הרב לנדא" / "הרב לנדאו" labels in
    # third-party directories (e.g. misadot_mehadrin_restaurants_csv) map to this
    # certifier. Rav Landa's hechsher operates nationwide, not only in Bnei Brak, so a
    # row's location outside Bnei Brak is not evidence against this attribution. The
    # 4 rows formerly held under the placeholder ``rav_landa_variant_unverified`` were
    # reattributed here on that basis — see data/README.md.
    "landa_bnei_brak": {
        "name_he": 'בד"ץ שארית ישראל - הרב לנדא',
        "name_en": "Badatz Rav Landa (Bnei Brak)",
        "type": CertifierType.BADATZ,
    },
    # Added with the Tishrei 5787 corpus refresh (``misadot_mehadrin_restaurants_csv``,
    # a multi-certifier directory). Rabbanut entries below are local religious councils
    # named after the slug's own jurisdiction, not necessarily the city of any one row
    # that cites them (a council can cover more than one town) — PRD §16. Hebrew/English
    # names for every entry in this block are **derived from the slug and general place
    # names, not published by any certifier list in this repo**, since no source names
    # them directly; flagged for the human review this batch's cover message lists.
    "rabbanut_jerusalem": {
        "name_he": "הרבנות המקומית ירושלים",
        "name_en": "Local Rabbinate — Jerusalem",
        "type": CertifierType.RABBANUT_LOCAL,
    },
    "rabbanut_petah_tikva": {
        "name_he": "הרבנות המקומית פתח תקווה",
        "name_en": "Local Rabbinate — Petah Tikva",
        "type": CertifierType.RABBANUT_LOCAL,
    },
    "rabbanut_ashdod": {
        "name_he": "הרבנות המקומית אשדוד",
        "name_en": "Local Rabbinate — Ashdod",
        "type": CertifierType.RABBANUT_LOCAL,
    },
    "rabbanut_ramat_gan": {
        "name_he": "הרבנות המקומית רמת גן",
        "name_en": "Local Rabbinate — Ramat Gan",
        "type": CertifierType.RABBANUT_LOCAL,
    },
    "rabbanut_gedera": {
        "name_he": "הרבנות המקומית גדרה",
        "name_en": "Local Rabbinate — Gedera",
        "type": CertifierType.RABBANUT_LOCAL,
    },
    "rabbanut_kiryat_ata": {
        "name_he": "הרבנות המקומית קרית אתא",
        "name_en": "Local Rabbinate — Kiryat Ata",
        "type": CertifierType.RABBANUT_LOCAL,
    },
    "rabbanut_afula": {
        "name_he": "הרבנות המקומית עפולה",
        "name_en": "Local Rabbinate — Afula",
        "type": CertifierType.RABBANUT_LOCAL,
    },
    "rabbanut_hatzor_haglilit": {
        "name_he": "הרבנות המקומית חצור הגלילית",
        "name_en": "Local Rabbinate — Hatzor HaGlilit",
        "type": CertifierType.RABBANUT_LOCAL,
    },
    "rabbanut_zichron_yaakov": {
        "name_he": "הרבנות המקומית זכרון יעקב",
        "name_en": "Local Rabbinate — Zichron Yaakov",
        "type": CertifierType.RABBANUT_LOCAL,
    },
    "rabbanut_sderot": {
        "name_he": "הרבנות המקומית שדרות",
        "name_en": "Local Rabbinate — Sderot",
        "type": CertifierType.RABBANUT_LOCAL,
    },
    "rabbanut_beer_yaakov": {
        "name_he": "הרבנות המקומית באר יעקב",
        "name_en": "Local Rabbinate — Be'er Ya'akov",
        "type": CertifierType.RABBANUT_LOCAL,
    },
    "rabbanut_chevel_yavne": {
        "name_he": "הרבנות המקומית - מועצה אזורית חבל יבנה",
        "name_en": "Local Rabbinate — Chevel Yavne Regional Council",
        "type": CertifierType.RABBANUT_LOCAL,
    },
    "rabbanut_maale_adumim": {
        "name_he": "הרבנות המקומית מעלה אדומים",
        "name_en": "Local Rabbinate — Ma'ale Adumim",
        "type": CertifierType.RABBANUT_LOCAL,
    },
    "badatz_hadar_hakashrut_barda": {
        "name_he": 'בד"ץ הדר הכשרות - הרב ברדה',
        "name_en": "Badatz Hadar HaKashrut (Barda)",
        "type": CertifierType.BADATZ,
    },
    "chatam_sofer_petah_tikva": {
        "name_he": 'חת"ם סופר - פתח תקווה',
        "name_en": "Chatam Sofer (Petah Tikva)",
        "type": CertifierType.PRIVATE,
    },
    "rav_refael_manat": {
        "name_he": "הרב רפאל מנת",
        "name_en": "Rav Refael Manat",
        "type": CertifierType.PRIVATE,
    },
    "rav_machpud": {
        "name_he": "הרב מחפוד",
        "name_en": "Rav Machpud",
        "type": CertifierType.PRIVATE,
    },
    # "Beit Yosef" is a recognized Sephardic kashrut standard in Israel, sometimes
    # administered by a local rabbinate and sometimes by a private body depending on
    # locality — the corpus row alone does not say which, so this is modeled as its own
    # certifier rather than guessed onto either. Flagged for review.
    "beit_yosef": {
        "name_he": "בית יוסף",
        "name_en": "Beit Yosef",
        "type": CertifierType.PRIVATE,
    },
    # The source label "קהילות" (misadot_mehadrin) was identified as Badatz Kehilot
    # (Bnei Brak, est. 2009) by the product owner on 2026-09-25, corroborated by the
    # certifier's public restaurant listings on kosher-kosher.co.il and easy.co.il.
    "badatz_kehilot": {
        "name_he": 'בד"ץ קהילות',
        "name_en": "Badatz Kehilot",
        "type": CertifierType.BADATZ,
    },
    # The Burgers Bar Netanya branch page reads 'בהידור הכשרות בד"צ, כשרות הבשר מחפוד'.
    # Identified by the product owner on 2026-09-26 as Badatz Behidur HaKashrut (general
    # supervision; the meat is separately under rav_machpud). Replaces the placeholder
    # ``badatz_unnamed`` that the row carried in the Tishrei 5787 corpus refresh.
    "badatz_behidur_hakashrut": {
        "name_he": 'בד"ץ בהידור הכשרות',
        "name_en": "Badatz Behidur HaKashrut",
        "type": CertifierType.BADATZ,
    },
    # Added 2026-09-26 for the Burgers Bar branch pages (Tishrei 5787 corpus refresh).
    # Local religious councils, named after the slug jurisdiction like the Rabbanut block
    # above; names are derived from the place name, not published by a certifier list here.
    # Efrat: the branch page reads 'מהדרין אפרת, כשרות הבשר מחפוד' (meat separately under
    # rav_machpud). Beer Sheva: 'בד"צ רבנות באר שבע', certifier confirmed by the product
    # owner on 2026-09-25.
    "rabbanut_efrat": {
        "name_he": "הרבנות המקומית אפרת",
        "name_en": "Local Rabbinate — Efrat",
        "type": CertifierType.RABBANUT_LOCAL,
    },
    "rabbanut_beer_sheva": {
        "name_he": "הרבנות המקומית באר שבע",
        "name_en": "Local Rabbinate — Beer Sheva",
        "type": CertifierType.RABBANUT_LOCAL,
    },
    # Added 2026-09-27 for the Pizza Shemesh Ashdod branch (pizza_shemesh_branches_page,
    # label 'רבני הקריות'). The name spans several Haifa-bay towns and the row sits in
    # Ashdod, so it is not modeled as any single local council; typed PRIVATE like
    # beit_yosef until reviewed. English name is a transliteration, not a published one.
    "rabbanei_hakiryot": {
        "name_he": "רבני הקריות",
        "name_en": "Rabbanei HaKrayot",
        "type": CertifierType.PRIVATE,
    },
    # Added 2026-09-27 for the Pizza Shemesh Lod branches (pizza_shemesh_branches_page,
    # label 'בד"צ בית ישראל, העדה החרדית'). The label names a badatz directly.
    "badatz_beit_israel": {
        "name_he": 'בד"ץ בית ישראל',
        "name_en": "Badatz Beit Israel",
        "type": CertifierType.BADATZ,
    },  # Added 2026-12-23 with the first NY/NJ rows (product owner's list). Every name below
    # is derived from the slug and the hechsher label the source list prints, not from a
    # name the certifier publishes in this repo, and every type is PRIVATE because the
    # Israeli CertifierType values (local rabbanut, badatz) don't describe US agencies or
    # community vaadim. Flagged for a human pass, like the Rabbanut block above.
    "ou": {
        "name_he": "OU",
        "name_en": "OU (Orthodox Union)",
        "type": CertifierType.PRIVATE,
    },
    "ok": {
        "name_he": "OK",
        "name_en": "OK Kosher",
        "type": CertifierType.PRIVATE,
    },
    "star_k": {
        "name_he": "Star-K",
        "name_en": "Star-K",
        "type": CertifierType.PRIVATE,
    },
    "kcl": {
        "name_he": "KCL - ועד הכשרות של לייקווד",
        "name_en": "KCL (Kashrus Council of Lakewood)",
        "type": CertifierType.PRIVATE,
    },
    "vaad_of_queens": {
        "name_he": "ועד הרבנים של קווינס (VHQ)",
        "name_en": "Vaad Harabonim of Queens (VHQ)",
        "type": CertifierType.PRIVATE,
    },
    "rcbc": {
        "name_he": "RCBC - מועצת הרבנים של ברגן קאונטי",
        "name_en": "RCBC (Rabbinical Council of Bergen County)",
        "type": CertifierType.PRIVATE,
    },
    # The four below, and tarnopol, are the hechsher labels printed on the RKOC (Rockland
    # kashrus oversight committee) list. RKOC itself is not a hechsher, so it is a source
    # document, never a certifier.
    "steinmetz_mishmeres_hakashrus": {
        "name_he": "הרב י. שטיינמץ - משמרת הכשרות",
        "name_en": "Rav Y. Steinmetz - Mishmeres Hakashrus",
        "type": CertifierType.PRIVATE,
    },
    "crc_hisachdus": {
        "name_he": "CRC - התאחדות הרבנים",
        "name_en": "CRC - Hisachdus Harabonim",
        "type": CertifierType.PRIVATE,
    },
    "minchas_chinuch_tartikov": {
        "name_he": "מנחת חינוך - טארטיקוב",
        "name_en": "Minchas Chinuch / Tartikov",
        "type": CertifierType.PRIVATE,
    },
    "tarnopol": {
        "name_he": "טרנופול",
        "name_en": "Tarnopol",
        "type": CertifierType.PRIVATE,
    },
    "rav_gruber": {
        "name_he": "הרב גרובר",
        "name_en": "Rav Gruber",
        "type": CertifierType.PRIVATE,
    },
    "rav_ungar": {
        "name_he": "הרב אונגר",
        "name_en": "Rav Ungar",
        "type": CertifierType.PRIVATE,
    },
    "rav_cs_berger": {
        "name_he": 'הרב ח"ש ברגר',
        "name_en": "Rav C.S. Berger",
        "type": CertifierType.PRIVATE,
    },
    "rav_teitelbaum_nirbarter": {
        "name_he": "הרב אהרן טייטלבוים - נירבאטור",
        "name_en": "Rav Aron Teitelbaum - Nirbarter",
        "type": CertifierType.PRIVATE,
    },
}

#: The seven source documents behind the corpus. ``date_label`` is the document's own
#: published (or, where the source carries none, received) list date — a property of the
#: document, never inferred from whichever corpus row happens to cite it first. A row may
#: cite documents of different dates, so deriving the label from row order mislabels the
#: older document with the newer one's date and silently inflates its freshness.
SOURCE_DOCUMENT_SEED: dict[str, dict[str, Any]] = {
    # Published as the Bnei Brak rabbanut kitchens list; attributed to landa_bnei_brak
    # since the merge. The document itself is untouched — this is the provenance of
    # where the records came from, which the merge deliberately preserves.
    "rabbanut_bb_kitchens_pdf": {
        "title": "Rabbanut Bnei Brak — certified kitchens list",
        "kind": SourceDocumentKind.PDF,
        "certifier_slug": "landa_bnei_brak",
        "file": "rabbanut_bb_kitchens.pdf",
        "date_label": "Tamuz 5786 (Jun-Jul 2026)",
    },
    "rubin_restaurants_pdf": {
        "title": "Badatz Mehadrin (Rubin) — certified restaurants list",
        "kind": SourceDocumentKind.PDF,
        "certifier_slug": "badatz_mehadrin_rubin",
        "file": "rubin_restaurants.pdf",
        "date_label": "5786 (2026)",
    },
    "eda_haredit_jerusalem_poster": {
        "title": "Badatz Eda Haredit — Jerusalem poster",
        "kind": SourceDocumentKind.IMAGE,
        "certifier_slug": "badatz_eda_haredit",
        "file": "eda_haredit_jerusalem_poster.jpg",
        "date_label": "Summer 5786 (2026)",
        "notes": "Poster layout; phone-to-row alignment imperfect in the meat section.",
    },
    "eda_haredit_south_poster": {
        "title": "Badatz Eda Haredit — south poster",
        "kind": SourceDocumentKind.IMAGE,
        "certifier_slug": "badatz_eda_haredit",
        "file": "eda_haredit_south_poster.jpg",
        "date_label": "Summer 5786 (2026)",
    },
    "eda_haredit_north_pdf": {
        "title": "Badatz Eda Haredit — north list",
        "kind": SourceDocumentKind.PDF,
        "certifier_slug": "badatz_eda_haredit",
        "file": "eda_haredit_north.pdf",
        "date_label": "Summer 5786 (2026)",
        "notes": "Heavy OCR noise; most needs_review rows originate here.",
    },
    "landa_vacation_cities_poster": {
        "title": "Badatz Rav Landa — vacation cities poster",
        "kind": SourceDocumentKind.IMAGE,
        "certifier_slug": "landa_bnei_brak",
        "file": "landa_vacation_cities_poster.jpg",
        "date_label": "Av 5786 (Jul-Aug 2026)",
    },
    "landa_restaurants_elul_5786": {
        "title": "Badatz Rav Landa — certified restaurants list",
        "kind": SourceDocumentKind.MANUAL,
        "certifier_slug": "landa_bnei_brak",
        "file": "landa_restaurants_elul_5786.csv",
        "date_label": "Elul 5786 (Aug-Sep 2026)",
        "notes": (
            "Restaurant categories only (מסעדה חלבית / מסעדות ומזנונים / מעדניות). "
            "Supersedes the restaurant rows of rabbanut_bb_kitchens_pdf and "
            "landa_vacation_cities_poster; halls, hotels, institutions and pure "
            "catering are outside its scope. No publication date on the source — the "
            "label records receipt (2026-08-29), not publication."
        ),
    },
    # Added with the Tishrei 5787 corpus refresh. Unlike every document above, this is
    # not one certifier's own published list — it is a consolidated directory covering
    # ~20 different certifiers (local rabbanuts, private rabbis, badatzim), so it
    # carries no single ``certifier_slug``; ``_ensure_source_documents`` leaves
    # ``certifier_id`` NULL for it rather than attributing it to one certifier it was
    # never published by.
    #
    # KNOWN GAP: no raw file for this document exists under ``data/archive/sources/`` — the CSV
    # cites 145 rows against it but the underlying list itself was never supplied here.
    # Source documents are retired (the CSV is the sole source of truth, 2026-11-08), so
    # this is historical provenance only, not an outstanding task.
    "misadot_mehadrin_restaurants_csv": {
        "title": "Misadot Mehadrin — consolidated restaurants list",
        "kind": SourceDocumentKind.MANUAL,
        "certifier_slug": None,
        "file": "misadot_mehadrin_restaurants.csv",
        "date_label": "Tishrei 5787 (Sep 2026)",
        "notes": (
            "Multi-certifier directory (~20 certifiers: local rabbanuts, private "
            "rabbis, badatzim) rather than one certifier's own list. No publication "
            "date on the source — the label records receipt, not publication. Raw "
            "file not present under data/archive/sources/ — see the module docstring note "
            "above this entry."
        ),
    },
    # Added with the Beit Yosef Ashdod web-directory refresh (2026-09-25). Unlike every
    # PDF/poster/CSV list above, this is the certifier's own public *online* directory —
    # scraped, not received as a file — and covers Ashdod only, not beit_yosef's full
    # territory.
    #
    # KNOWN GAP: no raw snapshot of the page was captured, so nothing is checked in under
    # ``data/archive/sources/`` — the CSV cites 47 rows against it but there is no evidence file
    # behind them, the same gap as ``misadot_mehadrin_restaurants_csv`` above.
    # Source documents are retired (CSV is the sole source of truth); historical only.
    "badatz_beit_yosef_web_directory": {
        "title": "Badatz Beit Yosef — web directory (Ashdod)",
        "kind": SourceDocumentKind.WEB,
        "certifier_slug": "beit_yosef",
        "file": "badatz_beit_yosef_web_directory.html",
        "date_label": "Accessed 2026-09-25",
        "notes": (
            "Rows scraped from the certifier's own public online directory, Ashdod "
            "only. The label is an access date, not a publication date — the "
            "directory itself carries no publication date. No raw snapshot is "
            "checked in under data/archive/sources/ — see the module docstring note above "
            "this entry, a KNOWN GAP in the same sense as misadot_mehadrin."
        ),
    },  # Added 2026-12-23 with the first NY/NJ rows. Certifiers' own lists, except
    # ``rkoc_monsey_web_list`` (an oversight committee's list naming several hechsherim,
    # so no single ``certifier_slug``, like misadot_mehadrin). Dates follow the
    # earliest-plausible rule: the KCL PDF is the June 2025 edition by its own file name,
    # RKOC prints its own update date, and the web lists carry none, so their label is
    # the access date. No raw snapshots are checked in — the CSV is the source of truth.
    "kcl_establishments_pdf": {
        "title": "KCL — establishments list (June 2025 PDF)",
        "kind": SourceDocumentKind.PDF,
        "certifier_slug": "kcl",
        "file": "KCL-Establishments-June-2025.pdf",
        "date_label": "June 2025 (KCL establishments PDF)",
    },
    "rkoc_monsey_web_list": {
        "title": "RKOC — Rockland approved establishments list",
        "kind": SourceDocumentKind.WEB,
        "certifier_slug": None,
        "file": "rkoc_monsey_web_list.html",
        "date_label": "Updated 2026-11-29 (RKOC list)",
        "notes": "Oversight committee, not a hechsher: each row names its own certifier.",
    },
    "vaad_queens_web_list": {
        "title": "Vaad Harabonim of Queens — web directory",
        "kind": SourceDocumentKind.WEB,
        "certifier_slug": "vaad_of_queens",
        "file": "vaad_queens_web_list.html",
        "date_label": "Accessed 2026-12-22",
    },
    "rcbc_stores_web_list": {
        "title": "RCBC — stores web directory",
        "kind": SourceDocumentKind.WEB,
        "certifier_slug": "rcbc",
        "file": "rcbc_stores_web_list.html",
        "date_label": "Accessed 2026-12-22",
    },
    "star_k_web_list": {
        "title": "Star-K — retail establishments web directory",
        "kind": SourceDocumentKind.WEB,
        "certifier_slug": "star_k",
        "file": "star_k_web_list.html",
        "date_label": "Accessed 2026-12-22",
    },
    "ou_web_list": {
        "title": "OU — restaurants web directory",
        "kind": SourceDocumentKind.WEB,
        "certifier_slug": "ou",
        "file": "ou_web_list.html",
        "date_label": "Accessed 2026-12-22",
    },
}

#: Hebrew-calendar list labels → the **earliest** Gregorian date the label can mean.
#: Earliest = oldest = most conservative for freshness maths. A list can only get
#: staler than we think, never fresher — doubt degrades, never upgrades.
SOURCE_DATE_EARLIEST: dict[str, dt.date] = {
    "Tamuz 5786 (Jun-Jul 2026)": dt.date(2026, 6, 16),
    "Av 5786 (Jul-Aug 2026)": dt.date(2026, 7, 15),
    "Elul 5786 (Aug-Sep 2026)": dt.date(2026, 8, 14),
    "Summer 5786 (2026)": dt.date(2026, 6, 1),
    "5786 (2026)": dt.date(2025, 9, 23),  # 1 Tishrei 5786
    "Tishrei 5787 (Sep 2026)": dt.date(2026, 9, 12),  # 1 Tishrei 5787
    # An access date is exact, not a Hebrew-calendar range — earliest == that date.
    "Accessed 2026-09-25": dt.date(2026, 9, 25),
    "Accessed 2026-09-27": dt.date(2026, 9, 27),
    # A bare ISO date (the hand-entered ``user_input`` row) is likewise exact.
    "2026-09-25": dt.date(2026, 9, 25),
    # The printed date of a certificate the product owner supplied (``user_input`` row).
    "2026-12-16": dt.date(2026, 12, 16),
    "June 2025 (KCL establishments PDF)": dt.date(2025, 6, 1),
    "Updated 2026-11-29 (RKOC list)": dt.date(2026, 11, 29),
    "Accessed 2026-12-22": dt.date(2026, 12, 22),
}

RECORD_STATE_MAP: dict[str, RecordState] = {
    "LIST_VERIFIED": RecordState.LIST_VERIFIED,
    "UNKNOWN_PENDING_VERIFICATION": RecordState.UNKNOWN_PENDING_VERIFICATION,
}


@dataclass
class SeedImportStats:
    rows_read: int = 0
    branch_rows_split: int = 0
    certifiers_created: int = 0
    source_documents_created: int = 0
    restaurants_created: int = 0
    restaurants_updated: int = 0
    restaurants_unchanged: int = 0
    certificates_created: int = 0
    certificates_updated: int = 0
    certificates_unchanged: int = 0
    needs_review: int = 0
    pending_certificates: int = 0
    #: Row-citations of a source-document slug not in ``SOURCE_DOCUMENT_SEED``, dropped
    #: rather than imported (product decision 2026-09-26 — see data/README.md).
    source_documents_ignored: int = 0
    #: The same count, broken down by slug, so the dry-run diff summary shows exactly
    #: which unregistered provenance was discarded.
    ignored_source_slugs: dict[str, int] = field(default_factory=dict)
    #: field name → count of rows whose value changed (the diff-review summary)
    changed_fields: dict[str, int] = field(default_factory=dict)
    #: Set only when ``--prune`` ran.
    prune: PruneStats | None = None

    def note_change(self, entity: str, field_name: str) -> None:
        key = f"{entity}.{field_name}"
        self.changed_fields[key] = self.changed_fields.get(key, 0) + 1

    def as_dict(self) -> dict[str, Any]:
        return asdict(self)


class SeedCorpusRowWidthError(ValueError):
    """Raised when a corpus row has a different field count than the header."""


def read_rows(csv_path: Path) -> Iterator[dict[str, str]]:
    """
    Yield corpus rows as dicts, failing on any row whose width differs from the header.

    The corpus is UTF-8 with BOM (Excel compatibility). ``csv.DictReader`` silently
    shifts values of short rows into the wrong columns, so rows are read with
    ``csv.reader`` and their field count is checked against the header first.

    Parameters:
        csv_path (Path): Path of the seed corpus CSV.

    Return:
        Iterator[dict[str, str]]: One header-keyed dict per non-blank row.
    """
    with csv_path.open(encoding=CSV_ENCODING, newline="") as fh:
        reader = csv.reader(fh)
        header = next(reader, None)
        if header is None:
            return
        for row in reader:
            if not row:
                continue
            if len(row) != len(header):
                raise SeedCorpusRowWidthError(
                    ROW_WIDTH_ERROR_TEMPLATE.format(
                        line=reader.line_num,
                        name=row[0] if row else EMPTY_NAME_PLACEHOLDER,
                        actual=len(row),
                        expected=len(header),
                    )
                )
            yield dict(zip(header, row, strict=True))


def _apply(obj: Any, values: dict[str, Any], stats: SeedImportStats, entity: str) -> dict[str, Any]:
    """Set attributes, returning ``{field: {"before": …, "after": …}}`` for the audit log."""
    changes: dict[str, Any] = {}
    for key, new in values.items():
        old = getattr(obj, key)
        if _values_equal(old, new):
            continue
        changes[key] = {"before": _jsonable(old), "after": _jsonable(new)}
        setattr(obj, key, new)
        stats.note_change(entity, key)
    return changes


def _as_utc(value: dt.datetime) -> dt.datetime:
    return value.replace(tzinfo=dt.UTC) if value.tzinfo is None else value.astimezone(dt.UTC)


def _values_equal(old: Any, new: Any) -> bool:
    """Equality for diffing. Datetimes are compared in UTC so that a driver returning
    naive timestamps never makes a re-run look like a change.
    """
    if isinstance(old, dt.datetime) and isinstance(new, dt.datetime):
        return _as_utc(old) == _as_utc(new)
    return bool(old == new)


def _jsonable(value: Any) -> Any:
    """Audit payloads land in JSONB — everything in them must survive json.dumps."""
    if isinstance(value, dt.date | dt.datetime):
        return value.isoformat()
    if isinstance(value, uuid.UUID):
        return str(value)
    if isinstance(value, StrEnum):
        return value.value
    return value


def _ensure_certifiers(session: Session, stats: SeedImportStats) -> dict[str, Certifier]:
    existing = {c.slug: c for c in session.scalars(select(Certifier))}
    for slug, spec in CERTIFIER_SEED.items():
        if slug in existing:
            continue
        certifier = Certifier(slug=slug, **spec)
        session.add(certifier)
        existing[slug] = certifier
        stats.certifiers_created += 1
    session.flush()
    return existing


def _ensure_source_documents(
    session: Session,
    certifiers: dict[str, Certifier],
    stats: SeedImportStats,
) -> dict[str, SourceDocument]:
    existing = {d.slug: d for d in session.scalars(select(SourceDocument))}
    for slug, spec in SOURCE_DOCUMENT_SEED.items():
        label = spec.get("date_label")
        doc = existing.get(slug)
        if doc is None:
            doc = SourceDocument(slug=slug)
            session.add(doc)
            existing[slug] = doc
            stats.source_documents_created += 1
        doc.title = spec["title"]
        doc.kind = spec["kind"]
        certifier_slug = spec.get("certifier_slug")
        doc.certifier_id = certifiers[certifier_slug].id if certifier_slug else None
        doc.uri = str(SOURCES_DIR / spec["file"])
        doc.notes = spec.get("notes")
        if label:
            doc.source_date_label = label
            doc.source_date = SOURCE_DATE_EARLIEST.get(label)
    session.flush()
    return existing


def _row_certifier_slugs(row: dict[str, str]) -> list[str]:
    slugs = [s.strip() for s in (row.get("certifier_ids") or "").split(";") if s.strip()]
    unknown = [s for s in slugs if s not in CERTIFIER_SEED]
    if unknown:
        raise SeedImportError(
            f"unknown certifier id(s) {unknown} — add them to CERTIFIER_SEED before importing"
        )
    if not slugs:
        raise SeedImportError(
            "row has no certifier_ids; a record without a certifier is not a record"
        )
    return slugs


def _row_source_slugs(row: dict[str, str], stats: SeedImportStats) -> list[str]:
    """
    Return the row's source-document slugs that are registered in ``SOURCE_DOCUMENT_SEED``,
    dropping any that are not.

    Product decision (2026-09-26): source documents outside the registry (one-off web
    pages, manual notes, etc.) are deliberately never registered — see data/README.md for
    the full list and reasoning. A row citing one of them must still import; refusing the
    whole row over provenance the product owner already decided not to track would throw
    away a real restaurant record. The drop is never silent: every distinct unknown slug
    this run encounters is counted in ``stats.ignored_source_slugs`` and logged once, so
    the dry-run diff summary shows exactly what provenance was discarded. A row left with
    zero known sources still imports with no primary document — ``_primary_document``
    already returns ``None`` for an empty list, so ``verified_at`` / ``valid_from`` stay
    ``None`` for it, which is the fail-safe rule working as intended, not a gap.

    Parameters:
        row (dict[str, str]): The CSV row.
        stats (SeedImportStats): Run-level counters, updated in place for every
            unregistered slug this row cites.

    Return:
        list[str]: The row's source-document slugs known to ``SOURCE_DOCUMENT_SEED``, in
            corpus order.
    """
    slugs = [s.strip() for s in (row.get("source_documents") or "").split(";") if s.strip()]
    known = [s for s in slugs if s in SOURCE_DOCUMENT_SEED]
    unknown = [s for s in slugs if s not in SOURCE_DOCUMENT_SEED]
    for slug in unknown:
        if slug not in stats.ignored_source_slugs:
            logger.warning("seed_import: unregistered source document %r ignored", slug)
        stats.ignored_source_slugs[slug] = stats.ignored_source_slugs.get(slug, 0) + 1
        stats.source_documents_ignored += 1

    return known


def _row_google_business_place_id(row: dict[str, str]) -> str | None:
    """
    Parse the optional ``google_business_place_id`` CSV column.

    A blank cell means "no opinion" — it never clears an id a previous
    ``places-resolve`` run found. A non-blank cell must be a plausible Google Place
    ID (ASCII letters/digits/underscore/hyphen, 1-200 chars) or the row is rejected
    outright rather than stored as a guess.

    Parameters:
        row (dict[str, str]): The raw CSV row.

    Return:
        str | None: The stripped place id, or ``None`` when the cell is blank.
    """
    raw = (row.get("google_business_place_id") or "").strip()
    if not raw:
        return None
    if not _GOOGLE_BUSINESS_PLACE_ID_PATTERN.match(raw):
        raise SeedImportError(f"invalid google_business_place_id {raw!r}")

    return raw


def _parse_diet(row: dict[str, str]) -> DietType | None:
    raw = (row.get("diet_type") or "").strip()
    if not raw:
        return None
    try:
        return DietType(raw)
    except ValueError as exc:  # pragma: no cover - guarded by corpus contract
        raise SeedImportError(f"unknown diet_type {raw!r}") from exc


def _parse_record_state(row: dict[str, str]) -> RecordState:
    raw = (row.get("record_state") or "").strip()
    try:
        return RECORD_STATE_MAP[raw]
    except KeyError as exc:
        raise SeedImportError(f"unknown record_state {raw!r}") from exc


def import_seed(
    session: Session,
    csv_path: Path = DEFAULT_CSV_PATH,
    *,
    dry_run: bool = False,
    actor: str = "cli",
    prune: bool = False,
) -> SeedImportStats:
    """Import the seed corpus. Returns the diff summary.

    ``dry_run=True`` performs every read and write against the session, reports the
    diff, then rolls the data back — the diff-review step of a versioned pipeline. The
    ``IngestionRun`` row itself is kept either way, so reviews leave a trail.

    ``prune=True`` additionally hard-deletes seed-origin restaurants and certificates
    this run's CSV no longer names, after the upsert pass — see
    ``app.ingestion.seed_prune`` for exactly which rows that is safe to touch. It
    respects ``dry_run`` the same way every other write here does: rolled back, never
    committed, on a plain dry run.
    """
    csv_path = Path(csv_path)
    if not csv_path.exists():
        raise SeedImportError(f"seed corpus not found: {csv_path}")

    run = IngestionRun(
        pipeline=PIPELINE,
        pipeline_version=PIPELINE_VERSION,
        source_label=str(csv_path),
        actor=actor,
        dry_run=dry_run,
        state=IngestionRunState.RUNNING,
        started_at=dt.datetime.now(dt.UTC),
    )
    session.add(run)
    session.commit()
    run_id = run.id

    stats = SeedImportStats()
    try:
        _run_import(session, csv_path, run_id, stats, actor=actor, prune=prune)
    except Exception as exc:
        session.rollback()
        _finish_run(session, run_id, IngestionRunState.FAILED, stats, error=str(exc))
        raise

    if dry_run:
        session.rollback()
    else:
        session.commit()
    _finish_run(session, run_id, IngestionRunState.COMPLETED, stats)
    return stats


def _finish_run(
    session: Session,
    run_id: Any,
    state: IngestionRunState,
    stats: SeedImportStats,
    error: str | None = None,
) -> None:
    run = session.get(IngestionRun, run_id)
    if run is None:  # pragma: no cover - the run row is committed before work starts
        return
    run.state = state
    run.finished_at = dt.datetime.now(dt.UTC)
    run.stats = stats.as_dict()
    run.error = error
    session.commit()


def _run_import(
    session: Session,
    csv_path: Path,
    run_id: Any,
    stats: SeedImportStats,
    *,
    actor: str,
    prune: bool,
) -> None:
    validate_header(read_header(csv_path))
    rows = list(read_rows(csv_path))
    stats.rows_read = len(rows)

    certifiers = _ensure_certifiers(session, stats)
    documents = _ensure_source_documents(session, certifiers, stats)

    restaurants = {r.dedupe_key: r for r in session.scalars(select(Restaurant))}
    certificates = {
        c.import_key: c
        for c in session.scalars(select(Certificate).where(Certificate.import_key.is_not(None)))
    }

    #: Every dedupe/import key this run's CSV produced — the basis for ``--prune``.
    csv_dedupe_keys: set[str] = set()
    csv_import_keys: set[str] = set()

    for row in rows:
        _import_row(
            session,
            row,
            certifiers,
            documents,
            restaurants,
            certificates,
            run_id,
            stats,
            csv_dedupe_keys,
            csv_import_keys,
        )

    session.flush()

    if prune:
        stats.prune = prune_seed_data(session, csv_dedupe_keys, csv_import_keys, actor, run_id)


def _primary_document(
    source_slugs: list[str], documents: dict[str, SourceDocument]
) -> SourceDocument | None:
    """
    Pick the document that dates a row's certificate: the most recent one it cites.

    A row corroborated by several lists is only as fresh as its freshest evidence, and
    that evidence is what ``valid_from`` / ``verified_at`` must record. Choosing by
    corpus column order instead would let a refresh land without moving the date it
    exists to move. Documents with no known date lose to any dated one, so an undated
    source can never make a record look fresher than its dated evidence supports.

    Parameters:
        source_slugs (list[str]): Source-document slugs cited by the row, in corpus order.
        documents (dict[str, SourceDocument]): Every seeded document, keyed by slug.

    Return:
        SourceDocument | None: The freshest cited document, or None when the row cites none.
    """
    cited = [documents[slug] for slug in source_slugs]
    if not cited:
        return None

    return max(cited, key=lambda doc: doc.source_date or dt.date.min)


def _import_row(
    session: Session,
    row: dict[str, str],
    certifiers: dict[str, Certifier],
    documents: dict[str, SourceDocument],
    restaurants: dict[str, Restaurant],
    certificates: dict[str, Certificate],
    run_id: Any,
    stats: SeedImportStats,
    csv_dedupe_keys: set[str],
    csv_import_keys: set[str],
) -> None:
    certifier_slugs = _row_certifier_slugs(row)
    source_slugs = _row_source_slugs(row, stats)
    primary_doc = _primary_document(source_slugs, documents)

    needs_review = parse_csv_bool(row.get("needs_review"))
    record_state = _parse_record_state(row)
    name_he = normalize_text(row.get("restaurant_name_he"))
    if not name_he:
        raise SeedImportError("row has no restaurant_name_he")
    city_he = normalize_text(row.get("city_he"))
    city_en = normalize_text(row.get("city_en"))
    corroboration = int((row.get("corroboration_count") or "1").strip() or 1)

    addresses = split_branch_addresses(row.get("address_he"))
    if len(addresses) > 1:
        stats.branch_rows_split += 1

    place_id = _row_google_business_place_id(row)
    if place_id is not None and len(addresses) > 1:
        raise SeedImportError(
            f"google_business_place_id {place_id!r} set on a row that splits into "
            f"{len(addresses)} branches — a place id can't belong to several branches"
        )

    locale = parse_row_locale(row)
    english = parse_row_english_fields(row)
    if "address_en" in english and len(addresses) > 1:
        raise SeedImportError(
            f"address_en set on a row that splits into {len(addresses)} branches — "
            "one English address can't belong to several branches"
        )
    claim = parse_row_claim(row, SOURCE_DATE_EARLIEST)

    for address in addresses:
        dedupe_key = restaurant_dedupe_key(
            name_he, city_he, address, locale.country_code, locale.state
        )
        csv_dedupe_keys.add(dedupe_key)
        values: dict[str, Any] = {
            "name_he": name_he,
            "address_he": address,
            "city_he": city_he,
            "city_en": city_en,
            "city_slug": slugify_city(city_en, city_he, locale.country_code, locale.state),
            "country_code": locale.country_code,
            "state": locale.state,
            "timezone": locale.timezone,
            "phone": normalize_phone(row.get("phone")),
            "business_type_he": normalize_text(row.get("business_type_he")),
            "diet_type": _parse_diet(row),
            "record_state": record_state,
            "needs_review": needs_review,
            "corroboration_count": corroboration,
            "branch_label": address if len(addresses) > 1 else None,
            "notes": normalize_text(row.get("notes")),
            **english,
        }
        if locale.postal_code is not None:
            values["postal_code"] = locale.postal_code

        restaurant = restaurants.get(dedupe_key)
        if place_id is not None:
            current_place_id = restaurant.google_business_place_id if restaurant else None
            if place_id != current_place_id:
                values["google_business_place_id"] = place_id
                values["business_place_source"] = BUSINESS_PLACE_SOURCE_SEED_CSV
                values["business_place_resolved_at"] = dt.datetime.now(dt.UTC)

        if restaurant is None:
            restaurant = Restaurant(dedupe_key=dedupe_key, **values)
            session.add(restaurant)
            session.flush()
            restaurants[dedupe_key] = restaurant
            stats.restaurants_created += 1
            _audit(
                session,
                "restaurant",
                restaurant.id,
                AuditAction.CREATE,
                {k: {"before": None, "after": _jsonable(v)} for k, v in values.items()},
                primary_doc,
                run_id,
            )
        else:
            changes = _apply(restaurant, values, stats, "restaurant")
            if changes:
                stats.restaurants_updated += 1
                _audit(
                    session,
                    "restaurant",
                    restaurant.id,
                    AuditAction.UPDATE,
                    changes,
                    primary_doc,
                    run_id,
                )
            else:
                stats.restaurants_unchanged += 1

        if needs_review:
            stats.needs_review += 1

        for slug in certifier_slugs:
            _import_certificate(
                session,
                restaurant,
                certifiers[slug],
                primary_doc,
                row,
                needs_review or record_state is RecordState.UNKNOWN_PENDING_VERIFICATION,
                corroboration,
                claim,
                certificates,
                run_id,
                stats,
                csv_import_keys,
            )


def _import_certificate(
    session: Session,
    restaurant: Restaurant,
    certifier: Certifier,
    document: SourceDocument | None,
    row: dict[str, str],
    provisional: bool,
    corroboration: int,
    claim: RowClaim | None,
    certificates: dict[str, Certificate],
    run_id: Any,
    stats: SeedImportStats,
    csv_import_keys: set[str],
) -> None:
    import_key = f"seed:{restaurant.dedupe_key}:{certifier.slug}"
    csv_import_keys.add(import_key)
    if claim is not None:
        document = None
    list_date = document.source_date if document else None
    verified_at = dt.datetime.combine(list_date, dt.time.min, tzinfo=dt.UTC) if list_date else None

    values: dict[str, Any] = {
        "restaurant_id": restaurant.id,
        "certifier_id": certifier.id,
        # The sources publish neither a level nor any attribute. UNKNOWN level + empty
        # attributes is the honest record; the gate reads that as "cannot confirm".
        "level": CertificationLevel.UNKNOWN,
        "attributes": {},
        "valid_from": list_date,
        "valid_until": None,  # no validity window in these sources — freshness governs
        "state": CertificateState.PENDING if provisional else CertificateState.ACTIVE,
        "source": CertificateSource.RESTAURANT_CLAIM if claim else CertificateSource.OFFICIAL_LIST,
        "source_document_id": document.id if document else None,
        "source_url": claim.source_url if claim else None,
        "source_date": claim.source_date if claim else None,
        "verified_by_label": f"pipeline:{PIPELINE}@{PIPELINE_VERSION}",
        "verified_at": verified_at,
        "corroboration_count": corroboration,
        "notes": normalize_text(row.get("notes")),
    }
    if provisional:
        stats.pending_certificates += 1

    certificate = certificates.get(import_key)
    if certificate is None:
        certificate = Certificate(import_key=import_key, **values)
        session.add(certificate)
        session.flush()
        certificates[import_key] = certificate
        stats.certificates_created += 1
        _audit(
            session,
            "certificate",
            certificate.id,
            AuditAction.CREATE,
            {k: {"before": None, "after": _jsonable(v)} for k, v in values.items()},
            document,
            run_id,
        )
        return

    changes = _apply(certificate, values, stats, "certificate")
    if not changes:
        stats.certificates_unchanged += 1
        return
    stats.certificates_updated += 1
    # A move between ACTIVE / PENDING is a kashrut status change — log it as such.
    action = AuditAction.STATE_CHANGE if "state" in changes else AuditAction.UPDATE
    _audit(session, "certificate", certificate.id, action, changes, document, run_id)


def _audit(
    session: Session,
    entity_type: str,
    entity_id: Any,
    action: AuditAction,
    changes: dict[str, Any],
    document: SourceDocument | None,
    run_id: Any,
) -> None:
    session.add(
        AuditLog(
            entity_type=entity_type,
            entity_id=entity_id,
            action=action,
            changes=changes,
            actor=f"pipeline:{PIPELINE}@{PIPELINE_VERSION}",
            evidence={"source_document": document.slug} if document else {},
            ingestion_run_id=run_id,
        )
    )
