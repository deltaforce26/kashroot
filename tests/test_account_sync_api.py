"""API tests for sync consent, profile and lists."""

from __future__ import annotations

import uuid

from account_support import HEADERS, AccountTestCase, place
from sqlalchemy import func, select

from app.models import SavedList, UserProfile


class SyncTests(AccountTestCase):
    """Consent, revisions and round trips."""

    def _put_profile(self, base: int, certifier_id: str, client=None, **extra):
        """
        Write a profile.

        Parameters:
            base (int): Base revision.
            certifier_id (str): Whitelisted certifier.
            client (TestClient | None): Browser to use.
            extra (object): Profile field overrides.

        Return:
            Response: The response.
        """
        profile = {
            "preset_id": "custom",
            "whitelist": [{"certifier_id": certifier_id, "min_level": "mehadrin"}],
            "required_attributes": ["glatt", "chalav_yisrael"],
        }
        profile.update(extra)

        return (client or self.client).put(
            "/v1/me/profile", json={"base_revision": base, "profile": profile}, headers=HEADERS
        )

    def _put_lists(self, base: int, lists: list, client=None):
        """
        Write lists.

        Parameters:
            base (int): Base revision.
            lists (list): Lists payload.
            client (TestClient | None): Browser to use.

        Return:
            Response: The response.
        """

        return (client or self.client).put(
            "/v1/me/lists", json={"base_revision": base, "lists": lists}, headers=HEADERS
        )

    def _data(self, client=None) -> dict:
        """
        Read synced data.

        Parameters:
            client (TestClient | None): Browser to use.

        Return:
            dict: Response body.
        """

        return (client or self.client).get("/v1/me/data").json()

    def test_consent_gate(self) -> None:
        """
        Nothing is read or stored before consent.

        Parameters:
            None

        Return:
            None
        """
        self.sign_in()
        for response in (
            self.client.get("/v1/me/data"),
            self._put_profile(0, self.add_certifier()),
            self._put_lists(0, []),
        ):
            self.assertEqual(
                (response.status_code, response.json()["detail"]), (403, "sync_disabled")
            )
        self.assertEqual(self.session.scalar(select(func.count(UserProfile.id))), 0)
        self.assertEqual(self.session.scalar(select(func.count(SavedList.id))), 0)

    def test_signed_out_is_401(self) -> None:
        """
        All data routes need a session.

        Parameters:
            None

        Return:
            None
        """
        self.assertEqual(self.client.get("/v1/me/data").status_code, 401)
        self.assertEqual(self._put_lists(0, []).status_code, 401)

    def test_profile_round_trip_conflict_and_unknown_certifier(self) -> None:
        """
        Revisions advance, stale bases 409 and unknown certifiers 422.

        Parameters:
            None

        Return:
            None
        """
        self.sign_in()
        self.enable_sync()
        self.assertEqual(
            self._data(),
            {
                "sync_epoch": 1,
                "profile_revision": 0,
                "profile": None,
                "lists_revision": 0,
                "lists": [],
            },
        )
        certifier = self.add_certifier()
        stored = self._put_profile(0, certifier).json()
        self.assertEqual(stored["revision"], 1)
        self.assertEqual(self._data()["profile"], stored["profile"])
        self.assertEqual(stored["profile"]["whitelist"][0]["min_level"], "mehadrin")
        conflict = self._put_profile(0, certifier)
        self.assertEqual(
            (conflict.status_code, conflict.json()["detail"]), (409, "revision_conflict")
        )
        self.assertEqual(self._put_profile(1, str(uuid.uuid4())).status_code, 422)
        self.assertEqual(self._put_profile(1, certifier, preset_id=None).json()["revision"], 2)

    def test_lists_order_snapshot_and_dropped(self) -> None:
        """
        Order and snapshots round-trip; unknown restaurants are reported.

        Parameters:
            None

        Return:
            None
        """
        self.sign_in()
        self.enable_sync()
        first, second = self.add_restaurant("א"), self.add_restaurant("ב")
        missing = str(uuid.uuid4())
        lists = [
            {
                "client_id": "z",
                "name": "Z",
                "places": [
                    place(second, verdict_at_save="unknown", certifier_label=None),
                    place(missing),
                    place(first, name_he="forged"),
                    place(second),
                ],
            },
            {"client_id": "a", "name": "A", "places": []},
        ]
        body = self._put_lists(0, lists).json()
        self.assertEqual(body["revision"], 1)
        self.assertEqual(body["dropped_restaurant_ids"], [missing])
        stored = self._data()["lists"]
        self.assertEqual(stored, body["lists"])
        self.assertEqual([item["client_id"] for item in stored], ["z", "a"])
        places = stored[0]["places"]
        self.assertEqual([item["restaurant_id"] for item in places], [second, first])
        self.assertEqual(places[0]["verdict_at_save"], "unknown")
        self.assertIsNone(places[0]["certifier_label"])
        self.assertEqual(places[0]["saved_at"], "2026-01-02T03:04:05Z")
        self.assertEqual(places[1]["name_he"], "א")
        self.assertEqual(self._put_lists(0, lists).status_code, 409)
        again = self._put_lists(1, list(reversed(lists))).json()
        self.assertEqual([item["client_id"] for item in again["lists"]], ["a", "z"])

    def test_validation(self) -> None:
        """
        Duplicate client ids and oversized input are 422.

        Parameters:
            None

        Return:
            None
        """
        self.sign_in()
        self.enable_sync()
        one = {"client_id": "a", "name": "A", "places": []}
        self.assertEqual(self._put_lists(0, [one, one]).status_code, 422)
        self.assertEqual(self._put_lists(0, [{**one, "name": "x" * 201}]).status_code, 422)
        many = [{**one, "client_id": str(index)} for index in range(101)]
        self.assertEqual(self._put_lists(0, many).status_code, 422)

    def test_withdrawal_deletes_data_and_bumps_revisions(self) -> None:
        """
        Revisions never reset.

        Parameters:
            None

        Return:
            None
        """
        self.sign_in()
        self.enable_sync()
        certifier = self.add_certifier()
        self._put_profile(0, certifier)
        self._put_lists(0, [{"client_id": "a", "name": "A", "places": []}])
        self.assertFalse(self.enable_sync(enabled=False).json()["sync_enabled"])
        self.assertEqual(self.session.scalar(select(func.count(UserProfile.id))), 0)
        self.assertEqual(self.session.scalar(select(func.count(SavedList.id))), 0)
        self.enable_sync()
        data = self._data()
        self.assertEqual((data["profile_revision"], data["lists_revision"]), (2, 2))
        self.assertEqual((data["profile"], data["lists"]), (None, []))
        self.assertEqual(self._put_profile(1, certifier).status_code, 409)

    def test_sync_epoch(self) -> None:
        """
        Only a disabled-to-enabled transition starts a new epoch; it never resets.

        Parameters:
            None

        Return:
            None
        """
        self.assertEqual(self.sign_in().json()["sync_epoch"], 0)
        self.assertEqual(self.enable_sync(enabled=False).json()["sync_epoch"], 0)
        self.assertEqual(self.enable_sync().json()["sync_epoch"], 1)
        self.assertEqual(self.enable_sync().json()["sync_epoch"], 1)
        self.assertEqual(self._data()["sync_epoch"], 1)
        self.assertEqual(self.enable_sync(enabled=False).json()["sync_epoch"], 1)
        self.assertEqual(self.enable_sync().json()["sync_epoch"], 2)
        self.assertEqual(self.client.get("/v1/me").json()["sync_epoch"], 2)
        self.assertEqual(self.sign_in().json()["sync_epoch"], 2)
        self.assertEqual(self._data()["sync_epoch"], 2)

    def test_cross_user_isolation(self) -> None:
        """
        One account never sees or changes another's data, even with equal client ids.

        Parameters:
            None

        Return:
            None
        """
        other = self.new_client()
        self.sign_in()
        self.sign_in(other, sub="sub-2", email="b@example.com")
        self.enable_sync()
        self.enable_sync(other)
        self._put_profile(0, self.add_certifier())
        self._put_lists(0, [{"client_id": "a", "name": "Mine", "places": []}])
        self.assertEqual(self._data(other)["lists"], [])
        self.assertIsNone(self._data(other)["profile"])
        self._put_lists(0, [{"client_id": "a", "name": "Theirs", "places": []}], client=other)
        self.enable_sync(other, enabled=False)
        self.assertEqual(self._data()["lists"][0]["name"], "Mine")
        self.assertIsNotNone(self._data()["profile"])
