"""Certificate-photo upload notification email (``app.services.notifications``).

``POST /v1/restaurants/{id}/certificate-photo`` queues :func:`notify_photo_uploaded`
after a successful public upload. Sending uses the same Resend sender and recipients
as flag-report emails, and never raises — a send failure must not fail the upload.
"""

from __future__ import annotations

import datetime as dt
import html
import uuid
from collections.abc import Sequence

from app.services.notifications import EmailSender, admin_console_link, deliver_notification_email
from app.services.notifications_consts import (
    ADMIN_PHOTOS_QUEUE_PATH,
    EMAIL_PHOTO_SUBJECT_TEMPLATE,
    EMAIL_UNKNOWN_CERTIFIER_PLACEHOLDER,
    LOG_LABEL_CERTIFICATE_PHOTO,
)


def _admin_photos_link(admin_base_url: str | None, photo_id: uuid.UUID) -> str | None:
    """
    Build a link to the moderation console's photo queue for one photo, when a base
    URL is configured.

    Parameters:
        admin_base_url (str | None): ``KASHROOT_ADMIN_BASE_URL``, or None.
        photo_id (uuid.UUID): The evidence photo to deep-link to.

    Return:
        str | None: The link, or None when no base URL is configured.
    """
    return admin_console_link(admin_base_url, ADMIN_PHOTOS_QUEUE_PATH, "photo_id", photo_id)


def build_photo_uploaded_email(
    *,
    restaurant_id: uuid.UUID,
    restaurant_name: str,
    certificate_id: uuid.UUID,
    certifier_name: str | None,
    photo_id: uuid.UUID,
    content_type: str,
    size_bytes: int,
    uploaded_at: dt.datetime,
    admin_base_url: str | None,
) -> tuple[str, str, str]:
    """
    Render the subject, HTML body and plain-text body for one certificate-photo-
    upload notification email.

    ``restaurant_name`` and ``certifier_name`` are HTML-escaped before they reach the
    HTML body, matching ``build_flag_report_email``.

    Parameters:
        restaurant_id (uuid.UUID): The restaurant whose certificate was photographed.
        restaurant_name (str): The restaurant's display name (Hebrew or English).
        certificate_id (uuid.UUID): The certificate the photo is evidence for.
        certifier_name (str | None): That certificate's certifier name, if any.
        photo_id (uuid.UUID): The newly created evidence-photo row's id.
        content_type (str): The photo's normalized Content-Type (e.g.
            ``"image/jpeg"``).
        size_bytes (int): The uploaded file's size in bytes.
        uploaded_at (dt.datetime): When the photo was uploaded.
        admin_base_url (str | None): ``KASHROOT_ADMIN_BASE_URL``, or None.

    Return:
        tuple[str, str, str]: ``(subject, html_body, text_body)``. Never includes the
            image itself or a presigned URL — the admin opens it from the queue.
    """
    safe_restaurant_name = html.escape(restaurant_name)
    safe_certifier_name = html.escape(certifier_name) if certifier_name else None
    certifier_display = certifier_name or EMAIL_UNKNOWN_CERTIFIER_PLACEHOLDER
    safe_certifier_display = safe_certifier_name or EMAIL_UNKNOWN_CERTIFIER_PLACEHOLDER

    subject = EMAIL_PHOTO_SUBJECT_TEMPLATE.format(restaurant_name=restaurant_name)
    admin_link = _admin_photos_link(admin_base_url, photo_id)
    uploaded_at_str = uploaded_at.isoformat()

    admin_link_html = (
        f'<p><a href="{admin_link}">Open in moderation console</a></p>' if admin_link else ""
    )
    admin_link_text = f"\nAdmin link: {admin_link}" if admin_link else ""

    html_body = (
        "<div>"
        "<h2>New certificate photo pending review</h2>"
        "<ul>"
        f"<li>Restaurant: {safe_restaurant_name} ({restaurant_id})</li>"
        f"<li>Certificate: {certificate_id} ({safe_certifier_display})</li>"
        f"<li>Photo id: {photo_id}</li>"
        f"<li>Content type: {content_type}</li>"
        f"<li>Size: {size_bytes} bytes</li>"
        f"<li>Uploaded at: {uploaded_at_str}</li>"
        "</ul>"
        f"{admin_link_html}"
        "</div>"
    )
    text_body = (
        "New certificate photo pending review\n\n"
        f"Restaurant: {restaurant_name} ({restaurant_id})\n"
        f"Certificate: {certificate_id} ({certifier_display})\n"
        f"Photo id: {photo_id}\n"
        f"Content type: {content_type}\n"
        f"Size: {size_bytes} bytes\n"
        f"Uploaded at: {uploaded_at_str}"
        f"{admin_link_text}"
    )

    return subject, html_body, text_body


def notify_photo_uploaded(
    sender: EmailSender,
    *,
    to: Sequence[str],
    restaurant_id: uuid.UUID,
    restaurant_name: str,
    certificate_id: uuid.UUID,
    certifier_name: str | None,
    photo_id: uuid.UUID,
    content_type: str,
    size_bytes: int,
    uploaded_at: dt.datetime,
    admin_base_url: str | None,
) -> None:
    """
    Send the certificate-photo-upload notification email, swallowing every error.

    Meant to run as a ``BackgroundTasks`` callback, strictly after the photo row is
    committed, for a successful anonymous public upload only — a rate-limited,
    rejected (409/413/415) or otherwise failed upload never reaches here and sends no
    email (PRD §13 fail-safe: the upload has already succeeded once the photo row
    exists PENDING_REVIEW).

    Parameters:
        sender (EmailSender): The sender to use (from ``get_email_sender``).
        to (Sequence[str]): Recipient addresses (``KASHROOT_REPORT_EMAIL_TO``,
            already parsed).
        restaurant_id (uuid.UUID): The restaurant whose certificate was photographed.
        restaurant_name (str): The restaurant's display name.
        certificate_id (uuid.UUID): The certificate the photo is evidence for.
        certifier_name (str | None): That certificate's certifier name, if any.
        photo_id (uuid.UUID): The newly created evidence-photo row's id.
        content_type (str): The photo's normalized Content-Type.
        size_bytes (int): The uploaded file's size in bytes.
        uploaded_at (dt.datetime): When the photo was uploaded.
        admin_base_url (str | None): ``KASHROOT_ADMIN_BASE_URL``, or None.

    Return:
        None
    """
    subject, html_body, text_body = build_photo_uploaded_email(
        restaurant_id=restaurant_id,
        restaurant_name=restaurant_name,
        certificate_id=certificate_id,
        certifier_name=certifier_name,
        photo_id=photo_id,
        content_type=content_type,
        size_bytes=size_bytes,
        uploaded_at=uploaded_at,
        admin_base_url=admin_base_url,
    )
    deliver_notification_email(
        sender,
        label=LOG_LABEL_CERTIFICATE_PHOTO,
        entity_id=photo_id,
        to=to,
        subject=subject,
        html_body=html_body,
        text_body=text_body,
    )
