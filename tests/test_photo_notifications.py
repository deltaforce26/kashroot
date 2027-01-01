"""Certificate-photo upload email notifications (``app.services.notifications``).

Covers the public upload router wiring (``POST /v1/restaurants/{id}/certificate-photo``
queues exactly one send on success, via a fake sender override) and the skip /
failure paths that must never fail the upload itself.
"""

from __future__ import annotations

import datetime as dt
import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.api.deps import get_media_storage
from app.core.config import settings
from app.db.session import get_session
from app.main import create_app
from app.models import (
    Certificate,
    CertificateEvidencePhoto,
    CertificateSource,
    CertificateState,
    CertificationLevel,
    Certifier,
    CertifierType,
    RecordState,
    Restaurant,
    RestaurantStatus,
)
from app.services.notifications import get_email_sender
from app.services.notifications_photo import (
    build_photo_uploaded_email,
    notify_photo_uploaded,
)
from app.services.rate_limit import InMemoryRateLimitBackend, get_rate_limit_backend
from app.storage import InMemoryMediaStorage

JPEG_BYTES = b"\xff\xd8\xff\xe0" + b"\x00" * 128
PDF_BYTES = b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n" + b"0" * 128


class RecordingSender:
    """A fake :class:`~app.services.notifications.EmailSender` that records every call."""

    def __init__(self) -> None:
        self.calls: list[dict[str, object]] = []

    def send(self, *, to, subject, html_body, text_body) -> None:  # noqa: ANN001
        self.calls.append(
            {"to": list(to), "subject": subject, "html_body": html_body, "text_body": text_body}
        )


class RaisingSender:
    """A fake :class:`~app.services.notifications.EmailSender` whose ``send`` always raises."""

    def send(self, *, to, subject, html_body, text_body) -> None:  # noqa: ANN001
        raise RuntimeError("resend is down")


@pytest.fixture
def recording_sender() -> RecordingSender:
    return RecordingSender()


@pytest.fixture
def client(session, monkeypatch, recording_sender):
    monkeypatch.setattr(settings, "admin_api_tokens", {})
    app = create_app()

    def _override_session():
        yield session
        session.commit()

    app.dependency_overrides[get_session] = _override_session
    app.dependency_overrides[get_media_storage] = lambda: InMemoryMediaStorage()
    app.dependency_overrides[get_email_sender] = lambda: recording_sender
    app.dependency_overrides[get_rate_limit_backend] = lambda: InMemoryRateLimitBackend()
    with TestClient(app) as test_client:
        yield test_client


def make_certifier(session: Session) -> Certifier:
    certifier = Certifier(
        slug=f"certifier_{uuid.uuid4().hex[:8]}",
        name_he='בד"ץ בדיקה',
        name_en="Badatz Test",
        type=CertifierType.BADATZ,
        is_active=True,
    )
    session.add(certifier)
    session.flush()
    return certifier


def make_restaurant(session: Session) -> Restaurant:
    restaurant = Restaurant(
        dedupe_key=f"test:{uuid.uuid4().hex}",
        name_he="מסעדת בדיקה",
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


def make_certificate(session: Session, restaurant: Restaurant, certifier: Certifier) -> Certificate:
    certificate = Certificate(
        restaurant_id=restaurant.id,
        certifier_id=certifier.id,
        level=CertificationLevel.UNKNOWN,
        attributes={},
        state=CertificateState.ACTIVE,
        source=CertificateSource.OFFICIAL_LIST,
        corroboration_count=1,
    )
    session.add(certificate)
    session.flush()
    return certificate


def make_cert_chain(session: Session) -> tuple[Restaurant, Certificate]:
    certifier = make_certifier(session)
    restaurant = make_restaurant(session)
    certificate = make_certificate(session, restaurant, certifier)
    return restaurant, certificate


def upload_photo(client: TestClient, restaurant_id, certificate_id, **file_kwargs):
    filename = file_kwargs.get("filename", "photo.jpg")
    data = file_kwargs.get("data", JPEG_BYTES)
    content_type = file_kwargs.get("content_type", "image/jpeg")
    return client.post(
        f"/v1/restaurants/{restaurant_id}/certificate-photo",
        data={"certificate_id": str(certificate_id)},
        files={"file": (filename, data, content_type)},
    )


def configure_email(monkeypatch, *, admin_base_url: str | None = None) -> None:
    monkeypatch.setattr(settings, "resend_api_key", "re_test_key")
    monkeypatch.setattr(settings, "report_email_from", "reports@kashroot.example")
    monkeypatch.setattr(settings, "report_email_to", "mod1@example.com")
    if admin_base_url is not None:
        monkeypatch.setattr(settings, "admin_base_url", admin_base_url)


# ---------------------------------------------------------- certificate photo upload


def test_photo_upload_sends_one_email_with_expected_fields(
    client, session, recording_sender, monkeypatch
) -> None:
    configure_email(monkeypatch, admin_base_url="https://admin.kashroot.example")

    restaurant, certificate = make_cert_chain(session)

    response = upload_photo(client, restaurant.id, certificate.id)
    assert response.status_code == 201
    photo_id = response.json()["photo_id"]

    assert len(recording_sender.calls) == 1
    call = recording_sender.calls[0]
    assert call["to"] == ["mod1@example.com"]
    assert "pending review" in call["subject"]
    assert restaurant.name_he in call["subject"]
    assert photo_id in call["html_body"]
    assert certificate.id.hex in call["html_body"].replace("-", "")
    assert "image/jpeg" in call["html_body"]
    assert "https://admin.kashroot.example/photos?photo_id=" in call["html_body"]
    assert photo_id in call["text_body"]


def test_photo_upload_without_admin_base_url_sends_email_without_link(
    client, session, recording_sender, monkeypatch
) -> None:
    configure_email(monkeypatch)
    monkeypatch.setattr(settings, "admin_base_url", None)

    restaurant, certificate = make_cert_chain(session)

    response = upload_photo(client, restaurant.id, certificate.id)
    assert response.status_code == 201
    assert len(recording_sender.calls) == 1
    assert "Open in moderation console" not in recording_sender.calls[0]["html_body"]
    assert "Admin link:" not in recording_sender.calls[0]["text_body"]


def test_photo_upload_unconfigured_sends_no_email_and_still_201(
    client, session, recording_sender
) -> None:
    restaurant, certificate = make_cert_chain(session)

    response = upload_photo(client, restaurant.id, certificate.id)
    assert response.status_code == 201
    assert recording_sender.calls == []


def test_photo_upload_conflict_sends_no_email(
    client, session, recording_sender, monkeypatch
) -> None:
    configure_email(monkeypatch)

    restaurant, certificate = make_cert_chain(session)
    certificate.evidence_photo_key = "cert-evidence/already-accepted.jpg"
    session.flush()

    response = upload_photo(client, restaurant.id, certificate.id)
    assert response.status_code == 409
    assert recording_sender.calls == []


def test_photo_upload_unsupported_media_type_sends_no_email(
    client, session, recording_sender, monkeypatch
) -> None:
    configure_email(monkeypatch)

    restaurant, certificate = make_cert_chain(session)

    response = upload_photo(
        client,
        restaurant.id,
        certificate.id,
        filename="scan.pdf",
        data=PDF_BYTES,
        content_type="application/pdf",
    )
    assert response.status_code == 415
    assert recording_sender.calls == []


def test_photo_upload_rate_limited_sends_no_email(
    client, session, recording_sender, monkeypatch
) -> None:
    configure_email(monkeypatch)
    monkeypatch.setattr(settings, "photo_upload_rate_limit_per_hour", 0)

    restaurant, certificate = make_cert_chain(session)

    response = upload_photo(client, restaurant.id, certificate.id)
    assert response.status_code == 429
    assert recording_sender.calls == []


def test_photo_upload_sender_raising_still_returns_201(client, session, monkeypatch) -> None:
    configure_email(monkeypatch)
    client.app.dependency_overrides[get_email_sender] = lambda: RaisingSender()

    restaurant, certificate = make_cert_chain(session)

    response = upload_photo(client, restaurant.id, certificate.id)
    assert response.status_code == 201

    photo_id = uuid.UUID(response.json()["photo_id"])
    photo = session.get(CertificateEvidencePhoto, photo_id)
    assert photo is not None


# ---------------------------------------------------------------- notify_photo_uploaded


def test_notify_photo_uploaded_no_recipients_is_a_noop() -> None:
    sender = RecordingSender()
    notify_photo_uploaded(
        sender,
        to=[],
        restaurant_id=uuid.uuid4(),
        restaurant_name="Test",
        certificate_id=uuid.uuid4(),
        certifier_name="Badatz Test",
        photo_id=uuid.uuid4(),
        content_type="image/jpeg",
        size_bytes=1024,
        uploaded_at=dt.datetime.now(dt.UTC),
        admin_base_url=None,
    )
    assert sender.calls == []


def test_notify_photo_uploaded_swallows_sender_errors() -> None:
    notify_photo_uploaded(
        RaisingSender(),
        to=["mod@example.com"],
        restaurant_id=uuid.uuid4(),
        restaurant_name="Test",
        certificate_id=uuid.uuid4(),
        certifier_name="Badatz Test",
        photo_id=uuid.uuid4(),
        content_type="image/jpeg",
        size_bytes=1024,
        uploaded_at=dt.datetime.now(dt.UTC),
        admin_base_url=None,
    )


def test_build_photo_uploaded_email_html_escapes_names() -> None:
    photo_id = uuid.uuid4()
    subject, html_body, text_body = build_photo_uploaded_email(
        restaurant_id=uuid.uuid4(),
        restaurant_name="<script>alert('x')</script>",
        certificate_id=uuid.uuid4(),
        certifier_name="Badatz & Co",
        photo_id=photo_id,
        content_type="image/jpeg",
        size_bytes=128,
        uploaded_at=dt.datetime(2026, 1, 1, tzinfo=dt.UTC),
        admin_base_url="https://admin.kashroot.example",
    )
    assert "<script>alert" not in html_body
    assert "&lt;script&gt;" in html_body
    assert "Badatz &amp; Co" in html_body
    assert str(photo_id) in html_body
    assert "https://admin.kashroot.example/photos?photo_id=" in html_body
    assert "<script>alert('x')</script>" in subject
    assert "<script>alert('x')</script>" in text_body
