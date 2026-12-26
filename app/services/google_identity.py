"""Verification of Google Identity Services ID tokens.

The verifier is reached through the :func:`get_google_verifier` FastAPI dependency so
tests can substitute one backed by a locally generated key.
"""

from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
from typing import Any, Protocol

import jwt
from fastapi import HTTPException, status

from app.core.config import settings
from app.services import account_consts as consts


class InvalidCredentialError(Exception):
    """The presented credential is not a valid Google ID token for this app."""


class SignInUnavailableError(Exception):
    """Google's signing keys could not be obtained."""


@dataclass(frozen=True)
class GoogleIdentity:
    """The claims of a verified ID token that the app uses."""

    sub: str
    email: str | None
    email_verified: bool
    name: str | None
    picture: str | None


class SigningKeySource(Protocol):
    """Anything that resolves a token to its signing key, such as ``jwt.PyJWKClient``."""

    def get_signing_key_from_jwt(self, token: str) -> Any:
        """
        Find the key that signed ``token``.

        Parameters:
            token (str): The encoded JWT.

        Return:
            Any: An object whose ``key`` attribute is the public key.
        """
        ...


def _text_claim(claims: dict[str, Any], name: str) -> str | None:
    """
    Read an optional string claim.

    Parameters:
        claims (dict[str, Any]): Decoded token claims.
        name (str): Claim name.

    Return:
        str | None: The claim when it is a non-empty string.
    """
    value = claims.get(name)

    return value if isinstance(value, str) and value else None


class GoogleTokenVerifier:
    """Checks signature, algorithm, audience, issuer, expiry and subject."""

    def __init__(self, client_id: str, key_source: SigningKeySource) -> None:
        """
        Build a verifier for one OAuth client.

        Parameters:
            client_id (str): The expected ``aud`` claim.
            key_source (SigningKeySource): Source of Google's public keys.

        Return:
            None
        """
        self._client_id = client_id
        self._key_source = key_source

    def verify(self, credential: str) -> GoogleIdentity:
        """
        Verify an ID token.

        Parameters:
            credential (str): The encoded ID token.

        Return:
            GoogleIdentity: The verified identity.
        """
        claims = self._decode(credential)
        sub = _text_claim(claims, "sub")
        if claims.get("aud") != self._client_id or sub is None:
            raise InvalidCredentialError
        if len(sub) > consts.MAX_GOOGLE_SUB_LENGTH:
            raise InvalidCredentialError

        return GoogleIdentity(
            sub=sub,
            email=_text_claim(claims, "email"),
            email_verified=claims.get("email_verified") is True,
            name=_text_claim(claims, "name"),
            picture=_text_claim(claims, "picture"),
        )

    def _decode(self, credential: str) -> dict[str, Any]:
        """
        Decode and validate the token, translating library errors.

        Parameters:
            credential (str): The encoded ID token.

        Return:
            dict[str, Any]: The validated claims.
        """
        try:
            key = self._key_source.get_signing_key_from_jwt(credential).key

            return jwt.decode(
                credential,
                key,
                algorithms=consts.GOOGLE_TOKEN_ALGORITHMS,
                audience=self._client_id,
                issuer=list(consts.GOOGLE_ISSUERS),
                leeway=consts.GOOGLE_CLOCK_LEEWAY_SECONDS,
                options={"require": consts.GOOGLE_REQUIRED_CLAIMS},
            )
        except jwt.PyJWKClientConnectionError as exc:
            raise SignInUnavailableError from exc
        except (jwt.InvalidTokenError, jwt.PyJWKClientError) as exc:
            raise InvalidCredentialError from exc
        except (jwt.PyJWTError, ValueError) as exc:
            raise SignInUnavailableError from exc


@lru_cache
def _jwks_client() -> jwt.PyJWKClient:
    """
    Build the process-wide JWKS client, which caches Google's key set.

    Parameters:
        None

    Return:
        jwt.PyJWKClient: The shared client.
    """

    return jwt.PyJWKClient(
        consts.GOOGLE_JWKS_URL,
        lifespan=consts.GOOGLE_JWKS_CACHE_SECONDS,
        timeout=consts.GOOGLE_JWKS_TIMEOUT_SECONDS,
    )


def get_google_verifier() -> GoogleTokenVerifier:
    """
    FastAPI dependency providing the token verifier, or 503 when unconfigured.

    Parameters:
        None

    Return:
        GoogleTokenVerifier: A verifier for the configured OAuth client.
    """
    if not settings.google_oauth_client_id:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, detail=consts.ERROR_SIGN_IN_UNAVAILABLE
        )

    return GoogleTokenVerifier(settings.google_oauth_client_id, _jwks_client())
