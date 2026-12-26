"""``/v1/me`` synced data: read it, replace the profile, replace the lists."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.api.account_deps import get_current_user, require_client_header
from app.api.schemas_account import DataOut, ListsPut, ListsPutOut, ProfilePut, ProfilePutOut
from app.db.session import get_session
from app.models import User
from app.services import account_consts as consts
from app.services import account_sync

router = APIRouter(prefix="/v1/me", tags=["account"], dependencies=[Depends(require_client_header)])


@contextmanager
def _sync_errors() -> Iterator[None]:
    """
    Translate sync service errors into HTTP responses.

    Parameters:
        None

    Return:
        Iterator[None]: The guarded block.
    """
    try:
        yield
    except account_sync.SyncDisabledError as exc:
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail=consts.ERROR_SYNC_DISABLED) from exc
    except account_sync.RevisionConflictError as exc:
        raise HTTPException(
            status.HTTP_409_CONFLICT, detail=consts.ERROR_REVISION_CONFLICT
        ) from exc
    except account_sync.UnknownCertifierError as exc:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY, detail=consts.ERROR_UNKNOWN_CERTIFIER
        ) from exc


@router.get("/data", response_model=DataOut)
def get_data(
    user: User = Depends(get_current_user), session: Session = Depends(get_session)
) -> DataOut:
    """
    Return the synced profile and lists.

    Parameters:
        user (User): The signed-in account.
        session (Session): Database session.

    Return:
        DataOut: Synced data with revisions.
    """
    with _sync_errors():
        return account_sync.read_data(session, user.id)


@router.put("/profile", response_model=ProfilePutOut)
def put_profile(
    body: ProfilePut,
    user: User = Depends(get_current_user),
    session: Session = Depends(get_session),
) -> ProfilePutOut:
    """
    Replace the synced profile.

    Parameters:
        body (ProfilePut): The write.
        user (User): The signed-in account.
        session (Session): Database session.

    Return:
        ProfilePutOut: Stored profile and revision.
    """
    with _sync_errors():
        return account_sync.put_profile(session, user.id, body)


@router.put("/lists", response_model=ListsPutOut)
def put_lists(
    body: ListsPut,
    user: User = Depends(get_current_user),
    session: Session = Depends(get_session),
) -> ListsPutOut:
    """
    Replace all synced lists.

    Parameters:
        body (ListsPut): The write.
        user (User): The signed-in account.
        session (Session): Database session.

    Return:
        ListsPutOut: Stored lists, revision and dropped restaurant ids.
    """
    with _sync_errors():
        return account_sync.put_lists(session, user.id, body)
