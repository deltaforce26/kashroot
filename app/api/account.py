"""Google sign-in, sign-out, the account itself and sync consent.

Endpoints are sync ``def`` so blocking work (JWKS fetch, database) runs in the
threadpool.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy.orm import Session

from app.api.account_deps import get_current_user, require_client_header
from app.api.schemas_account import GoogleSignInRequest, MeOut, SyncRequest
from app.core.config import settings
from app.db.session import get_session
from app.models import User
from app.services import account_consts as consts
from app.services import accounts
from app.services.google_identity import (
    GoogleTokenVerifier,
    InvalidCredentialError,
    SignInUnavailableError,
    get_google_verifier,
)
from app.services.rate_limit import require_google_sign_in_rate_limit

router = APIRouter(prefix="/v1", tags=["account"], dependencies=[Depends(require_client_header)])


def _me(user: User) -> MeOut:
    """
    Present an account.

    Parameters:
        user (User): The account.

    Return:
        MeOut: The response body.
    """

    return MeOut(
        id=user.id,
        email=user.email,
        display_name=user.display_name,
        picture_url=user.picture_url,
        sync_enabled=user.sync_consented_at is not None,
        sync_epoch=user.sync_epoch,
    )


def _cookie_attributes() -> dict[str, object]:
    """
    Attributes shared by setting and clearing the session cookie.

    Parameters:
        None

    Return:
        dict[str, object]: Keyword arguments for Starlette's cookie methods.
    """

    return {
        "path": consts.SESSION_COOKIE_PATH,
        "httponly": True,
        "secure": settings.env != consts.LOCAL_ENV,
        "samesite": consts.SESSION_COOKIE_SAMESITE,
    }


@router.post(
    "/auth/google",
    response_model=MeOut,
    dependencies=[Depends(require_google_sign_in_rate_limit)],
)
def sign_in_with_google(
    body: GoogleSignInRequest,
    response: Response,
    session: Session = Depends(get_session),
    verifier: GoogleTokenVerifier = Depends(get_google_verifier),
) -> MeOut:
    """
    Exchange a Google ID token for a session cookie.

    Parameters:
        body (GoogleSignInRequest): The credential.
        response (Response): Receives the cookie.
        session (Session): Database session.
        verifier (GoogleTokenVerifier): Token verifier.

    Return:
        MeOut: The signed-in account.
    """
    try:
        user, token = accounts.sign_in(session, verifier.verify(body.credential))
    except (InvalidCredentialError, accounts.InactiveUserError) as exc:
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED, detail=consts.ERROR_INVALID_CREDENTIAL
        ) from exc
    except SignInUnavailableError as exc:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, detail=consts.ERROR_SIGN_IN_UNAVAILABLE
        ) from exc

    response.set_cookie(
        consts.SESSION_COOKIE_NAME,
        token,
        max_age=int(consts.SESSION_LIFETIME.total_seconds()),
        **_cookie_attributes(),
    )

    return _me(user)


@router.post("/auth/logout", status_code=status.HTTP_204_NO_CONTENT)
def logout(request: Request, response: Response, session: Session = Depends(get_session)) -> None:
    """
    End this session, if there is one, and clear the cookie.

    Parameters:
        request (Request): The incoming request.
        response (Response): Clears the cookie.
        session (Session): Database session.

    Return:
        None
    """
    token = request.cookies.get(consts.SESSION_COOKIE_NAME)
    if token:
        accounts.sign_out(session, token)
    response.delete_cookie(consts.SESSION_COOKIE_NAME, **_cookie_attributes())


@router.get("/me", response_model=MeOut)
def get_me(user: User = Depends(get_current_user)) -> MeOut:
    """
    Return the signed-in account.

    Parameters:
        user (User): The signed-in account.

    Return:
        MeOut: The account.
    """

    return _me(user)


@router.delete("/me", status_code=status.HTTP_204_NO_CONTENT)
def delete_me(
    response: Response,
    user: User = Depends(get_current_user),
    session: Session = Depends(get_session),
) -> None:
    """
    Delete the account with its sessions, profile and lists.

    Parameters:
        response (Response): Clears the cookie.
        user (User): The signed-in account.
        session (Session): Database session.

    Return:
        None
    """
    accounts.delete_account(session, user.id)
    response.delete_cookie(consts.SESSION_COOKIE_NAME, **_cookie_attributes())


@router.put("/me/sync", response_model=MeOut)
def put_sync(
    body: SyncRequest,
    user: User = Depends(get_current_user),
    session: Session = Depends(get_session),
) -> MeOut:
    """
    Grant or withdraw sync consent.

    Parameters:
        body (SyncRequest): The choice.
        user (User): The signed-in account.
        session (Session): Database session.

    Return:
        MeOut: The updated account.
    """

    return _me(accounts.set_sync(session, user.id, body.enabled))
