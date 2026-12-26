"""API tests for sign-in, sessions, CSRF, consent and account deletion."""

from __future__ import annotations

import datetime as dt
import uuid
from unittest import mock

from account_support import HEADERS, AccountTestCase, make_token, place
from sqlalchemy import func, select

from app.core.config import settings
from app.models import (
    AuditAction,
    AuditLog,
    SavedList,
    SavedListItem,
    User,
    UserProfile,
    UserSession,
)
from app.services import accounts
from app.services.google_identity import get_google_verifier


class SignInTests(AccountTestCase):
    """Sign-in, cookies and sessions."""

    def _count(self, model: type) -> int:
        """
        Count rows.

        Parameters:
            model (type): Mapped class.

        Return:
            int: Row count.
        """

        return self.session.scalar(select(func.count()).select_from(model))

    def test_sign_in_and_cookie_flags(self) -> None:
        """
        The cookie is HttpOnly, Lax, scoped to /v1 and only its hash is stored.

        Parameters:
            None

        Return:
            None
        """
        response = self.sign_in()
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["email"], "a@example.com")
        self.assertFalse(response.json()["sync_enabled"])
        self.assertEqual(response.headers["cache-control"], "no-store")
        cookie = response.headers["set-cookie"].lower()
        for part in ("httponly", "samesite=lax", "path=/v1", "max-age=7776000"):
            self.assertIn(part, cookie)
        self.assertNotIn("domain=", cookie)
        self.assertNotIn("secure", cookie)
        token = self.client.cookies["kashroot_session"]
        stored = self.session.scalar(select(UserSession.token_hash))
        self.assertEqual(stored, accounts.hash_token(token))
        self.assertEqual(self.client.get("/v1/me").status_code, 200)

    def test_cookie_secure_outside_local(self) -> None:
        """
        Any non-local environment sets Secure.

        Parameters:
            None

        Return:
            None
        """
        with mock.patch.object(settings, "env", "production"):
            cookie = self.sign_in().headers["set-cookie"].lower()
        self.assertIn("; secure", cookie)

    def test_invalid_credential_and_unconfigured(self) -> None:
        """
        A bad token is 401; an unset client id is 503.

        Parameters:
            None

        Return:
            None
        """
        bad = self.sign_in(aud="other")
        self.assertEqual((bad.status_code, bad.json()["detail"]), (401, "invalid_credential"))
        self.assertEqual(bad.headers["cache-control"], "no-store")
        del self.app.dependency_overrides[get_google_verifier]
        with mock.patch.object(settings, "google_oauth_client_id", None):
            response = self.client.post(
                "/v1/auth/google", json={"credential": make_token()}, headers=HEADERS
            )
        self.assertEqual(
            (response.status_code, response.json()["detail"]), (503, "sign_in_unavailable")
        )

    def test_rate_limited(self) -> None:
        """
        Sign-in is limited per client.

        Parameters:
            None

        Return:
            None
        """
        with mock.patch.object(settings, "google_sign_in_rate_limit_per_hour", 1):
            self.assertEqual(self.sign_in().status_code, 200)
            self.assertEqual(self.sign_in().status_code, 429)

    def test_csrf_header_required(self) -> None:
        """
        Every state-changing account route needs the client header.

        Parameters:
            None

        Return:
            None
        """
        self.sign_in()
        calls = [
            ("POST", "/v1/auth/google", {"credential": make_token()}),
            ("POST", "/v1/auth/logout", None),
            ("DELETE", "/v1/me", None),
            ("PUT", "/v1/me/sync", {"enabled": True}),
            ("PUT", "/v1/me/profile", {}),
            ("PUT", "/v1/me/lists", {}),
        ]
        for method, url, body in calls:
            with self.subTest(url=url):
                response = self.client.request(method, url, json=body)
                self.assertEqual(response.status_code, 403)
                self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertEqual(self.client.get("/v1/me").status_code, 200)

    def test_no_email_linking(self) -> None:
        """
        A matching email never signs into an existing row and is not copied.

        Parameters:
            None

        Return:
            None
        """
        admin = User(email="A@example.com", is_active=True)
        self.session.add(admin)
        self.session.commit()
        body = self.sign_in().json()
        self.assertNotEqual(body["id"], str(admin.id))
        self.assertIsNone(body["email"])
        unverified = self.sign_in(
            self.new_client(), sub="sub-2", email="b@example.com", email_verified=False
        )
        self.assertIsNone(unverified.json()["email"])

    def test_same_sub_reuses_account_and_purges_expired(self) -> None:
        """
        A returning user keeps one row and loses expired sessions.

        Parameters:
            None

        Return:
            None
        """
        first = self.sign_in().json()
        self.session.add(
            UserSession(
                user_id=uuid.UUID(first["id"]),
                token_hash="0" * 64,
                expires_at=dt.datetime.now(dt.UTC) - dt.timedelta(days=1),
            )
        )
        self.session.commit()
        second = self.sign_in(name="Renamed").json()
        self.assertEqual(second["id"], first["id"])
        self.assertEqual(second["email"], "a@example.com")
        self.assertEqual(second["display_name"], "Renamed")
        self.assertEqual(self._count(User), 1)
        self.assertEqual(self._count(UserSession), 2)

    def test_first_sign_in_race(self) -> None:
        """
        Losing the insert race retries and finds the winner's row.

        Parameters:
            None

        Return:
            None
        """
        winner = self.sign_in().json()
        real = accounts.find_user_by_sub
        calls = []

        def _stale(session, sub):
            calls.append(sub)

            return None if len(calls) == 1 else real(session, sub)

        with mock.patch.object(accounts, "find_user_by_sub", _stale):
            response = self.sign_in(self.new_client())
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["id"], winner["id"])
        self.assertEqual(len(calls), 2)

    def test_expired_session_and_inactive_user(self) -> None:
        """
        Both are 401, and an inactive user cannot sign in again.

        Parameters:
            None

        Return:
            None
        """
        self.sign_in()
        row = self.session.scalars(select(UserSession)).one()
        row.expires_at = dt.datetime.now(dt.UTC) - dt.timedelta(seconds=1)
        self.session.commit()
        self.assertEqual(self.client.get("/v1/me").status_code, 401)
        self.sign_in()
        self.session.scalars(select(User)).one().is_active = False
        self.session.commit()
        self.assertEqual(self.client.get("/v1/me").status_code, 401)
        self.assertEqual(self.sign_in().status_code, 401)

    def test_logout(self) -> None:
        """
        Logout ends only this session and is 204 when signed out.

        Parameters:
            None

        Return:
            None
        """
        other = self.new_client()
        self.sign_in()
        self.sign_in(other)
        response = self.client.post("/v1/auth/logout", headers=HEADERS)
        self.assertEqual(response.status_code, 204)
        self.assertIn("max-age=0", response.headers["set-cookie"].lower())
        self.assertEqual(self.client.get("/v1/me").status_code, 401)
        self.assertEqual(other.get("/v1/me").status_code, 200)
        self.assertEqual(self.client.post("/v1/auth/logout", headers=HEADERS).status_code, 204)

    def test_delete_account_cascades_and_keeps_audit(self) -> None:
        """
        Deletion removes personal data and leaves audit rows.

        Parameters:
            None

        Return:
            None
        """
        user_id = uuid.UUID(self.sign_in().json()["id"])
        self.enable_sync()
        self.client.put(
            "/v1/me/profile",
            json={
                "base_revision": 0,
                "profile": {
                    "whitelist": [{"certifier_id": self.add_certifier()}],
                    "required_attributes": [],
                },
            },
            headers=HEADERS,
        )
        self.client.put(
            "/v1/me/lists",
            json={
                "base_revision": 0,
                "lists": [
                    {"client_id": "a", "name": "A", "places": [place(self.add_restaurant())]}
                ],
            },
            headers=HEADERS,
        )
        audit = AuditLog(
            actor="someone",
            actor_user_id=user_id,
            action=AuditAction.UPDATE,
            entity_type="restaurant",
            entity_id=uuid.uuid4(),
        )
        self.session.add(audit)
        self.session.commit()
        self.assertEqual(self.client.delete("/v1/me", headers=HEADERS).status_code, 204)
        for model in (User, UserSession, UserProfile, SavedList, SavedListItem):
            self.assertEqual(self._count(model), 0, model.__name__)
        self.session.refresh(audit)
        self.assertIsNone(audit.actor_user_id)
        self.assertEqual(self.client.get("/v1/me").status_code, 401)
