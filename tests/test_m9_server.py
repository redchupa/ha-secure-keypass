"""M9 on the server: sharing keys, shared vaults, members and key rotation.

The server keeps public sharing keys and envelopes (vault keys sealed in the
owner's browser to each member) and cannot open them (I1). These tests use
random bytes where the browser would put real keys and ciphertext: the
server only checks shapes, ids and who may do what. The browser side
(``packages/core/test/sharing.test.ts``) seals and opens real envelopes.

Acceptance (PLAN.md M9): a member reads a shared vault with their own key,
and after removal the server refuses them.
"""

from __future__ import annotations

import base64
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
import hashlib
import json
import logging
import os
import secrets
from typing import Any
from urllib.parse import quote

from aiohttp.test_utils import TestClient
from homeassistant.auth.models import User
from homeassistant.core import HomeAssistant
import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry
from pytest_homeassistant_custom_component.typing import MockHAClientWebSocket

from custom_components.ha_secure_keypass.const import (
    API_BASE,
    DOMAIN,
    MAX_SHARE_MEMBERS,
)
from custom_components.ha_secure_keypass.envelopes import key_id_of
from custom_components.ha_secure_keypass.index_store import IdentityRecord

from .conftest import fixture_bytes, sha256_hex

type WsFactory = Callable[..., Awaitable[MockHAClientWebSocket]]
type ClientFactory = Callable[..., Awaitable[TestClient]]

VAULT = fixture_bytes("kdbx4-chacha20-argon2id.kdbx")
CLIENT_ID = "https://example.com/haskp-tests"
WS_TRANSCRIPT_LOGGER = "homeassistant.components.websocket_api.http.connection"


def b64url(raw: bytes) -> str:
    """Unpadded base64url, as the browser encodes keys."""
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def new_public_key() -> str:
    """A 32-byte value in the shape of an X25519 public key."""
    return b64url(os.urandom(32))


class Ws:
    """Numbers messages and reads replies (events go to a separate socket)."""

    def __init__(self, socket: MockHAClientWebSocket) -> None:
        self.socket = socket
        self.next_id = 1

    async def call(self, command: str, **payload: Any) -> dict[str, Any]:
        msg_id = self.next_id
        self.next_id += 1
        await self.socket.send_json(
            {"id": msg_id, "type": f"{DOMAIN}/{command}", **payload}
        )
        response = await self.socket.receive_json()
        assert response["id"] == msg_id
        return response

    async def result(self, command: str, **payload: Any) -> Any:
        response = await self.call(command, **payload)
        assert response["success"], response
        return response["result"]

    async def error(self, command: str, **payload: Any) -> str:
        response = await self.call(command, **payload)
        assert not response["success"], response
        return response["error"]["code"]


@dataclass
class Person:
    """A Home Assistant user with an HTTP client, a WebSocket and a sharing key."""

    user_id: str
    http: TestClient
    ws: Ws
    events: Ws
    personal_vault: str = ""
    key_id: str = ""
    public_key: str = ""

    def envelope(self, to: Person, epoch: int, *, key_id: str | None = None) -> dict:
        """An envelope this person (the owner) seals to ``to``."""
        return {
            "key_id": key_id or to.key_id,
            "sender_key_id": self.key_id,
            "sender_public_key": self.public_key,
            "epoch": epoch,
            "enc": b64url(os.urandom(32)),
            "ct": b64url(os.urandom(48)),
        }

    async def subscribe(self) -> None:
        await self.events.socket.send_json({"id": 1, "type": f"{DOMAIN}/subscribe"})
        assert (await self.events.socket.receive_json())["success"]
        first = await self.events.socket.receive_json()
        assert first["event"]["event"] == "lock_state"

    async def next_event(self) -> dict[str, Any]:
        return (await self.events.socket.receive_json())["event"]

    async def vault(self, vault_id: str) -> dict[str, Any] | None:
        response = await self.http.get(f"{API_BASE}/vaults")
        vaults = (await response.json())["vaults"]
        return next((v for v in vaults if v["vault_id"] == vault_id), None)


def envelopes_header(envelopes: dict[str, dict]) -> str:
    return b64url(json.dumps(envelopes).encode())


async def create_vault(
    http: TestClient,
    label: str = "Personal",
    envelopes: dict | None = None,
    vault_id: str | None = None,
) -> Any:
    headers = {"X-HASKP-Label": quote(label), "X-HASKP-SHA256": sha256_hex(VAULT)}
    if envelopes is not None:
        headers["X-HASKP-Envelopes"] = envelopes_header(envelopes)
    if vault_id is not None:
        headers["X-HASKP-Vault-Id"] = vault_id
    return await http.post(f"{API_BASE}/vaults", data=VAULT, headers=headers)


async def put_blob(
    http: TestClient,
    vault_id: str,
    base: int,
    *,
    new_key: bool = False,
    envelopes: dict | None = None,
) -> Any:
    headers = {"If-Match": f'"{base}"'}
    if new_key:
        headers["X-HASKP-Credentials-Changed"] = "1"
    if envelopes is not None:
        headers["X-HASKP-Envelopes"] = envelopes_header(envelopes)
    return await http.put(
        f"{API_BASE}/vaults/{vault_id}/blob", data=VAULT, headers=headers
    )


async def make_person(
    hass: HomeAssistant,
    hass_client: ClientFactory,
    hass_ws_client: WsFactory,
    user: User,
    token: str | None = None,
    *,
    register: bool = True,
) -> Person:
    if token is None:
        refresh = await hass.auth.async_create_refresh_token(user, CLIENT_ID)
        token = hass.auth.async_create_access_token(refresh)
    person = Person(
        user_id=user.id,
        http=await hass_client(token),
        ws=Ws(await hass_ws_client(hass, token)),
        events=Ws(await hass_ws_client(hass, token)),
    )
    response = await create_vault(person.http, "Personal")
    assert response.status == 201
    person.personal_vault = (await response.json())["vault_id"]
    if register:
        person.public_key = new_public_key()
        person.key_id = key_id_of(person.public_key)
        await person.ws.result(
            "sharing/identity/set",
            key_id=person.key_id,
            public_key=person.public_key,
            vault_id=person.personal_vault,
        )
    return person


type PersonFactory = Callable[..., Awaitable[Person]]


@pytest.fixture
async def make(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    hass_client: ClientFactory,
    hass_ws_client: WsFactory,
) -> PersonFactory:
    """Factory: a signed-in person with a personal vault (and a sharing key)."""

    async def factory(
        user: User, token: str | None = None, *, register: bool = True
    ) -> Person:
        return await make_person(
            hass, hass_client, hass_ws_client, user, token, register=register
        )

    return factory


@pytest.fixture
async def alice(
    make: PersonFactory, hass_admin_user: User, hass_access_token: str
) -> Person:
    """The owner (an administrator, which changes nothing here)."""
    return await make(hass_admin_user, hass_access_token)


@pytest.fixture
async def bob(
    make: PersonFactory, hass_read_only_user: User, hass_read_only_access_token: str
) -> Person:
    """A second, non-admin user."""
    return await make(hass_read_only_user, hass_read_only_access_token)


@pytest.fixture
async def carol(hass: HomeAssistant, make: PersonFactory) -> Person:
    """A third user."""
    return await make(await hass.auth.async_create_user("Carol"))


async def create_shared(owner: Person, label: str = "Family") -> str:
    # Like the browser: the id is chosen first, so the envelope can name it.
    vault_id = secrets.token_hex(16)
    response = await create_vault(
        owner.http, label, {owner.user_id: owner.envelope(owner, 0)}, vault_id
    )
    assert response.status == 201, await response.text()
    assert (await response.json())["vault_id"] == vault_id
    return vault_id


async def add(owner: Person, vault_id: str, member: Person, epoch: int = 0) -> Any:
    return await owner.ws.result(
        "vaults/members/add",
        vault_id=vault_id,
        user_id=member.user_id,
        envelope=owner.envelope(member, epoch),
    )


# ----------------------------------------------------------------- sharing keys


def test_key_id_matches_the_browser() -> None:
    """The server derives key ids like ``keyIdOf`` in packages/core (same vector)."""
    key = b64url(bytes(range(32)))
    expected = hashlib.sha256(b"haskp-key-id-v1" + bytes(range(32))).digest()[:8]
    assert key_id_of(key) == expected.hex() == "341535de489e909e"


async def test_info_announces_sharing(alice: Person) -> None:
    info = await (await alice.http.get(f"{API_BASE}/info")).json()
    assert info["features"]["sharing"] is True


async def test_identity_round_trip(alice: Person) -> None:
    identity = (await alice.ws.result("sharing/identity/get"))["identity"]
    assert identity == {
        "key_id": alice.key_id,
        "public_key": alice.public_key,
        "vault_id": alice.personal_vault,
        "created_at": identity["created_at"],
    }
    # The same key again (moved to another vault of the user) needs no replace.
    response = await create_vault(alice.http, "Other")
    other = (await response.json())["vault_id"]
    moved = await alice.ws.result(
        "sharing/identity/set",
        key_id=alice.key_id,
        public_key=alice.public_key,
        vault_id=other,
    )
    assert moved["identity"]["vault_id"] == other


async def test_the_vault_list_tells_the_extension_how_to_open_shared_vaults(
    alice: Person, carol: Person, make: PersonFactory, hass: HomeAssistant
) -> None:
    """The extension reads the vault list over HTTP only: it carries the
    user's own id (envelopes are bound to it) and the public half of their
    sharing key with the vault that keeps it, never anyone else's."""
    listing = await (await alice.http.get(f"{API_BASE}/vaults")).json()
    assert listing["user_id"] == alice.user_id
    assert listing["identity"] == {
        "key_id": alice.key_id,
        "public_key": alice.public_key,
        "vault_id": alice.personal_vault,
        "created_at": listing["identity"]["created_at"],
    }
    other = await (await carol.http.get(f"{API_BASE}/vaults")).json()
    assert other["user_id"] == carol.user_id
    assert other["identity"]["key_id"] == carol.key_id
    dave = await make(await hass.auth.async_create_user("Dave"), register=False)
    plain = await (await dave.http.get(f"{API_BASE}/vaults")).json()
    assert plain["user_id"] == dave.user_id
    assert plain["identity"] is None


async def test_identity_needs_its_key_id_and_an_own_vault(
    alice: Person, bob: Person
) -> None:
    key = new_public_key()
    assert (
        await alice.ws.error(
            "sharing/identity/set",
            key_id="0" * 16,
            public_key=key,
            vault_id=alice.personal_vault,
            replace=True,
        )
        == "invalid_request"
    )
    # Someone else's vault cannot hold my key.
    assert (
        await alice.ws.error(
            "sharing/identity/set",
            key_id=key_id_of(key),
            public_key=key,
            vault_id=bob.personal_vault,
            replace=True,
        )
        == "forbidden"
    )
    # A non-canonical encoding of a key is refused (the last character has
    # spare bits).
    odd = new_public_key()[:42] + "B"
    if b64url(base64.urlsafe_b64decode(odd + "=")) != odd:
        assert (
            await alice.ws.error(
                "sharing/identity/set",
                key_id="0" * 16,
                public_key=odd,
                vault_id=alice.personal_vault,
            )
            == "invalid_request"
        )


async def test_a_new_key_needs_replace(alice: Person) -> None:
    key = new_public_key()
    payload = {"key_id": key_id_of(key), "public_key": key}
    assert (
        await alice.ws.error(
            "sharing/identity/set", vault_id=alice.personal_vault, **payload
        )
        == "identity_exists"
    )
    replaced = await alice.ws.result(
        "sharing/identity/set", vault_id=alice.personal_vault, replace=True, **payload
    )
    assert replaced["identity"]["key_id"] == key_id_of(key)


async def test_a_shared_vault_cannot_hold_a_sharing_key(alice: Person) -> None:
    vault_id = await create_shared(alice)
    assert (
        await alice.ws.error(
            "sharing/identity/set",
            key_id=alice.key_id,
            public_key=alice.public_key,
            vault_id=vault_id,
        )
        == "identity_vault"
    )


async def test_the_vault_with_the_key_cannot_be_shared(alice: Person) -> None:
    response = await put_blob(
        alice.http,
        alice.personal_vault,
        1,
        new_key=True,
        envelopes={alice.user_id: alice.envelope(alice, 1)},
    )
    assert response.status == 409
    assert (await response.json())["code"] == "identity_vault"


async def test_deleting_the_vault_with_the_key_forgets_the_key(alice: Person) -> None:
    assert await alice.ws.result("vaults/delete", vault_id=alice.personal_vault)
    assert (await alice.ws.result("sharing/identity/get"))["identity"] is None


async def test_delete_identity_leaves_the_directory(alice: Person, bob: Person) -> None:
    assert [
        p["user_id"] for p in (await bob.ws.result("sharing/directory"))["users"]
    ] == [alice.user_id]
    await alice.ws.result("sharing/identity/delete")
    assert (await bob.ws.result("sharing/directory"))["users"] == []


async def test_directory_lists_other_people_with_keys(
    hass: HomeAssistant,
    alice: Person,
    bob: Person,
    carol: Person,
    setup_entry: MockConfigEntry,
) -> None:
    users = (await alice.ws.result("sharing/directory"))["users"]
    by_id = {person["user_id"]: person for person in users}
    assert set(by_id) == {bob.user_id, carol.user_id}
    assert by_id[carol.user_id] == {
        "user_id": carol.user_id,
        "name": "Carol",
        "key_id": carol.key_id,
        "public_key": carol.public_key,
    }
    assert users == sorted(
        users, key=lambda person: (person["name"].casefold(), person["user_id"])
    )
    # Inactive people and system users are not listed, keys or not.
    index = setup_entry.runtime_data.manager.index
    inactive = await hass.auth.async_create_user("Gone")
    system = await hass.auth.async_create_system_user("Robot")
    for user in (inactive, system):
        key = new_public_key()
        index.identities[user.id] = IdentityRecord(
            user_id=user.id,
            key_id=key_id_of(key),
            public_key=key,
            vault_id=os.urandom(16).hex(),
            created_at="2026-12-05T00:00:00+00:00",
        )
    await hass.auth.async_deactivate_user(inactive)
    users = (await alice.ws.result("sharing/directory"))["users"]
    assert {person["user_id"] for person in users} == {bob.user_id, carol.user_id}


# ---------------------------------------------------------------- shared vaults


async def test_create_a_shared_vault(alice: Person) -> None:
    vault_id = await create_shared(alice)
    listed = await alice.vault(vault_id)
    assert listed is not None
    assert listed["share"]["role"] == "owner"
    assert listed["share"]["envelope"]["key_id"] == alice.key_id
    assert "created_at" not in listed["share"]["envelope"]
    assert listed["share"]["rotation_needed"] is False
    assert "envelopes" not in listed
    # A personal vault has no sharing.
    assert (await alice.vault(alice.personal_vault))["share"] is None


@pytest.mark.parametrize(
    ("change", "code"),
    [
        ({"epoch": 1}, "stale_epoch"),
        ({"key_id": "0" * 16}, "identity_mismatch"),
        ({"sender_key_id": "0" * 16}, "identity_mismatch"),
        ({"sender_public_key": "A" * 43}, "identity_mismatch"),
    ],
)
async def test_create_refuses_wrong_envelopes(
    alice: Person, change: dict, code: str
) -> None:
    response = await create_vault(
        alice.http, "Family", {alice.user_id: {**alice.envelope(alice, 0), **change}}
    )
    assert response.status == 409
    assert (await response.json())["code"] == code


async def test_create_needs_exactly_the_owner_and_a_key(
    hass: HomeAssistant, alice: Person, bob: Person, make: PersonFactory
) -> None:
    both = {
        alice.user_id: alice.envelope(alice, 0),
        bob.user_id: alice.envelope(bob, 0),
    }
    response = await create_vault(alice.http, "Family", both)
    assert response.status == 409
    assert (await response.json())["code"] == "members_changed"
    keyless = await make(await hass.auth.async_create_user("Erin"), register=False)
    response = await create_vault(
        keyless.http, "Family", {keyless.user_id: alice.envelope(alice, 0)}
    )
    assert response.status == 409
    assert (await response.json())["code"] == "no_identity"


@pytest.mark.parametrize(
    "header",
    [
        "not base64!",
        b64url(b"not json"),
        b64url(b"[]"),
        b64url(b"{}"),
        b64url(json.dumps({"x" * 32: {}}).encode()),
        "A" * 9000,
    ],
)
async def test_malformed_envelopes_header(alice: Person, header: str) -> None:
    response = await alice.http.post(
        f"{API_BASE}/vaults",
        data=VAULT,
        headers={"X-HASKP-Label": "Family", "X-HASKP-Envelopes": header},
    )
    assert response.status in (400, 431)
    if response.status == 400:
        assert (await response.json()) == {
            "code": "invalid_request",
            "field": "envelopes",
        }


async def test_a_shared_vault_takes_the_id_its_envelopes_name(alice: Person) -> None:
    """The browser seals the key for a vault id it chose; the server keeps that id."""
    chosen = secrets.token_hex(16)
    envelopes = {alice.user_id: alice.envelope(alice, 0)}
    response = await create_vault(alice.http, "Family", envelopes, chosen)
    assert response.status == 201
    assert (await response.json())["vault_id"] == chosen
    # The id is taken now (also by another person's request).
    again = await create_vault(alice.http, "Again", envelopes, chosen)
    assert again.status == 409
    assert (await again.json())["code"] == "vault_exists"
    assert (await alice.vault(chosen))["label"] == "Family"


@pytest.mark.parametrize("vault_id", ["A" * 32, "0" * 31, "g" * 32, "0" * 33])
async def test_a_chosen_id_must_be_well_formed(alice: Person, vault_id: str) -> None:
    response = await create_vault(
        alice.http, "Family", {alice.user_id: alice.envelope(alice, 0)}, vault_id
    )
    assert response.status == 400
    assert (await response.json()) == {"code": "invalid_request", "field": "vault_id"}


async def test_only_a_shared_vault_chooses_its_id(alice: Person) -> None:
    response = await create_vault(alice.http, "Personal", None, secrets.token_hex(16))
    assert response.status == 400
    assert (await response.json()) == {"code": "invalid_request", "field": "vault_id"}


async def test_too_many_envelopes(alice: Person) -> None:
    many = {
        os.urandom(16).hex(): alice.envelope(alice, 0)
        for _ in range(MAX_SHARE_MEMBERS + 2)
    }
    response = await create_vault(alice.http, "Family", many)
    assert response.status == 400


# --------------------------------------------------------------------- members


async def test_acceptance_member_reads_then_loses_access(
    alice: Person, bob: Person
) -> None:
    """A shares a vault with B; B reads it with B's own envelope; after B is
    removed the server refuses B and B's clients hear the vault is gone."""
    vault_id = await create_shared(alice)
    await bob.subscribe()
    members = await add(alice, vault_id, bob)
    assert [m["user_id"] for m in members["members"]] == [bob.user_id]
    assert await bob.next_event() == {"event": "vault_added", "vault_id": vault_id}

    listed = await bob.vault(vault_id)
    assert listed is not None
    assert listed["share"]["role"] == "member"
    # B sees B's own envelope only, never the owner's.
    assert listed["share"]["envelope"]["key_id"] == bob.key_id
    assert listed["share"]["envelope"]["sender_key_id"] == alice.key_id
    response = await bob.http.get(f"{API_BASE}/vaults/{vault_id}/blob")
    assert response.status == 200
    assert await response.read() == VAULT
    # Members write like the owner.
    assert (await put_blob(bob.http, vault_id, 1)).status == 200
    assert (await bob.next_event())["event"] == "vault_updated"

    result = await alice.ws.result(
        "vaults/members/remove", vault_id=vault_id, user_id=bob.user_id
    )
    assert result == {"vault_id": vault_id, "rotation_needed": True}
    assert await bob.next_event() == {"event": "vault_deleted", "vault_id": vault_id}
    assert (await bob.http.get(f"{API_BASE}/vaults/{vault_id}/blob")).status == 403
    assert (await put_blob(bob.http, vault_id, 2)).status == 403
    assert await bob.vault(vault_id) is None
    assert await bob.ws.error("vaults/members/list", vault_id=vault_id) == "forbidden"
    owner_view = await alice.vault(vault_id)
    assert owner_view["share"]["rotation_needed"] is True
    assert owner_view["members"] == []

    # The owner's client rotates the key for the people still in the vault.
    response = await put_blob(
        alice.http,
        vault_id,
        2,
        new_key=True,
        envelopes={alice.user_id: alice.envelope(alice, 1)},
    )
    assert response.status == 200, await response.text()
    record = await response.json()
    assert record["credentials_epoch"] == 1
    assert record["share"]["rotation_needed"] is False
    assert record["share"]["envelope"]["epoch"] == 1


async def test_members_list(alice: Person, bob: Person, carol: Person) -> None:
    vault_id = await create_shared(alice)
    await add(alice, vault_id, bob)
    listing = await carol.ws.error("vaults/members/list", vault_id=vault_id)
    assert listing == "forbidden"
    result = await bob.ws.result("vaults/members/list", vault_id=vault_id)
    assert result["owner"]["user_id"] == alice.user_id
    assert result["owner"]["key_id"] == alice.key_id
    assert result["owner"]["identity"] == {
        "key_id": alice.key_id,
        "public_key": alice.public_key,
    }
    assert result["members"][0]["user_id"] == bob.user_id
    assert result["members"][0]["key_id"] == bob.key_id
    assert result["credentials_epoch"] == 0
    assert result["max_members"] == MAX_SHARE_MEMBERS
    # The owner's other vaults stay private, even their ids.
    assert alice.personal_vault not in json.dumps(result)
    assert (
        await alice.ws.error("vaults/members/list", vault_id=alice.personal_vault)
        == "not_shared"
    )


async def test_only_the_owner_adds(alice: Person, bob: Person, carol: Person) -> None:
    vault_id = await create_shared(alice)
    await add(alice, vault_id, bob)
    code = await bob.ws.error(
        "vaults/members/add",
        vault_id=vault_id,
        user_id=carol.user_id,
        envelope=bob.envelope(carol, 0),
    )
    assert code == "forbidden"


async def test_add_checks_keys_epoch_and_people(
    hass: HomeAssistant, alice: Person, bob: Person, make: PersonFactory
) -> None:
    vault_id = await create_shared(alice)

    async def add_error(member_id: str, envelope: dict) -> str:
        return await alice.ws.error(
            "vaults/members/add",
            vault_id=vault_id,
            user_id=member_id,
            envelope=envelope,
        )

    assert await add_error(bob.user_id, alice.envelope(bob, 1)) == "stale_epoch"
    assert (
        await add_error(bob.user_id, alice.envelope(bob, 0, key_id="1" * 16))
        == "identity_mismatch"
    )
    assert await add_error(alice.user_id, alice.envelope(alice, 0)) == "invalid_request"
    assert await add_error("f" * 32, alice.envelope(bob, 0)) == "not_found"
    keyless = await make(await hass.auth.async_create_user("Frank"), register=False)
    assert await add_error(keyless.user_id, alice.envelope(bob, 0)) == "no_identity"
    assert (
        await alice.ws.error(
            "vaults/members/add",
            vault_id=alice.personal_vault,
            user_id=bob.user_id,
            envelope=alice.envelope(bob, 0),
        )
        == "not_shared"
    )
    # A schema refuses anything that is not an envelope.
    response = await alice.ws.call(
        "vaults/members/add",
        vault_id=vault_id,
        user_id=bob.user_id,
        envelope={**alice.envelope(bob, 0), "password": "hunter2"},
    )
    assert response["error"]["code"] == "invalid_format"


async def test_member_limit(
    hass: HomeAssistant, alice: Person, setup_entry: MockConfigEntry
) -> None:
    vault_id = await create_shared(alice)
    index = setup_entry.runtime_data.manager.index
    for number in range(MAX_SHARE_MEMBERS + 1):
        user = await hass.auth.async_create_user(f"Member {number}")
        key = new_public_key()
        index.identities[user.id] = IdentityRecord(
            user_id=user.id,
            key_id=key_id_of(key),
            public_key=key,
            vault_id=os.urandom(16).hex(),
            created_at="2026-12-05T00:00:00+00:00",
        )
        envelope = {
            **alice.envelope(alice, 0),
            "key_id": key_id_of(key),
        }
        response = await alice.ws.call(
            "vaults/members/add", vault_id=vault_id, user_id=user.id, envelope=envelope
        )
        if number < MAX_SHARE_MEMBERS:
            assert response["success"], response
        else:
            assert response["error"]["code"] == "quota_exceeded"


async def test_re_adding_after_a_key_change(alice: Person, bob: Person) -> None:
    """A member who made a new sharing key is sealed to it again by the owner."""
    vault_id = await create_shared(alice)
    await add(alice, vault_id, bob)
    bob.public_key = new_public_key()
    bob.key_id = key_id_of(bob.public_key)
    await bob.ws.result(
        "sharing/identity/set",
        key_id=bob.key_id,
        public_key=bob.public_key,
        vault_id=bob.personal_vault,
        replace=True,
    )
    listing = await alice.ws.result("vaults/members/list", vault_id=vault_id)
    member = listing["members"][0]
    assert member["key_id"] != member["identity"]["key_id"]  # "add again"
    await add(alice, vault_id, bob)
    listing = await alice.ws.result("vaults/members/list", vault_id=vault_id)
    assert listing["members"][0]["key_id"] == bob.key_id


async def test_leave_and_who_may_remove(
    alice: Person, bob: Person, carol: Person
) -> None:
    vault_id = await create_shared(alice)
    await add(alice, vault_id, bob)
    await add(alice, vault_id, carol)
    assert (
        await bob.ws.error(
            "vaults/members/remove", vault_id=vault_id, user_id=carol.user_id
        )
        == "forbidden"
    )
    assert (
        await alice.ws.error(
            "vaults/members/remove", vault_id=vault_id, user_id=alice.user_id
        )
        == "invalid_request"
    )
    left = await bob.ws.result(
        "vaults/members/remove", vault_id=vault_id, user_id=bob.user_id
    )
    assert left["rotation_needed"] is True
    assert await bob.vault(vault_id) is None
    assert (
        await alice.ws.error(
            "vaults/members/remove", vault_id=vault_id, user_id=bob.user_id
        )
        == "not_found"
    )


# -------------------------------------------------------------------- rotation


async def test_rotation_reaches_exactly_the_members(
    alice: Person, bob: Person, carol: Person
) -> None:
    vault_id = await create_shared(alice)
    await add(alice, vault_id, bob)
    await add(alice, vault_id, carol)

    async def rotate(envelopes: dict, *, new_key: bool = True) -> Any:
        return await put_blob(
            alice.http, vault_id, 1, new_key=new_key, envelopes=envelopes
        )

    owner_only = {alice.user_id: alice.envelope(alice, 1)}
    response = await rotate(owner_only)
    assert response.status == 409
    body = await response.json()
    assert body["code"] == "members_changed"
    assert sorted(body["members"]) == sorted([bob.user_id, carol.user_id])

    everyone = {
        alice.user_id: alice.envelope(alice, 1),
        bob.user_id: alice.envelope(bob, 1),
        carol.user_id: alice.envelope(carol, 1),
    }
    stale = {**everyone, bob.user_id: alice.envelope(bob, 0)}
    assert (await (await rotate(stale)).json())["code"] == "stale_epoch"
    # A member's envelope must use the key the owner sealed to before (the
    # vault's pin), not one the server could have swapped in.
    swapped = {**everyone, bob.user_id: alice.envelope(bob, 1, key_id="2" * 16)}
    assert (await (await rotate(swapped)).json())["code"] == "identity_mismatch"
    # Envelopes only come with a new key.
    assert (await rotate(everyone, new_key=False)).status == 400
    # Members cannot rotate.
    response = await put_blob(bob.http, vault_id, 1, new_key=True, envelopes=everyone)
    assert response.status == 403
    response = await put_blob(bob.http, vault_id, 1, new_key=True)
    assert response.status == 403
    # The owner cannot drop the envelopes while members remain.
    response = await put_blob(alice.http, vault_id, 1, new_key=True)
    assert (await response.json())["code"] == "envelopes_required"

    response = await rotate(everyone)
    assert response.status == 200
    assert (await bob.vault(vault_id))["share"]["envelope"]["epoch"] == 1


async def test_share_and_unshare_an_existing_vault(alice: Person) -> None:
    response = await create_vault(alice.http, "Later shared")
    vault_id = (await response.json())["vault_id"]
    response = await put_blob(
        alice.http,
        vault_id,
        1,
        new_key=True,
        envelopes={alice.user_id: alice.envelope(alice, 1)},
    )
    assert response.status == 200
    assert (await response.json())["share"]["role"] == "owner"
    # Without members the owner may make it a password vault again.
    response = await put_blob(alice.http, vault_id, 2, new_key=True)
    assert response.status == 200
    assert (await response.json())["share"] is None


async def test_backups_of_an_older_key_are_not_restored(alice: Person) -> None:
    vault_id = await create_shared(alice)
    assert (await put_blob(alice.http, vault_id, 1)).status == 200
    response = await put_blob(
        alice.http,
        vault_id,
        2,
        new_key=True,
        envelopes={alice.user_id: alice.envelope(alice, 1)},
    )
    assert response.status == 200
    # Revision 2 was written with the first vault key: no envelope opens it.
    assert (
        await alice.ws.error(
            "vaults/restore_backup", vault_id=vault_id, revision=2, base_revision=3
        )
        == "stale_epoch"
    )
    assert (await put_blob(alice.http, vault_id, 3)).status == 200
    # Revision 3 has the current key.
    restored = await alice.ws.result(
        "vaults/restore_backup", vault_id=vault_id, revision=3, base_revision=4
    )
    assert restored["revision"] == 5


async def test_quick_unlock_is_not_for_shared_vaults(alice: Person) -> None:
    vault_id = await create_shared(alice)
    code = await alice.ws.error(
        "quick_unlock/put",
        vault_id=vault_id,
        credential_id="Q" * 22,
        label="Phone",
        prf_salt="A" * 43 + "=",
        epoch=0,
        bundle="eyJ2IjoxfQ==",
    )
    assert code == "shared_vault"


async def test_deleting_a_shared_vault_tells_the_members(
    alice: Person, bob: Person
) -> None:
    vault_id = await create_shared(alice)
    await add(alice, vault_id, bob)
    await bob.subscribe()
    assert await bob.ws.error("vaults/delete", vault_id=vault_id) == "forbidden"
    await alice.ws.result("vaults/delete", vault_id=vault_id)
    assert await bob.next_event() == {"event": "vault_deleted", "vault_id": vault_id}


async def test_sharing_survives_a_restart(
    hass: HomeAssistant, alice: Person, bob: Person, setup_entry: MockConfigEntry
) -> None:
    vault_id = await create_shared(alice)
    await add(alice, vault_id, bob)
    assert await hass.config_entries.async_reload(setup_entry.entry_id)
    await hass.async_block_till_done()
    index = setup_entry.runtime_data.manager.index
    await index.async_load()
    record = index.vaults[vault_id]
    assert record.members == [bob.user_id]
    assert set(record.envelopes) == {alice.user_id, bob.user_id}
    assert index.identities[bob.user_id].key_id == bob.key_id


async def test_diagnostics_count_sharing(
    hass: HomeAssistant, alice: Person, bob: Person, setup_entry: MockConfigEntry
) -> None:
    from custom_components.ha_secure_keypass.diagnostics import (  # noqa: PLC0415
        async_get_config_entry_diagnostics,
    )

    vault_id = await create_shared(alice)
    await add(alice, vault_id, bob)
    counts = (await async_get_config_entry_diagnostics(hass, setup_entry))["counts"]
    assert counts["shared_vaults"] == 1
    assert counts["memberships"] == 1
    assert counts["sharing_keys"] == 2


async def test_envelopes_and_keys_are_not_logged(
    alice: Person, bob: Person, caplog: pytest.LogCaptureFixture
) -> None:
    """I6: envelopes and public keys stay out of the integration's log.

    Home Assistant's own WebSocket transcript echoes every message at debug
    level, whatever the integration (SECURITY.md, known limits).
    """
    caplog.set_level(logging.DEBUG)
    vault_id = await create_shared(alice)
    envelope = alice.envelope(bob, 0)
    await alice.ws.result(
        "vaults/members/add", vault_id=vault_id, user_id=bob.user_id, envelope=envelope
    )
    await alice.ws.result(
        "vaults/members/remove", vault_id=vault_id, user_id=bob.user_id
    )
    messages = [
        record.getMessage()
        for record in caplog.records
        if not record.name.startswith("pytest_homeassistant_custom_component")
        and record.name != WS_TRANSCRIPT_LOGGER
    ]
    assert messages, "expected some log output at debug level"
    for message in messages:
        for secret in (envelope["ct"], envelope["enc"], alice.public_key):
            assert secret not in message
