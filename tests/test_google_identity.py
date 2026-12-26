"""Tests for ``app.services.google_identity``."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time
import unittest
from unittest import mock

import jwt
from account_support import CLIENT_ID, PRIVATE_KEY, StaticKeys, make_token
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import HTTPException

from app.core.config import settings
from app.services import google_identity as identity_module
from app.services.google_identity import (
    GoogleTokenVerifier,
    InvalidCredentialError,
    SignInUnavailableError,
    get_google_verifier,
)


def _segment(data: dict) -> str:
    """
    Base64url-encode a JSON segment.

    Parameters:
        data (dict): Segment content.

    Return:
        str: Encoded segment.
    """

    return base64.urlsafe_b64encode(json.dumps(data).encode()).rstrip(b"=").decode()


class VerifierTests(unittest.TestCase):
    """Claim and signature checks."""

    def setUp(self) -> None:
        """
        Build a verifier on the local key.

        Parameters:
            None

        Return:
            None
        """
        self.verifier = GoogleTokenVerifier(CLIENT_ID, StaticKeys())

    def _rejected(self, token: str) -> None:
        """
        Assert the token is refused.

        Parameters:
            token (str): Encoded token.

        Return:
            None
        """
        with self.assertRaises(InvalidCredentialError):
            self.verifier.verify(token)

    def test_valid_token_both_issuers(self) -> None:
        """
        Both issuer spellings are accepted.

        Parameters:
            None

        Return:
            None
        """
        for issuer in ("accounts.google.com", "https://accounts.google.com"):
            identity = self.verifier.verify(make_token(iss=issuer))
            self.assertEqual(identity.sub, "sub-1")
            self.assertTrue(identity.email_verified)

    def test_bad_claims(self) -> None:
        """
        Wrong or missing claims are refused.

        Parameters:
            None

        Return:
            None
        """
        cases = [
            {"aud": "other"},
            {"aud": [CLIENT_ID, "other"]},
            {"aud": None},
            {"iss": "https://evil.example"},
            {"iss": None},
            {"exp": int(time.time()) - 3600},
            {"exp": None},
            {"sub": None},
            {"sub": ""},
        ]
        for claims in cases:
            with self.subTest(claims=claims):
                self._rejected(make_token(**claims))

    def test_string_email_verified_is_not_verified(self) -> None:
        """
        Only a boolean ``true`` counts.

        Parameters:
            None

        Return:
            None
        """
        self.assertFalse(self.verifier.verify(make_token(email_verified="false")).email_verified)

    def test_bad_signature_and_garbage(self) -> None:
        """
        A foreign key or a malformed token is refused.

        Parameters:
            None

        Return:
            None
        """
        other = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        self._rejected(make_token(key=other))
        self._rejected("not-a-jwt")

    def test_algorithm_confusion(self) -> None:
        """
        HMAC signed with the public key, and unsigned tokens, are refused.

        Parameters:
            None

        Return:
            None
        """
        public_pem = PRIVATE_KEY.public_key().public_bytes(
            serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo
        )
        claims = jwt.decode(make_token(), options={"verify_signature": False})
        body = f"{_segment({'alg': 'HS256', 'typ': 'JWT'})}.{_segment(claims)}"
        mac = hmac.new(public_pem, body.encode(), hashlib.sha256).digest()
        self._rejected(f"{body}.{base64.urlsafe_b64encode(mac).rstrip(b'=').decode()}")
        self._rejected(f"{_segment({'alg': 'none'})}.{_segment(claims)}.")

    def test_jwks_unreachable(self) -> None:
        """
        A failed key fetch is reported as unavailable, not as a bad credential.

        Parameters:
            None

        Return:
            None
        """
        client = jwt.PyJWKClient("https://jwks.invalid/certs", timeout=1)
        failure = jwt.PyJWKClientConnectionError("down")
        with mock.patch.object(client, "fetch_data", side_effect=failure):
            with self.assertRaises(SignInUnavailableError):
                GoogleTokenVerifier(CLIENT_ID, client).verify(
                    jwt.encode({}, PRIVATE_KEY, algorithm="RS256", headers={"kid": "k"})
                )

    def test_jwks_client_is_cached_with_timeout(self) -> None:
        """
        One client is shared and it has a network timeout.

        Parameters:
            None

        Return:
            None
        """
        client = identity_module._jwks_client()
        self.assertIs(client, identity_module._jwks_client())
        self.assertEqual(client.timeout, 5)

    def test_unset_client_id_is_503(self) -> None:
        """
        Without configuration the dependency answers 503.

        Parameters:
            None

        Return:
            None
        """
        with mock.patch.object(settings, "google_oauth_client_id", None):
            with self.assertRaises(HTTPException) as raised:
                get_google_verifier()
        self.assertEqual(raised.exception.status_code, 503)


if __name__ == "__main__":
    unittest.main()
