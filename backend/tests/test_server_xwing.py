"""Server X-Wing (backend/shared/python_utils/xwing.py) matches draft-11 byte for byte.

Security: the server seals chat-recovery v3 to client X-Wing keys; the draft
vectors shared with the Rust core and the Python SDK prove key derivation and
decapsulation, and a round trip proves the randomized encapsulation.
"""

import json
from pathlib import Path

import pytest

from backend.shared.python_utils import xwing

VECTORS = json.loads(
    (Path(__file__).resolve().parents[2] / "packages/openmates-rust/src/crypto/xwing_vectors.json").read_text()
)["vectors"]


# contract-test: supporting surface=rest_api assertions=chats.completion.post-quantum-recovery
@pytest.mark.parametrize("vector", VECTORS)
def test_public_key_and_decapsulation_match_the_draft_vectors(vector):
    seed = bytes.fromhex(vector["sk"])
    assert xwing.public_key(seed) == bytes.fromhex(vector["pk"])
    assert xwing.decapsulate(seed, bytes.fromhex(vector["ct"])) == bytes.fromhex(vector["ss"])


# contract-test: supporting surface=rest_api assertions=chats.completion.post-quantum-recovery
def test_encapsulation_round_trips_with_fresh_randomness():
    seed = bytes(range(32))
    first, ct = xwing.encapsulate(xwing.public_key(seed))
    second, other = xwing.encapsulate(xwing.public_key(seed))
    assert len(ct) == xwing.CIPHERTEXT_LEN and ct != other
    assert xwing.decapsulate(seed, ct) == first and first != second


# contract-test: supporting surface=rest_api assertions=chats.completion.post-quantum-recovery
def test_wrong_sizes_are_refused():
    with pytest.raises(ValueError):
        xwing.encapsulate(b"\x00" * 32)
    with pytest.raises(ValueError):
        xwing.decapsulate(bytes(32), b"\x00" * 32)
