"""Schemas for ``/v1/auth`` and ``/v1/me``."""

from __future__ import annotations

import datetime as dt
import uuid
from typing import Literal

from pydantic import BaseModel, Field, field_validator

from app.api.schemas_public import WhitelistEntryRequest
from app.models.enums import CertificateAttribute, DietType
from app.services import account_consts as consts

PresetId = Literal["any", "mehadrin", "badatz", "custom"]
VerdictAtSave = Literal["match", "no_match", "unknown"]


def _as_utc(value: dt.datetime) -> dt.datetime:
    """
    Normalise a timestamp to UTC, reading a naive one as UTC.

    Parameters:
        value (dt.datetime): The timestamp.

    Return:
        dt.datetime: The aware UTC timestamp.
    """
    if value.tzinfo is None:
        return value.replace(tzinfo=dt.UTC)

    return value.astimezone(dt.UTC)


class GoogleSignInRequest(BaseModel):
    """The ID token returned by the Google Identity Services button."""

    credential: str = Field(min_length=1, max_length=consts.MAX_CREDENTIAL_LENGTH)


class MeOut(BaseModel):
    """The signed-in account."""

    id: uuid.UUID
    email: str | None
    display_name: str | None
    picture_url: str | None
    sync_enabled: bool
    sync_epoch: int


class SyncRequest(BaseModel):
    """Grant or withdraw sync consent."""

    enabled: bool


class ProfilePayload(BaseModel):
    """A synced kashrut profile."""

    preset_id: PresetId | None = None
    whitelist: list[WhitelistEntryRequest] = Field(max_length=consts.MAX_WHITELIST_ENTRIES)
    required_attributes: list[CertificateAttribute] = Field(
        max_length=consts.MAX_REQUIRED_ATTRIBUTES
    )

    @field_validator("whitelist")
    @classmethod
    def _unique_certifiers(cls, value: list[WhitelistEntryRequest]) -> list[WhitelistEntryRequest]:
        """
        Reject a whitelist naming a certifier twice.

        Parameters:
            value (list[WhitelistEntryRequest]): The whitelist.

        Return:
            list[WhitelistEntryRequest]: The unchanged whitelist.
        """
        if len({entry.certifier_id for entry in value}) != len(value):
            raise ValueError(consts.ERROR_DUPLICATE_CERTIFIER)

        return value

    @field_validator("required_attributes")
    @classmethod
    def _unique_attributes(cls, value: list[CertificateAttribute]) -> list[CertificateAttribute]:
        """
        Drop repeated attributes, keeping order.

        Parameters:
            value (list[CertificateAttribute]): Required attributes.

        Return:
            list[CertificateAttribute]: The de-duplicated list.
        """

        return list(dict.fromkeys(value))


class PlaceIn(BaseModel):
    """A saved place as sent by the client; restaurant facts are never read from it."""

    restaurant_id: uuid.UUID
    verdict_at_save: VerdictAtSave
    certifier_label: str | None = Field(default=None, max_length=consts.MAX_CERTIFIER_LABEL_LENGTH)
    saved_at: dt.datetime

    @field_validator("saved_at")
    @classmethod
    def _saved_at_utc(cls, value: dt.datetime) -> dt.datetime:
        """
        Store every timestamp in UTC.

        Parameters:
            value (dt.datetime): Client timestamp.

        Return:
            dt.datetime: UTC timestamp.
        """

        return _as_utc(value)


class PlaceOut(PlaceIn):
    """A saved place plus current facts from the restaurant row."""

    name_he: str
    name_en: str | None
    city_he: str | None
    diet_type: DietType | None


class ListBase(BaseModel):
    """Identity of a saved list."""

    client_id: str = Field(min_length=1, max_length=consts.MAX_CLIENT_ID_LENGTH)
    name: str = Field(min_length=1, max_length=consts.MAX_LIST_NAME_LENGTH)


class ListIn(ListBase):
    """A saved list as sent by the client."""

    places: list[PlaceIn] = Field(max_length=consts.MAX_PLACES_PER_LIST)


class ListOut(ListBase):
    """A saved list as stored."""

    places: list[PlaceOut]


class DataOut(BaseModel):
    """Everything synced for the account."""

    sync_epoch: int
    profile_revision: int
    profile: ProfilePayload | None
    lists_revision: int
    lists: list[ListOut]


class ProfilePut(BaseModel):
    """Replace the synced profile."""

    base_revision: int = Field(ge=0)
    profile: ProfilePayload


class ProfilePutOut(BaseModel):
    """The stored profile and its new revision."""

    revision: int
    profile: ProfilePayload


class ListsPut(BaseModel):
    """Replace the whole set of synced lists."""

    base_revision: int = Field(ge=0)
    lists: list[ListIn] = Field(max_length=consts.MAX_LISTS)

    @field_validator("lists")
    @classmethod
    def _unique_client_ids(cls, value: list[ListIn]) -> list[ListIn]:
        """
        Reject two lists sharing a client id.

        Parameters:
            value (list[ListIn]): The lists.

        Return:
            list[ListIn]: The unchanged lists.
        """
        if len({item.client_id for item in value}) != len(value):
            raise ValueError(consts.ERROR_DUPLICATE_CLIENT_ID)

        return value


class ListsPutOut(BaseModel):
    """The stored lists, their new revision and any unknown restaurants left out."""

    revision: int
    lists: list[ListOut]
    dropped_restaurant_ids: list[uuid.UUID]
