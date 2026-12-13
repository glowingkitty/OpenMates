/* Atomic saved-Personal admission: one transaction, same result and checks as prepare + enqueue. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { executeOperation, ProtocolError } from '../src/operations.js';
import { fakeDatabase } from './helpers/recovery_database.js';

// The API's uuid5(preflight_id, name) derivation (chat_turn_preflight_handler.enqueue_chat_turn).
const stableId = (preflightId, name) => {
  const bytes = Buffer.from(preflightId.replaceAll('-', ''), 'hex');
  const hash = createHash('sha1').update(Buffer.concat([bytes, Buffer.from(name)])).digest();
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

const b64 = (length, fill) => Buffer.alloc(length, fill).toString('base64url');
const CHAT_ID = '018f4444-4444-7444-8444-444444444444';
const TURN_ID = '018f9999-9999-7999-8999-999999999999';
const OWNER = 'a'.repeat(64);
const COMMITMENT = 'b'.repeat(64);
const NOW = new Date('2029-01-01T00:00:00Z');

const message = (id) => ({
  client_message_id: id, chat_id: CHAT_ID, hashed_user_id: OWNER, encrypted_content: `encrypted-${id}`,
  role: 'user', created_at: 100, updated_at: 100,
});
const savedSeed = ({ epoch = 1, paused = false, chat = {} } = {}) => ({
  chat_recovery_protocol_state: [{ id: 'chat-recovery', protocol_epoch: epoch, sends_paused: paused,
    legacy_in_flight: 0, active_legacy_tasks: [], legacy_task_lifecycle: [] }],
  chats: [{ id: CHAT_ID, hashed_user_id: OWNER, encrypted_chat_key: 'wrapped-key-1', messages_v: 1, ...chat }],
  messages: [message('user-message-1')],
  chat_turn_preflights: [], chat_inference_outbox: [],
});
const body = (overrides = {}) => ({
  protocol_version: 1, hashed_user_id: OWNER, chat_id: CHAT_ID, turn_id: TURN_ID,
  user_message_id: 'user-message-2', device_hash: 'device-a', chat_key_version: 1,
  wrapped_chat_key: 'wrapped-key-1', recovery_public_key: b64(32, 7),
  inference_commitment: COMMITMENT, commitment_version: 1, expected_messages_v: 1,
  encrypted_user_message: message('user-message-2'), ...overrides,
});
const enqueueBody = (preflightId, result) => ({
  protocol_version: 1, preflight_id: preflightId, hashed_user_id: OWNER, device_hash: 'device-a',
  inference_commitment: COMMITMENT, inference_task_id: result.inference_task_id,
  billing_identity: result.billing_identity, outbox_id: result.outbox_id,
});

// contract-test: direct surface=rest_api assertions=projects.agentic.warm-edit-pipeline,chats.persistence.client-encrypted
test('saved Personal admission commits exactly what prepare and enqueue commit, in one transaction', async () => {
  const atomic = fakeDatabase(savedSeed());
  const admitted = await executeOperation(atomic, 'admit_saved_personal', body(), NOW);
  assert.equal(atomic.transactions, 1);
  assert.equal(admitted.state, 'ENQUEUED');
  assert.equal(admitted.newly_enqueued, true);
  assert.equal(admitted.committed_messages_v, 2);

  const stepwise = fakeDatabase(savedSeed());
  const prepared = await executeOperation(stepwise, 'prepare_preflight', body(), NOW);
  assert.equal(prepared.state, 'PREPARED');
  // The API derives these identities from the preflight id; the atomic path derived the same way.
  const identities = (preflightId) => ({ inference_task_id: stableId(preflightId, 'inference-task'),
    billing_identity: stableId(preflightId, 'billing-identity'),
    outbox_id: stableId(preflightId, 'inference-outbox') });
  assert.deepEqual(identities(admitted.preflight_id), {
    inference_task_id: admitted.inference_task_id, billing_identity: admitted.billing_identity,
    outbox_id: admitted.outbox_id });
  const enqueued = await executeOperation(stepwise, 'enqueue_inference',
    enqueueBody(prepared.preflight_id, identities(prepared.preflight_id)), NOW);
  // Preflight ids are random per database: compare with each database's ids masked.
  const masked = (value, result) => JSON.parse(Object.entries({ preflight: result.preflight_id,
    task: result.inference_task_id, billing: result.billing_identity, outbox: result.outbox_id })
    .reduce((text, [name, id]) => text.replaceAll(id, `<${name}>`), JSON.stringify(value)));
  assert.deepEqual(masked(admitted, admitted), masked(enqueued, enqueued));
  // Message row ids are random per database too; every other column must match.
  const rows = (database, table) => database.rows[table].map((row) => (table === 'messages'
    ? Object.fromEntries(Object.entries(row).filter(([key]) => key !== 'id')) : row));
  for (const table of ['chats', 'messages', 'chat_turn_preflights', 'chat_inference_outbox']) {
    assert.deepEqual(masked(rows(atomic, table), admitted), masked(rows(stepwise, table), enqueued), table);
  }
  assert.equal(atomic.rows.chat_inference_outbox[0].state, 'HELD');
});

// contract-test: direct surface=rest_api assertions=chats.message.identity-idempotent
test('saved Personal admission replays its identity and stays HELD until release', async () => {
  const database = fakeDatabase(savedSeed());
  const first = await executeOperation(database, 'admit_saved_personal', body(), NOW);
  const replay = await executeOperation(database, 'admit_saved_personal', body(),
    new Date(NOW.getTime() + 1_000));
  const { newly_enqueued: newlyEnqueued, ...identity } = first;
  assert.equal(newlyEnqueued, true);
  assert.deepEqual(replay, identity);
  assert.equal(database.rows.messages.length, 2);
  assert.equal(database.rows.chat_turn_preflights.length, 1);
  assert.equal(database.rows.chat_inference_outbox.length, 1);
  const claim = { protocol_version: 1, inference_task_id: first.inference_task_id };
  assert.equal((await executeOperation(database, 'claim_inference', claim)).claimed, false);
  assert.equal((await executeOperation(database, 'release_inference_outbox', {
    protocol_version: 1, preflight_id: first.preflight_id, inference_task_id: first.inference_task_id,
    outbox_id: first.outbox_id, hashed_user_id: OWNER,
  })).status, 'released');
  assert.equal((await executeOperation(database, 'claim_inference', claim)).claimed, true);
  // A different request for the same turn is refused exactly as prepare refuses it.
  await assert.rejects(executeOperation(database, 'admit_saved_personal',
    body({ inference_commitment: 'd'.repeat(64) }), NOW),
  (error) => error instanceof ProtocolError && error.code === 'preflight_mismatch');
});

// contract-test: direct surface=rest_api assertions=projects.agentic.warm-edit-pipeline
test('legacy epoch and paused sends roll back to the established path with nothing written', async () => {
  for (const seed of [savedSeed({ epoch: 0 }), savedSeed({ paused: true })]) {
    const database = fakeDatabase(seed);
    const before = structuredClone(database.rows);
    assert.deepEqual(await executeOperation(database, 'admit_saved_personal', body(), NOW),
      { atomic_fallback: true });
    assert.deepEqual(database.rows, before);
  }
});

// contract-test: direct surface=rest_api assertions=projects.agentic.warm-edit-pipeline
test('Direct and shared chats are never admitted atomically and nothing is written', async () => {
  for (const chat of [{ chat_visibility: 'direct' }, { participant_user_hashes: [OWNER] },
    { participant_key_envelopes: [{ user: OWNER }] }]) {
    const database = fakeDatabase(savedSeed({ chat }));
    const before = structuredClone(database.rows);
    let result = null;
    try {
      result = await executeOperation(database, 'admit_saved_personal', body(), NOW);
    } catch (error) {
      assert.ok(error instanceof ProtocolError, String(error));
    }
    if (result !== null) assert.deepEqual(result, { atomic_fallback: true });
    assert.deepEqual(database.rows, before);
  }
});

// contract-test: direct surface=rest_api assertions=chats.persistence.client-encrypted
test('saved Personal admission keeps the account, deletion, ownership and version checks', async () => {
  const fenced = fakeDatabase({ ...savedSeed(), chat_recovery_account_fences: [{ id: OWNER }] });
  await assert.rejects(executeOperation(fenced, 'admit_saved_personal', body(), NOW));
  assert.equal(fenced.rows.messages.length, 1);
  const deleted = fakeDatabase({ ...savedSeed(), chat_recovery_chat_deletion_fences: [{ id: CHAT_ID }] });
  await assert.rejects(executeOperation(deleted, 'admit_saved_personal', body(), NOW));
  assert.equal(deleted.rows.messages.length, 1);
  const foreign = fakeDatabase(savedSeed({ chat: { hashed_user_id: 'e'.repeat(64) } }));
  await assert.rejects(executeOperation(foreign, 'admit_saved_personal', body(), NOW));
  assert.equal(foreign.rows.messages.length, 1);
  const stale = fakeDatabase(savedSeed({ chat: { messages_v: 3 } }));
  await assert.rejects(executeOperation(stale, 'admit_saved_personal', body(), NOW));
  assert.deepEqual(stale.rows.chat_inference_outbox, []);
});

// contract-test: direct surface=rest_api assertions=projects.agentic.warm-edit-pipeline
test('only an ordinary saved Personal turn may use the atomic admission', async () => {
  for (const overrides of [
    { expected_messages_v: 0 },
    { hashed_team_id: 'c'.repeat(64) },
    { queued_after_task_id: '018f2222-2222-7222-8222-222222222222' },
    { encrypted_chat_metadata: { encrypted_title: 'title', encrypted_chat_key: 'wrapped-key-1',
      created_at: 100, updated_at: 100 } },
  ]) {
    const database = fakeDatabase(savedSeed());
    await assert.rejects(executeOperation(database, 'admit_saved_personal', body(overrides), NOW),
      (error) => error instanceof ProtocolError && error.status === 400);
    assert.equal(database.rows.messages.length, 1);
  }
});
