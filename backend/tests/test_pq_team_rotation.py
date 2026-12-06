"""OMTK2 Team rotation wrappers: shape, cut-over guard and claim clearing every sealed copy."""

from datetime import datetime, timezone

import pytest

# routes.teams imports team_key_rotation at its end; import it first so the
# rotation module is not loaded half-initialized (circular import).
import backend.core.api.app.routes.teams  # noqa: F401  (import order, see above)
from backend.core.api.app.routes.team_key_rotation import TeamKeyWrapperUpload
from backend.core.api.app.services import pq_envelope_service as pq
from backend.core.api.app.services.directus.team_key_rotation_methods import (
    PqEnvelopeRequiredError, TeamKeyRotationError,
)
from backend.core.api.app.services.directus.team_methods import hash_id
from backend.tests.test_team_key_rotation import (  # the fixture: Team removal needs the internal token
    _rotation_internal_token,  # noqa: F401  (autouse fixture, used by pytest by name)
    _team_with,
    _upload,
)

V2 = "OMTK2." + "A" * 40


def _enroll(directus, *users):
    for user in users:
        directus.rows["account_chat_keys"].append({"id": f"k-{user}", "hashed_user_id": hash_id(user),
                                                   "pq_key_id": "f" * 64})


# contract-test: supporting surface=rest_api assertions=teams.direct-chat.post-quantum-envelopes
def test_wrapper_model_shape():
    assert TeamKeyWrapperUpload(hashed_user_id="u", encrypted_team_key_v2=V2).encrypted_team_key is None
    with pytest.raises(ValueError):
        TeamKeyWrapperUpload(hashed_user_id="u", encrypted_team_key_v2="OMTK1." + "A" * 40)
    with pytest.raises(ValueError):
        TeamKeyWrapperUpload(hashed_user_id="u", encrypted_team_key_v2="OMTK2." + "A" * 5000)


# contract-test: supporting surface=rest_api assertions=teams.direct-chat.post-quantum-envelopes
@pytest.mark.asyncio
async def test_omtk2_accepted_and_claim_clears_every_sealed_copy():
    directus, methods, rotation = await _team_with("bob", "carol")
    _enroll(directus, "alice", "carol")
    await methods.remove_member("team-1", "alice", "bob", removed_at=200)
    upload = _upload("alice", "carol")
    for item in upload["wrappers"]:
        item["encrypted_team_key_v2"] = V2
    assert await rotation.apply("team-1", "alice", upload) == 2
    row = next(r for r in directus.rows["team_key_wrappers"] if r["hashed_user_id"] == hash_id("alice"))
    assert row["encrypted_team_key"] == "OMTK1.alice" and row["encrypted_team_key_v2"] == V2
    await rotation.claim("team-1", "alice", 2, "master-wrapped")
    row = next(r for r in directus.rows["team_key_wrappers"] if r["hashed_user_id"] == hash_id("alice"))
    assert row["encrypted_team_key"] == "master-wrapped" and row["encrypted_team_key_v2"] is None
    with pytest.raises(TeamKeyRotationError):
        await rotation.claim("team-1", "alice", 2, "OMTK2." + "B" * 40)


# contract-test: supporting surface=rest_api assertions=teams.direct-chat.post-quantum-envelopes
@pytest.mark.asyncio
async def test_v2_for_member_without_pq_key_and_malformed_v2_are_refused():
    directus, methods, rotation = await _team_with("bob")
    await methods.remove_member("team-1", "alice", "bob", removed_at=200)
    upload = _upload("alice")
    upload["wrappers"][0]["encrypted_team_key_v2"] = V2
    with pytest.raises(TeamKeyRotationError, match="post-quantum"):
        await rotation.apply("team-1", "alice", upload)
    upload["wrappers"][0]["encrypted_team_key_v2"] = "OMTK1.not-v2-prefix-xxxxxxxx"
    with pytest.raises(TeamKeyRotationError):
        await rotation.apply("team-1", "alice", upload)


# contract-test: supporting surface=rest_api assertions=teams.direct-chat.post-quantum-envelopes
@pytest.mark.asyncio
async def test_cutover_refuses_omtk1_only_for_pq_members_and_allows_v1_omitted(monkeypatch):
    directus, methods, rotation = await _team_with("bob")
    _enroll(directus, "alice")
    await methods.remove_member("team-1", "alice", "bob", removed_at=200)
    monkeypatch.setattr(pq, "now", lambda: datetime(2027, 4, 1, tzinfo=timezone.utc))
    with pytest.raises(PqEnvelopeRequiredError) as err:
        await rotation.apply("team-1", "alice", _upload("alice"))
    assert str(err.value) == "PQ_ENVELOPE_REQUIRED"
    upload = _upload("alice")
    upload["wrappers"] = [{"hashed_user_id": hash_id("alice"), "encrypted_team_key": None,
                           "encrypted_team_key_v2": V2}]
    assert await rotation.apply("team-1", "alice", upload) == 2
    row = directus.rows["team_key_wrappers"][0]
    assert row["encrypted_team_key"] is None and row["encrypted_team_key_v2"] == V2
