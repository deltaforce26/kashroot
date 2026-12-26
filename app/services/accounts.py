"""Accounts, sessions and sync consent. Never logs tokens, emails or profile data."""

from __future__ import annotations

import datetime as dt
import hashlib
import secrets
import uuid

from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models import SavedList, User, UserProfile, UserSession
from app.services import account_consts as consts
from app.services.google_identity import GoogleIdentity


class InactiveUserError(Exception):
    """The account exists but has been deactivated."""


def hash_token(token: str) -> str:
    """
    Hash a session token for storage and lookup.

    Parameters:
        token (str): The raw cookie value.

    Return:
        str: Hex SHA-256 digest.
    """

    return hashlib.sha256(token.encode()).hexdigest()


def _claimable_email(
    session: Session, identity: GoogleIdentity, user_id: uuid.UUID | None
) -> str | None:
    """
    Decide whether the token's email may be stored on this account.

    Parameters:
        session (Session): Database session.
        identity (GoogleIdentity): The verified identity.
        user_id (uuid.UUID | None): The account being updated, ``None`` for a new one.

    Return:
        str | None: The email when it is verified and on no other row.
    """
    email = identity.email
    if not identity.email_verified or email is None or len(email) > consts.MAX_EMAIL_LENGTH:
        return None

    query = select(User.id).where(func.lower(User.email) == email.lower())
    if user_id is not None:
        query = query.where(User.id != user_id)

    return None if session.scalar(query.limit(1)) is not None else email


def _picture_url(picture: str | None) -> str | None:
    """
    Accept only a reasonably sized https picture URL.

    Parameters:
        picture (str | None): The token's ``picture`` claim.

    Return:
        str | None: The URL, or ``None``.
    """
    if picture is None or len(picture) > consts.MAX_PICTURE_URL_LENGTH:
        return None

    return picture if picture.startswith(consts.PICTURE_URL_SCHEME) else None


def find_user_by_sub(session: Session, sub: str) -> User | None:
    """
    Look an account up by Google subject id, the only identity key.

    Parameters:
        session (Session): Database session.
        sub (str): Google subject id.

    Return:
        User | None: The account, if any.
    """

    return session.scalar(select(User).where(User.google_sub == sub))


def _upsert_user(session: Session, identity: GoogleIdentity) -> User:
    """
    Create or refresh the account for a verified identity and flush it.

    Parameters:
        session (Session): Database session.
        identity (GoogleIdentity): The verified identity.

    Return:
        User: The account.
    """
    user = find_user_by_sub(session, identity.sub)
    if user is None:
        user = User(
            google_sub=identity.sub,
            email=_claimable_email(session, identity, None),
            is_active=True,
            sync_epoch=0,
            profile_revision=0,
            lists_revision=0,
        )
        session.add(user)
    elif not user.is_active:
        raise InactiveUserError
    else:
        user.email = _claimable_email(session, identity, user.id) or user.email

    name = identity.name
    user.display_name = name[: consts.MAX_DISPLAY_NAME_LENGTH] if name else None
    user.picture_url = _picture_url(identity.picture)
    session.flush()

    return user


def sign_in(session: Session, identity: GoogleIdentity) -> tuple[User, str]:
    """
    Sign a verified identity in: upsert the account, open a session and commit.

    Two simultaneous first sign-ins collide on a unique constraint; the loser rolls
    back and retries, finding the winner's row. The user's expired sessions are purged.

    Parameters:
        session (Session): Database session with no pending work of the caller's.
        identity (GoogleIdentity): The verified identity.

    Return:
        tuple[User, str]: The account and the raw session token for the cookie.
    """
    for attempt in range(1, consts.SIGN_IN_ATTEMPTS + 1):
        try:
            user = _upsert_user(session, identity)
            break
        except IntegrityError:
            session.rollback()
            if attempt == consts.SIGN_IN_ATTEMPTS:
                raise

    now = dt.datetime.now(dt.UTC)
    session.execute(
        delete(UserSession).where(UserSession.user_id == user.id, UserSession.expires_at <= now)
    )
    token = secrets.token_urlsafe(consts.SESSION_TOKEN_BYTES)
    session.add(
        UserSession(
            user_id=user.id,
            token_hash=hash_token(token),
            expires_at=now + consts.SESSION_LIFETIME,
        )
    )
    session.commit()

    return user, token


def user_for_token(session: Session, token: str) -> User | None:
    """
    Resolve a session token to its active account.

    Parameters:
        session (Session): Database session.
        token (str): The raw cookie value.

    Return:
        User | None: The account, or ``None`` when unknown, expired or inactive.
    """

    return session.scalar(
        select(User)
        .join(UserSession, UserSession.user_id == User.id)
        .where(
            UserSession.token_hash == hash_token(token),
            UserSession.expires_at > dt.datetime.now(dt.UTC),
            User.is_active.is_(True),
        )
    )


def sign_out(session: Session, token: str) -> None:
    """
    Delete one session and commit.

    Parameters:
        session (Session): Database session.
        token (str): The raw cookie value.

    Return:
        None
    """
    session.execute(delete(UserSession).where(UserSession.token_hash == hash_token(token)))
    session.commit()


def lock_user(session: Session, user_id: uuid.UUID) -> User:
    """
    Take the account's row lock and re-read it, serialising writes per user.

    Parameters:
        session (Session): Database session.
        user_id (uuid.UUID): The account.

    Return:
        User: The freshly read, locked account.
    """

    return session.scalars(
        select(User)
        .where(User.id == user_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).one()


def set_sync(session: Session, user_id: uuid.UUID, enabled: bool) -> User:
    """
    Record or withdraw sync consent, and commit.

    Withdrawal deletes the server-side profile and lists and bumps both revisions, so a
    device still holding an old base cannot overwrite a later state. Each transition from
    disabled to enabled starts a new ``sync_epoch``, so such a device does not read the
    emptied account as deletions. The row lock makes concurrent toggles count once.

    Parameters:
        session (Session): Database session.
        user_id (uuid.UUID): The account.
        enabled (bool): Whether the user consents.

    Return:
        User: The updated account.
    """
    user = lock_user(session, user_id)
    if enabled and user.sync_consented_at is None:
        user.sync_consented_at = dt.datetime.now(dt.UTC)
        user.sync_epoch += 1
    elif not enabled and user.sync_consented_at is not None:
        user.sync_consented_at = None
        user.profile_revision += 1
        user.lists_revision += 1
        session.execute(delete(UserProfile).where(UserProfile.user_id == user_id))
        session.execute(delete(SavedList).where(SavedList.user_id == user_id))
    session.commit()

    return user


def delete_account(session: Session, user_id: uuid.UUID) -> None:
    """
    Delete the account and commit; foreign keys cascade to sessions, profile and lists.

    Parameters:
        session (Session): Database session.
        user_id (uuid.UUID): The account.

    Return:
        None
    """
    session.execute(delete(User).where(User.id == user_id))
    session.commit()
