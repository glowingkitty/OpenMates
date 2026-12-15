// Hybrid X-Wing recovery envelopes (plan post-quantum-hybrid D6): payload v3 and output v4 are stored beside v1/v2.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ProtocolError, testing } from '../src/operations.js';

const b64 = (length, fill) => Buffer.alloc(length, fill).toString('base64url');
const rejected = (error) => error instanceof ProtocolError && error.code === 'invalid_sealed_payload';
const hybrid = (v, ctLength = 1120) => JSON.stringify({ v, ct: b64(ctLength, 1), nonce: b64(12, 2), ciphertext: b64(17, 3) });

// contract-test: direct surface=rest_api assertions=chats.completion.post-quantum-recovery
test('a v3 payload is accepted where v1 is, and a v4 output where v2 is', () => {
  assert.equal(testing.validateEnvelope(hybrid(3)), hybrid(3));
  assert.equal(testing.validateEnvelope(hybrid(4), 2), hybrid(4));
  assert.equal(testing.validateEnvelope(JSON.stringify({ v: 1, epk: b64(32, 1), nonce: b64(12, 2), ciphertext: b64(17, 3) })).length > 0, true);
});

// contract-test: direct surface=rest_api assertions=chats.completion.post-quantum-recovery
test('a hybrid envelope with the wrong version, ct size or mixed fields is rejected', () => {
  assert.throws(() => testing.validateEnvelope(hybrid(4)), rejected);
  assert.throws(() => testing.validateEnvelope(hybrid(3), 2), rejected);
  assert.throws(() => testing.validateEnvelope(hybrid(3, 32)), rejected);
  assert.throws(() => testing.validateEnvelope(hybrid(1)), rejected);
  const mixed = JSON.stringify({ v: 3, ct: b64(1120, 1), epk: b64(32, 1), nonce: b64(12, 2), ciphertext: b64(17, 3) });
  assert.throws(() => testing.validateEnvelope(mixed), rejected);
  const duplicate = `{"v":3,"ct":"${b64(1120, 1)}","ct":"${b64(1120, 1)}","nonce":"${b64(12, 2)}","ciphertext":"${b64(17, 3)}"}`;
  assert.throws(() => testing.validateEnvelope(duplicate), rejected);
});
