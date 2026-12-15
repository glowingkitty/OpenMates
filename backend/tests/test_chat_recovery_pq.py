"""Hybrid chat-recovery envelopes (backend/shared/python_utils/chat_recovery_pq.py).

Plan post-quantum-hybrid D6: the server seals v3 payloads and v4 outputs to a
client X-Wing key derived from the chat key. The shared fixture is the vector
the Rust core opens in `crypto::recovery_pq` tests, so both sides agree byte
for byte; identity binding is the unchanged v1/v2 AAD.
"""

import json
from pathlib import Path

import pytest
from cryptography.exceptions import InvalidTag

from backend.shared.python_utils import chat_recovery_pq as pq

FIXTURE = json.loads(
    (Path(__file__).resolve().parents[2] / "packages/openmates-rust/tests/crypto_fixtures/chat_recovery_pq.json").read_text()
)
OUTPUT_IDENTITY = dict(
    owner_id=FIXTURE["identity"]["owner_id"], root_chat_id=FIXTURE["chat_id"], target_chat_id=FIXTURE["chat_id"],
    turn_id=FIXTURE["identity"]["turn_id"], record_id=FIXTURE["identity"]["job_id"], subject_id="answer",
    output_kind="message", output_version=1, key_version=1,
)


def _seed():
    return pq.derive_recovery_pq_seed(FIXTURE["chat_key"], FIXTURE["chat_id"], 1)


# contract-test: direct surface=rest_api assertions=chats.completion.post-quantum-recovery
def test_the_shared_vector_opens_with_the_seed_derived_from_the_chat_key():
    assert pq.valid_recovery_pq_public_key(FIXTURE["recovery_pq_public_key"])
    plain = pq.open_recovery_payload_pq(FIXTURE["envelope"], seed=_seed(), **FIXTURE["identity"])
    assert plain.decode() == FIXTURE["plaintext"]


# contract-test: direct surface=rest_api assertions=chats.completion.post-quantum-recovery
def test_payload_and_output_round_trip_and_stay_bound_to_their_identity():
    key = FIXTURE["recovery_pq_public_key"]
    payload = pq.seal_recovery_payload_pq(b"answer", recovery_pq_public_key=key, **FIXTURE["identity"])
    assert set(payload) == pq.PQ_ENVELOPE_FIELDS and payload["v"] == 3
    assert pq.open_recovery_payload_pq(payload, seed=_seed(), **FIXTURE["identity"]) == b"answer"
    other = {**FIXTURE["identity"], "turn_id": "018f7777-7777-7777-8777-777777777777"}
    with pytest.raises(InvalidTag):
        pq.open_recovery_payload_pq(payload, seed=_seed(), **other)
    output = pq.seal_recovery_output_pq(b"embed", recovery_pq_public_key=key, **OUTPUT_IDENTITY)
    assert output["v"] == 4
    assert pq.open_recovery_output_pq(output, seed=_seed(), **OUTPUT_IDENTITY) == b"embed"
    # A v3 payload is never accepted as a v4 output.
    with pytest.raises(ValueError):
        pq.open_recovery_output_pq(payload, seed=_seed(), **OUTPUT_IDENTITY)


# contract-test: direct surface=rest_api assertions=chats.completion.post-quantum-recovery
def test_refuses_a_classical_or_malformed_recipient_key():
    assert not pq.valid_recovery_pq_public_key("A" * 43)
    assert not pq.valid_recovery_pq_public_key(None)
    with pytest.raises(ValueError):
        pq.seal_recovery_payload_pq(b"x", recovery_pq_public_key="A" * 43, **FIXTURE["identity"])
