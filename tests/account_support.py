"""Shared helpers for the Google sign-in and sync tests."""

from __future__ import annotations

import datetime as dt
import time
import unittest
import uuid
from types import SimpleNamespace

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient

from app.db.session import get_session
from app.main import create_app
from app.models import Certifier, CertifierType, RecordState, Restaurant
from app.services.google_identity import GoogleTokenVerifier, get_google_verifier
from app.services.rate_limit import InMemoryRateLimitBackend, get_rate_limit_backend

CLIENT_ID = "test-client.apps.googleusercontent.com"
HEADERS = {"X-Kashroot-Client": "web"}
PRIVATE_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)


class StaticKeys:
    """A key source that always returns the test public key."""

    def get_signing_key_from_jwt(self, token: str) -> SimpleNamespace:
        """
        Parse the header as the real client would, then return the test key.

        Parameters:
            token (str): The encoded JWT.

        Return:
            SimpleNamespace: Object exposing ``key``.
        """
        jwt.get_unverified_header(token)

        return SimpleNamespace(key=PRIVATE_KEY.public_key())


def make_token(key: object = PRIVATE_KEY, algorithm: str = "RS256", **claims: object) -> str:
    """
    Sign an ID token; a claim set to ``None`` is left out.

    Parameters:
        key (object): Signing key.
        algorithm (str): Signing algorithm.
        claims (object): Claim overrides.

    Return:
        str: The encoded token.
    """
    payload = {
        "iss": "https://accounts.google.com",
        "aud": CLIENT_ID,
        "sub": "sub-1",
        "exp": int(time.time()) + 600,
        "email": "a@example.com",
        "email_verified": True,
        "name": "Test User",
        "picture": "https://example.com/p.png",
    }
    payload.update(claims)

    return jwt.encode(
        {name: value for name, value in payload.items() if value is not None},
        key,
        algorithm=algorithm,
    )


class AccountTestCase(unittest.TestCase):
    """An app on an in-memory database with a local-key Google verifier."""

    @pytest.fixture(autouse=True)
    def _wire(self, session):
        """
        Build the app around the shared SQLite session.

        Parameters:
            session (Session): The conftest database session.

        Return:
            Iterator[None]: The wired test.
        """
        self.session = session
        self.app = create_app()
        backend = InMemoryRateLimitBackend()

        def _session():
            try:
                yield session
                session.commit()
            except Exception:
                session.rollback()
                raise

        self.app.dependency_overrides[get_session] = _session
        self.app.dependency_overrides[get_google_verifier] = lambda: GoogleTokenVerifier(
            CLIENT_ID, StaticKeys()
        )
        self.app.dependency_overrides[get_rate_limit_backend] = lambda: backend
        self.client = TestClient(self.app)
        yield
        self.client.close()

    def new_client(self) -> TestClient:
        """
        A second browser with its own cookie jar.

        Parameters:
            None

        Return:
            TestClient: The client.
        """

        return TestClient(self.app)

    def sign_in(self, client: TestClient | None = None, **claims: object):
        """
        Sign in with a fresh token.

        Parameters:
            client (TestClient | None): Browser to use.
            claims (object): Token claim overrides.

        Return:
            Response: The sign-in response.
        """

        return (client or self.client).post(
            "/v1/auth/google", json={"credential": make_token(**claims)}, headers=HEADERS
        )

    def enable_sync(self, client: TestClient | None = None, enabled: bool = True):
        """
        Set sync consent.

        Parameters:
            client (TestClient | None): Browser to use.
            enabled (bool): The choice.

        Return:
            Response: The response.
        """

        return (client or self.client).put(
            "/v1/me/sync", json={"enabled": enabled}, headers=HEADERS
        )

    def add_certifier(self) -> str:
        """
        Insert a certifier.

        Parameters:
            None

        Return:
            str: Its id.
        """
        certifier = Certifier(
            slug=f"c_{uuid.uuid4().hex[:8]}",
            name_he="בדיקה",
            name_en="Test",
            type=CertifierType.BADATZ,
            is_active=True,
        )
        self.session.add(certifier)
        self.session.commit()

        return str(certifier.id)

    def add_restaurant(self, name: str = "מסעדה") -> str:
        """
        Insert a restaurant.

        Parameters:
            name (str): Hebrew name.

        Return:
            str: Its id.
        """
        restaurant = Restaurant(
            dedupe_key=f"t:{uuid.uuid4().hex}",
            name_he=name,
            city_he="ירושלים",
            record_state=RecordState.LIST_VERIFIED,
            needs_review=False,
            corroboration_count=1,
            amenities={},
        )
        self.session.add(restaurant)
        self.session.commit()

        return str(restaurant.id)


def place(restaurant_id: str, **overrides: object) -> dict[str, object]:
    """
    Build a request place.

    Parameters:
        restaurant_id (str): Restaurant id.
        overrides (object): Field overrides.

    Return:
        dict[str, object]: The place.
    """
    body = {
        "restaurant_id": restaurant_id,
        "verdict_at_save": "match",
        "certifier_label": "Label",
        "saved_at": dt.datetime(2026, 1, 2, 3, 4, 5, tzinfo=dt.UTC).isoformat(),
    }
    body.update(overrides)

    return body
