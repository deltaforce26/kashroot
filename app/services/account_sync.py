"""Storage of the synced kashrut profile and saved lists.

``verdict_at_save`` is a historical snapshot; nothing here feeds the match engine.
"""

from __future__ import annotations

import uuid

from sqlalchemy import delete, select
from sqlalchemy.orm import Session, selectinload

from app.api.schemas_account import (
    DataOut,
    ListIn,
    ListOut,
    ListsPut,
    ListsPutOut,
    PlaceOut,
    ProfilePayload,
    ProfilePut,
    ProfilePutOut,
)
from app.api.schemas_public import WhitelistEntryRequest
from app.models import (
    Certifier,
    ProfileCertifierWhitelist,
    Restaurant,
    SavedList,
    SavedListItem,
    User,
    UserProfile,
)
from app.services import account_consts as consts
from app.services.accounts import lock_user


class SyncDisabledError(Exception):
    """The user has not consented to sync."""


class RevisionConflictError(Exception):
    """The write was based on a revision that is no longer current."""


class UnknownCertifierError(Exception):
    """The profile names a certifier that does not exist."""


def _require_consent(user: User) -> None:
    """
    Refuse access to synced data without consent.

    Parameters:
        user (User): The account.

    Return:
        None
    """
    if user.sync_consented_at is None:
        raise SyncDisabledError


def _read_profile(session: Session, user_id: uuid.UUID) -> ProfilePayload | None:
    """
    Load the stored default profile.

    Parameters:
        session (Session): Database session.
        user_id (uuid.UUID): The account.

    Return:
        ProfilePayload | None: The profile, if one was written.
    """
    profile = session.scalar(
        select(UserProfile)
        .where(UserProfile.user_id == user_id, UserProfile.is_default.is_(True))
        .options(selectinload(UserProfile.whitelist))
        .execution_options(populate_existing=True)
    )
    if profile is None:
        return None

    return ProfilePayload(
        preset_id=profile.preset_id,
        whitelist=[
            WhitelistEntryRequest(certifier_id=entry.certifier_id, min_level=entry.min_level)
            for entry in sorted(profile.whitelist, key=lambda entry: str(entry.certifier_id))
        ],
        required_attributes=profile.required_attributes,
    )


def _place_out(item: SavedListItem, restaurant: Restaurant) -> PlaceOut:
    """
    Combine a stored item with current restaurant facts.

    Parameters:
        item (SavedListItem): The saved item.
        restaurant (Restaurant): Its restaurant.

    Return:
        PlaceOut: The response place.
    """

    return PlaceOut(
        restaurant_id=item.restaurant_id,
        verdict_at_save=item.verdict_at_save or consts.DEFAULT_VERDICT_AT_SAVE,
        certifier_label=item.certifier_label,
        saved_at=item.saved_at or item.created_at,
        name_he=restaurant.name_he,
        name_en=restaurant.name_en,
        city_he=restaurant.city_he,
        diet_type=restaurant.diet_type,
    )


def _read_lists(session: Session, user_id: uuid.UUID) -> list[ListOut]:
    """
    Load the stored lists in client order.

    Parameters:
        session (Session): Database session.
        user_id (uuid.UUID): The account.

    Return:
        list[ListOut]: The lists.
    """
    rows = session.scalars(
        select(SavedList)
        .where(SavedList.user_id == user_id, SavedList.client_id.is_not(None))
        .order_by(SavedList.position)
        .options(selectinload(SavedList.items).selectinload(SavedListItem.restaurant))
        .execution_options(populate_existing=True)
    )

    return [
        ListOut(
            client_id=row.client_id,
            name=row.name,
            places=[_place_out(item, item.restaurant) for item in row.items],
        )
        for row in rows
    ]


def read_data(session: Session, user_id: uuid.UUID) -> DataOut:
    """
    Read everything synced for the account.

    The account row is locked so revisions and content belong to the same write.

    Parameters:
        session (Session): Database session.
        user_id (uuid.UUID): The account.

    Return:
        DataOut: Profile, lists and revisions.
    """
    user = lock_user(session, user_id)
    _require_consent(user)

    return DataOut(
        sync_epoch=user.sync_epoch,
        profile_revision=user.profile_revision,
        profile=_read_profile(session, user_id),
        lists_revision=user.lists_revision,
        lists=_read_lists(session, user_id),
    )


def put_profile(session: Session, user_id: uuid.UUID, body: ProfilePut) -> ProfilePutOut:
    """
    Replace the profile if ``base_revision`` is current, and commit.

    Parameters:
        session (Session): Database session.
        user_id (uuid.UUID): The account.
        body (ProfilePut): The write.

    Return:
        ProfilePutOut: The stored profile and new revision.
    """
    user = lock_user(session, user_id)
    _require_consent(user)
    if body.base_revision != user.profile_revision:
        raise RevisionConflictError

    wanted = {entry.certifier_id for entry in body.profile.whitelist}
    if wanted:
        found = set(session.scalars(select(Certifier.id).where(Certifier.id.in_(wanted))))
        if found != wanted:
            raise UnknownCertifierError

    session.execute(delete(UserProfile).where(UserProfile.user_id == user_id))
    session.add(
        UserProfile(
            user_id=user_id,
            is_default=True,
            preset_id=body.profile.preset_id,
            required_attributes=[item.value for item in body.profile.required_attributes],
            whitelist=[
                ProfileCertifierWhitelist(
                    certifier_id=entry.certifier_id, min_level=entry.min_level
                )
                for entry in body.profile.whitelist
            ],
        )
    )
    user.profile_revision += 1
    session.flush()
    stored = _read_profile(session, user_id)
    session.commit()

    return ProfilePutOut(revision=user.profile_revision, profile=stored)


def _new_list(
    user_id: uuid.UUID, position: int, payload: ListIn, known: set[uuid.UUID]
) -> SavedList:
    """
    Build one list row, keeping the first occurrence of each known restaurant.

    Parameters:
        user_id (uuid.UUID): The owner.
        position (int): Index of the list in the client's set.
        payload (ListIn): The client's list.
        known (set[uuid.UUID]): Restaurant ids that exist.

    Return:
        SavedList: The unsaved row with its items.
    """
    unique = {
        place.restaurant_id: place
        for place in reversed(payload.places)
        if place.restaurant_id in known
    }
    ordered = [
        unique.pop(place.restaurant_id) for place in payload.places if place.restaurant_id in unique
    ]

    return SavedList(
        user_id=user_id,
        client_id=payload.client_id,
        name=payload.name,
        position=position,
        items=[
            SavedListItem(
                restaurant_id=place.restaurant_id,
                position=index,
                verdict_at_save=place.verdict_at_save,
                certifier_label=place.certifier_label,
                saved_at=place.saved_at,
            )
            for index, place in enumerate(ordered)
        ],
    )


def put_lists(session: Session, user_id: uuid.UUID, body: ListsPut) -> ListsPutOut:
    """
    Replace all lists if ``base_revision`` is current, and commit.

    Restaurant ids missing from the database are left out and reported.

    Parameters:
        session (Session): Database session.
        user_id (uuid.UUID): The account.
        body (ListsPut): The write.

    Return:
        ListsPutOut: The stored lists, new revision and dropped ids.
    """
    user = lock_user(session, user_id)
    _require_consent(user)
    if body.base_revision != user.lists_revision:
        raise RevisionConflictError

    wanted = dict.fromkeys(place.restaurant_id for item in body.lists for place in item.places)
    known = (
        set(session.scalars(select(Restaurant.id).where(Restaurant.id.in_(wanted))))
        if wanted
        else set()
    )

    session.execute(delete(SavedList).where(SavedList.user_id == user_id))
    session.add_all(
        _new_list(user_id, position, payload, known) for position, payload in enumerate(body.lists)
    )
    user.lists_revision += 1
    session.flush()
    stored = _read_lists(session, user_id)
    session.commit()

    return ListsPutOut(
        revision=user.lists_revision,
        lists=stored,
        dropped_restaurant_ids=[item for item in wanted if item not in known],
    )
