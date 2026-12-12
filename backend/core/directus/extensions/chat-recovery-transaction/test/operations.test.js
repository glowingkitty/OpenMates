/* Focused security and validation tests for the recovery extension. */
// contract-test-file: tooling
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { isAuthorized } from '../src/index.js';
import { operations, ProtocolError, executeOperation, testing } from '../src/operations.js';

const b64 = (length, fill) => Buffer.alloc(length, fill).toString('base64url');
const TASK_ID = '018f2222-2222-7222-8222-222222222222';
const OUTBOX_ID = '018f3333-3333-7333-8333-333333333333';
const CHAT_ID = '018f4444-4444-7444-8444-444444444444';
const TURN_ID = '018f5555-5555-7555-8555-555555555555';
const PREFLIGHT_ID = '018f1111-1111-7111-8111-111111111111';
const JOB_ID = '018f7777-7777-7777-8777-777777777777';
const BILLING_ID = '018f6666-6666-7666-8666-666666666666';
const OWNER = 'a'.repeat(64);
const TEAM_HASH = 'c'.repeat(64);
const RECOVERY_KEY = b64(32, 7);
const COMMITMENT = 'b'.repeat(64);
const SEALED_PAYLOAD = JSON.stringify({ v: 1, epk: b64(32, 1), nonce: b64(12, 2), ciphertext: b64(17, 3) });
const SEALED_OUTPUT = JSON.stringify({ v: 2, epk: b64(32, 1), nonce: b64(12, 2), ciphertext: b64(17, 3) });
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const clientCiphertext = (fill) => Buffer.alloc(32, fill).toString('base64');

function fakeDatabase(seed, injectedFailure = null, routingSchema = false) {
  const rows = structuredClone(seed);
  const storedValue = (table, field, value) => {
    if (table === 'messages' && field === 'queue_aborted_stage_tokens' && value != null) {
      // node-postgres sends a bare JS array as a PostgreSQL array literal. A JSON
      // column accepts the empty literal '{}' as an object; nonempty literals fail.
      return JSON.parse(Array.isArray(value) ? `{${value.join(',')}}` : value);
    }
    return structuredClone(value);
  };
  let transactions = 0;
  let transactionTail = Promise.resolve();
  const shareLocks = [];
  const rawStatements = [];
  const lockEvents = [];
  const firstReads = [];
  const failureCounts = new Map();
  const compare = (left, operator, right) => {
    const a = left instanceof Date ? left.getTime() : left;
    const b = right instanceof Date ? right.getTime() : right;
    if (operator === '>') return a > b;
    if (operator === '>=') return a >= b;
    if (operator === '<') return a < b;
    if (operator === '<=') return a <= b;
    return a === b;
  };
  const maybeFail = (operation, table) => {
    const key = `${operation}:${table}`;
    const count = (failureCounts.get(key) ?? 0) + 1;
    failureCounts.set(key, count);
    if (injectedFailure?.operation === operation && injectedFailure.table === table
      && (injectedFailure.occurrence ?? 1) === count) throw new Error(`injected ${key} failure`);
  };
  const makeClient = (store) => {
    const client = (table) => {
      const predicates = [];
      const orders = [];
      let limitCount = Infinity;
      const matching = () => (store[table] ?? [])
        .filter((row) => predicates.every((predicate) => predicate(row)))
        .sort((left, right) => {
          for (const [field, direction] of orders) {
            if (left[field] === right[field]) continue;
            return (left[field] < right[field] ? -1 : 1) * (direction === 'desc' ? -1 : 1);
          }
          return 0;
        })
        .slice(0, limitCount);
      const addWhere = (args) => {
        if (typeof args[0] === 'function') {
          let matches = () => true;
          const clause = (nested) => {
            const checks = [];
            const nestedQuery = {
              where(...values) { checks.push(values); return nestedQuery; },
              andWhere(...values) { checks.push(values); return nestedQuery; },
            };
            if (typeof nested[0] === 'function') nested[0].call(nestedQuery);
            else checks.push(nested);
            return (row) => checks.every((values) => {
              if (typeof values[0] === 'object') return Object.entries(values[0]).every(([key, value]) => compare(row[key], '=', value));
              const [field, operator, value] = values.length === 2 ? [values[0], '=', values[1]] : values;
              return compare(row[field], operator, value);
            });
          };
          const group = {
            where(...values) { const before = matches, next = clause(values); matches = row => before(row) && next(row); return group; },
            andWhere(...values) { return group.where(...values); },
            orWhere(...values) { const before = matches, next = clause(values); matches = row => before(row) || next(row); return group; },
          };
          args[0].call(group);
          predicates.push(row => matches(row));
        } else if (typeof args[0] === 'object') {
          predicates.push((row) => Object.entries(args[0]).every(([key, value]) => compare(row[key], '=', value)));
        } else {
          const [field, operator, value] = args.length === 2 ? [args[0], '=', args[1]] : args;
          predicates.push((row) => compare(row[field], operator, value));
        }
      };
      const query = {
        where(...args) { addWhere(args); return query; },
        andWhere(...args) { addWhere(args); return query; },
        whereRaw(sql, bindings) {
          if (sql === "coalesce(scope,'chat') = 'chat'") {
            predicates.push(row => (row.scope ?? 'chat') === 'chat');
          } else if (sql === '(created_at, id) > (?, ?::uuid)') {
            predicates.push((row) => compare(row.created_at, '>', bindings[0])
              || (compare(row.created_at, '=', bindings[0]) && compare(row.id, '>', bindings[1])));
          } else if (sql === `EXISTS (SELECT 1 FROM chats c WHERE c.id = ${table}.chat_id AND c.hashed_team_id IS NOT NULL)`) {
            predicates.push((row) => (store.chats ?? []).some((chat) => chat.id === row.chat_id && chat.hashed_team_id != null));
          } else if (sql === 'NOT EXISTS (SELECT 1 FROM chat_recovery_outputs o WHERE o.preflight_id = chat_turn_preflights.id AND o.deleted_at IS NULL)') {
            predicates.push((row) => !(store.chat_recovery_outputs ?? []).some((output) => output.preflight_id === row.id && output.deleted_at == null));
          } else if (sql === "(output_asset_references::jsonb @> ?::jsonb OR (output_asset_references IS NOT NULL AND jsonb_typeof(output_asset_references::jsonb) <> 'array'))") {
            rawStatements.push({ sql, bindings: structuredClone(bindings) });
            const identity = JSON.parse(bindings[0])[0];
            predicates.push((row) => {
              if (row.output_asset_references == null) return false;
              let entries = row.output_asset_references;
              try { if (typeof entries === 'string') entries = JSON.parse(entries); } catch { return true; }
              return !Array.isArray(entries) || entries.some(entry => entry && Object.entries(identity)
                .every(([key, value]) => entry[key] === value));
            });
          } else if (["(EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(output_asset_references::jsonb) = 'array' THEN output_asset_references::jsonb ELSE '[]'::jsonb END) asset WHERE asset->> ? = ANY(?::text[])) OR jsonb_typeof(output_asset_references::jsonb) <> 'array')",
            "(EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(output_asset_references::jsonb) = 'array' THEN output_asset_references::jsonb ELSE '[]'::jsonb END) asset WHERE asset->> ? = ANY(?::text[]) AND asset->>'hashed_message_id' = ?) OR jsonb_typeof(output_asset_references::jsonb) <> 'array')"].includes(sql)) {
            const [field, ids, messageHash] = bindings;
            predicates.push(row => {
              let entries = row.output_asset_references;
              if (entries == null) return false;
              try { if (typeof entries === 'string') entries = JSON.parse(entries); } catch { return true; }
              return !Array.isArray(entries) || entries.some(entry => entry && ids.includes(entry[field])
                && (messageHash == null || entry.hashed_message_id === messageHash));
            });
          } else {
            throw new Error(`unsupported fake whereRaw: ${sql}`);
          }
          return query;
        },
        whereNull(field) { predicates.push((row) => row[field] == null); return query; },
        whereNotNull(field) { predicates.push((row) => row[field] != null); return query; },
        whereIn(field, values) { predicates.push((row) => values.includes(row[field])); return query; },
        whereNotIn(field, values) { predicates.push((row) => !values.includes(row[field])); return query; },
        forUpdate() { lockEvents.push(`row:${table}`); return query; },
        forShare() { shareLocks.push(table); return query; },
        orderBy(field, direction = 'asc') { orders.push([field, direction]); return query; },
        limit(value) { limitCount = value; return query; },
        async first() {
          const row = matching()[0];
          firstReads.push({ table, id: row?.id });
          return row;
        },
        async select(fields) {
          return matching().map((row) => Object.fromEntries(fields.map((field) => [field, row[field]])));
        },
        async pluck(field) { return matching().map((row) => row[field]); },
        async insert(value) {
          maybeFail('insert', table);
          store[table] ??= [];
          for (const row of Array.isArray(value) ? value : [value]) {
            const stored = Object.fromEntries(Object.entries(row)
              .map(([field, value]) => [field, storedValue(table, field, value)]));
            if (table === 'chat_recovery_protocol_state') {
              for (const field of ['active_legacy_tasks', 'legacy_task_lifecycle']) {
                if (typeof stored[field] === 'string') stored[field] = JSON.parse(stored[field]);
              }
            }
            store[table].push(stored);
          }
          return 1;
        },
        async update(values) {
          maybeFail('update', table);
          const found = matching();
          for (const row of found) {
            for (const [field, value] of Object.entries(values)) {
              if (table === 'chat_recovery_protocol_state'
                && ['active_legacy_tasks', 'legacy_task_lifecycle'].includes(field)
                && typeof value === 'string') {
                row[field] = JSON.parse(value);
              } else {
                row[field] = value?.rawExpression === `${field} + 1`
                  ? row[field] + 1 : storedValue(table, field, value);
              }
            }
          }
          return found.length;
        },
        async delete() {
          maybeFail('delete', table);
          const found = new Set(matching());
          store[table] = (store[table] ?? []).filter((row) => !found.has(row));
          return found.size;
        },
      };
      return query;
    };
    if (routingSchema) client.schema = {
      hasTable: async (table) => table === 'chat_routing_proofs',
      hasColumn: async (table, column) => table === 'chat_turn_preflights' && column === 'routing_message_digest',
    };
    client.raw = (value, bindings) => {
      rawStatements.push({ sql: value, bindings: structuredClone(bindings) });
      if (typeof value === 'string' && value.includes('pg_advisory_xact_lock')) {
        lockEvents.push(`advisory:${bindings?.[0]}`);
      }
      return typeof value === 'string' && /\w+ \+ 1/.test(value) ? { rawExpression: value } : value;
    };
    return client;
  };
  const database = makeClient(rows);
  database.rows = rows;
  Object.defineProperty(database, 'transactions', { get: () => transactions });
  Object.defineProperty(database, 'shareLocks', { get: () => [...shareLocks] });
  Object.defineProperty(database, 'rawStatements', { get: () => [...rawStatements] });
  Object.defineProperty(database, 'lockEvents', { get: () => [...lockEvents] });
  Object.defineProperty(database, 'firstReads', { get: () => [...firstReads] });
  database.transaction = async (callback) => {
    const run = transactionTail.then(async () => {
      transactions += 1;
      const working = structuredClone(rows);
      const result = await callback(makeClient(working));
      for (const key of new Set([...Object.keys(rows), ...Object.keys(working)])) rows[key] = working[key] ?? [];
      return result;
    });
    transactionTail = run.catch(() => undefined);
    return run;
  };
  return database;
}

const userMessage = (id = 'user-message-1') => ({
  client_message_id: id, chat_id: CHAT_ID, hashed_user_id: OWNER, encrypted_content: 'encrypted-user',
  role: 'user', created_at: 100, updated_at: 100,
});

// contract-test: direct surface=rest_api assertions=chat-queued-followups.editing.stable-revision,chat-queued-followups.admission.synced
test('queued edit keeps one owner-scoped durable row and can compensate a lost queue CAS', async () => {
  const original = clientCiphertext(1);
  const revised = clientCiphertext(2);
  const database = fakeDatabase({
    chats: [{ id: CHAT_ID, hashed_user_id: OWNER, messages_v: 4 }],
    messages: [{ id: TASK_ID, client_message_id: 'queued-1', chat_id: CHAT_ID,
      hashed_user_id: OWNER, role: 'user', encrypted_content: original,
      encrypted_pii_mappings: clientCiphertext(3), queue_revision: 1 }],
  });
  const body = { protocol_version: 1, chat_id: CHAT_ID, message_id: 'queued-1',
    hashed_user_id: OWNER, hashed_team_id: null, encrypted_content: revised,
    encrypted_pii_mappings: null, expected_revision: 1, queue_mode: 'steer',
    stage_token: 'a'.repeat(32) };
  const pendingBody = { protocol_version: 1, chat_id: CHAT_ID, message_id: 'queued-1',
    hashed_user_id: OWNER, hashed_team_id: null, queue_revision: 1, queue_mode: 'follow_up' };
  assert.equal((await executeOperation(database, 'mark_queued_message_pending', pendingBody)).status, 'queued');
  assert.equal((await executeOperation(database, 'mark_queued_message_pending', pendingBody)).status, 'already_queued');
  const beforeStageVersion = database.rows.chats[0].messages_v;
  const staged = await executeOperation(database, 'revise_queued_message_ciphertext', body);
  assert.equal(staged.status, 'staged');
  assert.equal(staged.queue_revision, 2);
  assert.equal(staged.previous_encrypted_content, original);
  assert.equal(database.rows.messages.length, 1);
  assert.equal(database.rows.messages[0].client_message_id, 'queued-1');
  assert.equal(database.rows.messages[0].encrypted_content, original);
  assert.equal(database.rows.messages[0].queue_revision, 1);
  assert.equal(database.rows.chats[0].messages_v, beforeStageVersion);
  assert.equal((await executeOperation(database, 'revise_queued_message_ciphertext', body)).status, 'staged');

  const finishBody = { protocol_version: 1, chat_id: CHAT_ID, message_id: 'queued-1',
    hashed_user_id: OWNER, hashed_team_id: null, expected_revision: 1,
    stage_token: body.stage_token };
  assert.equal((await executeOperation(database, 'abort_queued_message_revision', finishBody)).status, 'restored');
  assert.equal((await executeOperation(database, 'abort_queued_message_revision', finishBody)).status, 'already_aborted');
  assert.equal((await executeOperation(database, 'revise_queued_message_ciphertext', body)).status, 'conflict');
  assert.equal(database.rows.messages[0].encrypted_content, original);
  assert.equal(database.rows.messages[0].queue_revision, 1);
  assert.equal(database.rows.chats[0].messages_v, beforeStageVersion);

  const modeBody = { ...body, encrypted_content: null, encrypted_pii_mappings: null,
    stage_token: 'b'.repeat(32) };
  assert.equal((await executeOperation(database, 'revise_queued_message_ciphertext', modeBody)).status, 'staged');
  const committed = await executeOperation(database, 'commit_queued_message_revision', {
    ...finishBody, stage_token: modeBody.stage_token,
  });
  assert.equal(committed.status, 'updated');
  assert.equal(committed.queue_revision, 2);
  assert.equal(committed.messages_v, beforeStageVersion + 1);
  assert.equal((await executeOperation(database, 'commit_queued_message_revision', {
    ...finishBody, stage_token: modeBody.stage_token,
  })).status, 'already_committed');
  assert.equal(database.rows.messages[0].encrypted_content, original);
  assert.equal(database.rows.messages[0].encrypted_pii_mappings, clientCiphertext(3));
  assert.equal(database.rows.messages[0].queue_dispatch_mode, 'steer');

  const startedBody = { protocol_version: 1, chat_id: CHAT_ID, message_id: 'queued-1',
    hashed_user_id: OWNER, hashed_team_id: null, queue_revision: 2,
    task_id: 'task-active-1', mode: 'steer' };
  assert.equal((await executeOperation(database, 'mark_queued_message_started', startedBody)).status, 'started');
  assert.equal((await executeOperation(database, 'mark_queued_message_started', startedBody)).status, 'already_started');
  assert.equal((await executeOperation(database, 'mark_queued_message_started', {
    ...startedBody, task_id: 'task-other',
  })).status, 'conflict');
  assert.equal((await executeOperation(database, 'revise_queued_message_ciphertext', {
    ...body, expected_revision: 2,
  })).status, 'conflict');
  assert.equal(database.rows.messages[0].queue_dispatch_status, 'processing');
  const durableVersion = database.rows.chats[0].messages_v;
  const delayedInitialWrite = await executeOperation(database, 'advance_user_message_version', {
    protocol_version: 1, chat_id: CHAT_ID, message_id: 'queued-1',
    hashed_user_id: OWNER, hashed_team_id: null, messages_v: 4, timestamp: 100,
  });
  assert.equal(delayedInitialWrite.status, 'updated');
  assert.equal(delayedInitialWrite.messages_v, durableVersion);
  assert.equal(database.rows.chats[0].messages_v, durableVersion);
  const pending = await executeOperation(database, 'restore_queued_message_pending', startedBody);
  assert.equal(pending.status, 'restored');
  assert.equal(database.rows.messages[0].queue_dispatch_status, 'queued');
  assert.equal((await executeOperation(database, 'restore_queued_message_pending', startedBody)).status, 'conflict');
});

// contract-test: direct surface=rest_api assertions=chat-queued-followups.editing.stable-revision
test('aborting a pre-stage crash fences a late Directus request without changing sync version', async () => {
  const original = clientCiphertext(1);
  const database = fakeDatabase({
    chats: [{ id: CHAT_ID, hashed_user_id: OWNER, messages_v: 4 }],
    messages: [{ id: TASK_ID, client_message_id: 'queued-fenced', chat_id: CHAT_ID,
      hashed_user_id: OWNER, role: 'user', encrypted_content: original, queue_revision: 1 }],
  });
  const common = { protocol_version: 1, chat_id: CHAT_ID, message_id: 'queued-fenced',
    hashed_user_id: OWNER, hashed_team_id: null, expected_revision: 1,
    stage_token: 'e'.repeat(32) };
  assert.equal((await executeOperation(database, 'abort_queued_message_revision', common)).status, 'restored');
  assert.equal((await executeOperation(database, 'abort_queued_message_revision', {
    ...common, stage_token: 'f'.repeat(32),
  })).status, 'restored');
  assert.equal((await executeOperation(database, 'revise_queued_message_ciphertext', {
    ...common, encrypted_content: clientCiphertext(2), encrypted_pii_mappings: null,
    queue_mode: 'follow_up',
  })).status, 'conflict');
  assert.deepEqual(database.rows.messages[0].queue_aborted_stage_tokens,
    ['e'.repeat(32), 'f'.repeat(32)]);
  assert.equal(database.rows.messages[0].encrypted_content, original);
  assert.equal(database.rows.messages[0].queue_revision, 1);
  assert.equal(database.rows.chats[0].messages_v, 4);
});

// contract-test: direct surface=rest_api assertions=chat-queued-followups.editing.stable-revision
test('queued edit waits for the initial row and rejects wrong owner or server ciphertext', async () => {
  const database = fakeDatabase({ chats: [{ id: CHAT_ID, hashed_user_id: OWNER, messages_v: 4 }], messages: [] });
  const body = { protocol_version: 1, chat_id: CHAT_ID, message_id: 'queued-1',
    hashed_user_id: OWNER, hashed_team_id: null, encrypted_content: clientCiphertext(1),
    encrypted_pii_mappings: null, expected_revision: 1, queue_mode: 'follow_up',
    stage_token: 'c'.repeat(32) };
  assert.equal((await executeOperation(database, 'revise_queued_message_ciphertext', body)).status, 'not_persisted');
  assert.equal((await executeOperation(database, 'revise_queued_message_ciphertext', {
    ...body, hashed_user_id: 'd'.repeat(64),
  })).status, 'forbidden');
  await assert.rejects(executeOperation(database, 'revise_queued_message_ciphertext', {
    ...body, encrypted_content: 'vault:v1:server-readable',
  }), (error) => error instanceof ProtocolError && error.code === 'invalid_encrypted_message');
});

// contract-test: direct surface=rest_api assertions=chat-queued-followups.editing.stable-revision,chat-queued-followups.admission.synced
test('staged content stays invisible until queue CAS commit and late pending marker cannot reverse it', async () => {
  const original = clientCiphertext(5);
  const revised = clientCiphertext(6);
  const database = fakeDatabase({
    chats: [{ id: CHAT_ID, hashed_user_id: OWNER, messages_v: 1 }],
    messages: [{ id: TASK_ID, client_message_id: 'queued-2', chat_id: CHAT_ID,
      hashed_user_id: OWNER, role: 'user', encrypted_content: original, queue_revision: 1 }],
  });
  const pendingBody = { protocol_version: 1, chat_id: CHAT_ID, message_id: 'queued-2',
    hashed_user_id: OWNER, hashed_team_id: null, queue_revision: 1, queue_mode: 'follow_up' };
  assert.equal((await executeOperation(database, 'mark_queued_message_pending', pendingBody)).status, 'queued');
  const beforeEditVersion = database.rows.chats[0].messages_v;
  const body = { protocol_version: 1, chat_id: CHAT_ID, message_id: 'queued-2',
    hashed_user_id: OWNER, hashed_team_id: null, encrypted_content: revised,
    encrypted_pii_mappings: null, expected_revision: 1, queue_mode: 'steer',
    stage_token: 'd'.repeat(32) };
  assert.equal((await executeOperation(database, 'revise_queued_message_ciphertext', body)).status, 'staged');
  assert.equal(database.rows.messages[0].encrypted_content, original);
  assert.equal(database.rows.messages[0].queue_revision, 1);
  assert.equal(database.rows.chats[0].messages_v, beforeEditVersion);
  const committed = await executeOperation(database, 'commit_queued_message_revision', {
    protocol_version: 1, chat_id: CHAT_ID, message_id: 'queued-2', hashed_user_id: OWNER,
    hashed_team_id: null, expected_revision: 1, stage_token: body.stage_token,
  });
  assert.equal(committed.status, 'updated');
  assert.equal(database.rows.messages[0].encrypted_content, revised);
  assert.equal(database.rows.messages[0].queue_revision, 2);
  assert.equal(database.rows.messages[0].queue_dispatch_mode, 'steer');
  assert.equal(database.rows.chats[0].messages_v, beforeEditVersion + 1);
  assert.equal((await executeOperation(database, 'mark_queued_message_pending', pendingBody)).status, 'conflict');

  // The committed empty fence must round-trip through the JSON column as an array.
  assert.deepEqual(database.rows.messages[0].queue_aborted_stage_tokens, []);
  const modeOnly = { ...body, encrypted_content: null, expected_revision: 2,
    queue_mode: 'follow_up', stage_token: 'e'.repeat(32) };
  assert.equal((await executeOperation(database, 'revise_queued_message_ciphertext', modeOnly)).status, 'staged');
  assert.equal((await executeOperation(database, 'commit_queued_message_revision', {
    protocol_version: 1, chat_id: CHAT_ID, message_id: 'queued-2', hashed_user_id: OWNER,
    hashed_team_id: null, expected_revision: 2, stage_token: modeOnly.stage_token,
  })).status, 'updated');
  assert.equal(database.rows.messages[0].encrypted_content, revised);
  assert.equal(database.rows.messages[0].queue_revision, 3);
  assert.equal(database.rows.messages[0].queue_dispatch_mode, 'follow_up');
  assert.deepEqual(database.rows.messages[0].queue_aborted_stage_tokens, []);
  const lateToken = 'f'.repeat(32);
  assert.equal((await executeOperation(database, 'abort_queued_message_revision', {
    protocol_version: 1, chat_id: CHAT_ID, message_id: 'queued-2', hashed_user_id: OWNER,
    hashed_team_id: null, expected_revision: 3, stage_token: lateToken,
  })).status, 'restored');
  assert.deepEqual(database.rows.messages[0].queue_aborted_stage_tokens, [lateToken]);
  assert.equal((await executeOperation(database, 'revise_queued_message_ciphertext', {
    ...modeOnly, expected_revision: 3, stage_token: lateToken,
  })).status, 'conflict');
});

// contract-test: direct surface=rest_api assertions=chat-queued-followups.editing.stable-revision
test('queued revision rejects malformed durable abort fences', async () => {
  for (const invalidFence of [{}, ['not-a-stage-token']]) {
    const database = fakeDatabase({
      chats: [{ id: CHAT_ID, hashed_user_id: OWNER, messages_v: 1 }],
      messages: [{ id: TASK_ID, client_message_id: 'queued-invalid-fence', chat_id: CHAT_ID,
        hashed_user_id: OWNER, role: 'user', encrypted_content: clientCiphertext(1),
        queue_revision: 1, queue_aborted_stage_tokens: invalidFence }],
    });
    await assert.rejects(executeOperation(database, 'revise_queued_message_ciphertext', {
      protocol_version: 1, chat_id: CHAT_ID, message_id: 'queued-invalid-fence',
      hashed_user_id: OWNER, hashed_team_id: null, encrypted_content: null,
      encrypted_pii_mappings: null, expected_revision: 1, queue_mode: 'steer',
      stage_token: 'a'.repeat(32),
    }), (error) => error instanceof ProtocolError && error.code === 'queued_abort_fence_invalid');
  }
});

// contract-test: direct surface=rest_api assertions=chat-queued-followups.admission.synced
test('lost queue pauses the same encrypted row and owner-scoped snapshot exposes metadata only', async () => {
  const original = clientCiphertext(8);
  const database = fakeDatabase({
    chats: [{ id: CHAT_ID, hashed_user_id: OWNER, messages_v: 3 }],
    messages: [
      { id: TASK_ID, client_message_id: 'lost-queue-1', chat_id: CHAT_ID,
        hashed_user_id: OWNER, role: 'user', encrypted_content: original, queue_revision: 1,
        queue_dispatch_status: 'queued', queue_dispatch_mode: 'follow_up', created_at: 100 },
      { id: JOB_ID, client_message_id: 'other-user', chat_id: CHAT_ID,
        hashed_user_id: 'd'.repeat(64), role: 'user', encrypted_content: clientCiphertext(9),
        queue_revision: 1, queue_dispatch_status: 'queued', created_at: 101 },
    ],
  });
  const pausedBody = { protocol_version: 1, chat_id: CHAT_ID, message_id: 'lost-queue-1',
    hashed_user_id: OWNER, hashed_team_id: null, queue_revision: 1,
    reason: 'queue_lost', queue_mode: 'follow_up' };
  const receipt = await executeOperation(database, 'mark_queued_message_paused', pausedBody);
  assert.equal(receipt.status, 'paused');
  assert.equal(receipt.messages_v, 4);
  assert.equal((await executeOperation(database, 'mark_queued_message_paused', pausedBody)).status, 'already_paused');
  assert.equal(database.rows.chats[0].messages_v, 4);
  assert.equal(database.rows.messages[0].encrypted_content, original);
  assert.equal(database.rows.messages[0].queue_dispatch_status, 'paused');
  const snapshot = await executeOperation(database, 'list_pending_queued_messages', {
    protocol_version: 1, chat_id: CHAT_ID, hashed_user_id: OWNER,
    hashed_team_id: null, limit: 100,
  });
  assert.equal(snapshot.status, 'found');
  assert.equal(snapshot.messages_v, 4);
  assert.deepEqual(snapshot.messages, [{ message_id: 'lost-queue-1', queue_revision: 1,
    queue_dispatch_status: 'paused', queue_mode: 'follow_up', pause_reason: 'queue_lost' }]);
  assert.equal(JSON.stringify(snapshot).includes(original), false);
  assert.equal((await executeOperation(database, 'mark_queued_message_paused', {
    ...pausedBody, hashed_user_id: 'd'.repeat(64),
  })).status, 'forbidden');
  assert.equal((await executeOperation(database, 'list_pending_queued_messages', {
    protocol_version: 1, chat_id: CHAT_ID, hashed_user_id: 'd'.repeat(64),
    hashed_team_id: null, limit: 100,
  })).status, 'forbidden');
});

const queuedRecoverySeed = (mode = 'follow_up') => ({
  chats: [{ id: CHAT_ID, hashed_user_id: OWNER, messages_v: 4 }],
  messages: [{ id: JOB_ID, client_message_id: 'epoch-queued', chat_id: CHAT_ID,
    hashed_user_id: OWNER, role: 'user', encrypted_content: clientCiphertext(1),
    queue_revision: 1, created_at: 100 }],
  chat_turn_preflights: [{ id: PREFLIGHT_ID, hashed_user_id: OWNER, chat_id: CHAT_ID,
    user_message_id: 'epoch-queued', inference_task_id: TASK_ID, outbox_id: OUTBOX_ID,
    billing_identity: BILLING_ID, inference_commitment: COMMITMENT,
    state: 'ENQUEUED', expires_at: new Date('2030-01-01T00:00:00Z') }],
  chat_inference_outbox: [{ id: OUTBOX_ID, preflight_id: PREFLIGHT_ID,
    inference_task_id: TASK_ID, hashed_user_id: OWNER, chat_id: CHAT_ID,
    state: 'PENDING' }],
  chat_completion_recovery_jobs: [],
  queueMode: mode,
});

const queuedRecoveryPendingBody = (mode = 'follow_up') => ({
  protocol_version: 1, chat_id: CHAT_ID, message_id: 'epoch-queued',
  hashed_user_id: OWNER, hashed_team_id: null, queue_revision: 1, queue_mode: mode,
  recovery_preflight_id: PREFLIGHT_ID, recovery_task_id: TASK_ID,
});

// contract-test: direct surface=rest_api assertions=chat-queued-followups.editing.stable-revision,chat-queued-followups.admission.synced
test('epoch-one queued edit atomically commits ciphertext and HMAC under a held outbox', async () => {
  const database = fakeDatabase(queuedRecoverySeed());
  const pending = await executeOperation(database, 'mark_queued_message_pending', queuedRecoveryPendingBody());
  assert.equal(pending.status, 'queued');
  assert.equal(database.rows.chat_inference_outbox[0].state, 'HELD');
  assert.equal((await executeOperation(database, 'release_inference_outbox', {
    protocol_version: 1, preflight_id: PREFLIGHT_ID, inference_task_id: TASK_ID,
    outbox_id: OUTBOX_ID, hashed_user_id: OWNER,
  })).status, 'conflict');
  assert.equal((await executeOperation(database, 'claim_inference', {
    protocol_version: 1, inference_task_id: TASK_ID,
  })).state, 'HELD');
  const stageBody = { protocol_version: 1, chat_id: CHAT_ID, message_id: 'epoch-queued',
    hashed_user_id: OWNER, hashed_team_id: null, encrypted_content: clientCiphertext(2),
    encrypted_pii_mappings: null, expected_revision: 1, queue_mode: 'follow_up',
    stage_token: '1'.repeat(32), recovery_preflight_id: PREFLIGHT_ID,
    recovery_task_id: TASK_ID, expected_inference_commitment: COMMITMENT,
    next_inference_commitment: 'd'.repeat(64) };
  assert.equal((await executeOperation(database, 'revise_queued_message_ciphertext', stageBody)).status, 'staged');
  assert.equal(database.rows.messages[0].encrypted_content, clientCiphertext(1));
  assert.equal(database.rows.chat_turn_preflights[0].inference_commitment, COMMITMENT);
  const beforeCommitVersion = database.rows.chats[0].messages_v;
  const finishBody = { protocol_version: 1, chat_id: CHAT_ID, message_id: 'epoch-queued',
    hashed_user_id: OWNER, hashed_team_id: null, expected_revision: 1,
    stage_token: stageBody.stage_token };
  assert.equal((await executeOperation(database, 'commit_queued_message_revision', finishBody)).status, 'updated');
  assert.equal(database.rows.messages[0].encrypted_content, clientCiphertext(2));
  assert.equal(database.rows.messages[0].queue_revision, 2);
  assert.equal(database.rows.chat_turn_preflights[0].inference_commitment, 'd'.repeat(64));
  assert.equal(database.rows.chat_turn_preflights[0].inference_task_id, TASK_ID);
  assert.equal(database.rows.chat_turn_preflights[0].billing_identity, BILLING_ID);
  assert.equal(database.rows.chat_inference_outbox[0].id, OUTBOX_ID);
  assert.equal(database.rows.chats[0].messages_v, beforeCommitVersion + 1);
  assert.equal((await executeOperation(database, 'revise_queued_message_ciphertext', stageBody)).status, 'conflict');
  const startBody = { protocol_version: 1, chat_id: CHAT_ID, message_id: 'epoch-queued',
    hashed_user_id: OWNER, hashed_team_id: null, queue_revision: 2, task_id: TASK_ID,
    mode: 'follow_up', recovery_preflight_id: PREFLIGHT_ID, recovery_task_id: TASK_ID,
    expected_inference_commitment: 'd'.repeat(64) };
  assert.equal((await executeOperation(database, 'mark_queued_message_started', startBody)).status, 'started');
  assert.equal(database.rows.chat_inference_outbox[0].state, 'PENDING');
  assert.equal((await executeOperation(database, 'restore_queued_message_pending', startBody)).status, 'restored');
  assert.equal(database.rows.chat_inference_outbox[0].state, 'HELD');
  assert.equal((await executeOperation(database, 'claim_inference', {
    protocol_version: 1, inference_task_id: TASK_ID,
  })).state, 'HELD');
});

// contract-test: direct surface=rest_api assertions=chat-queued-followups.editing.stable-revision,chat-queued-followups.admission.synced
test('a late pending receipt recognizes only the exact already-started recovery follower without mutations', async () => {
  const database = fakeDatabase(queuedRecoverySeed());
  const body = queuedRecoveryPendingBody();
  assert.equal((await executeOperation(database, 'mark_queued_message_pending', body)).status, 'queued');
  assert.equal((await executeOperation(database, 'mark_queued_message_started', {
    protocol_version: 1, chat_id: CHAT_ID, message_id: 'epoch-queued',
    hashed_user_id: OWNER, hashed_team_id: null, queue_revision: 1,
    task_id: TASK_ID, mode: 'follow_up', expected_inference_commitment: COMMITMENT,
    recovery_preflight_id: PREFLIGHT_ID, recovery_task_id: TASK_ID,
  })).status, 'started');
  const before = JSON.stringify(database.rows);
  const result = await executeOperation(database, 'mark_queued_message_pending', body);
  assert.equal(result.status, 'already_started');
  assert.equal(result.messages_v, undefined, 'a late started receipt must not request a queued cache rewrite');
  assert.equal(JSON.stringify(database.rows), before);
  for (const changed of [
    { ...body, queue_revision: 2 }, { ...body, queue_mode: 'steer' },
    { ...body, recovery_task_id: JOB_ID }, { ...body, recovery_preflight_id: JOB_ID },
    { ...body, recovery_preflight_id: null, recovery_task_id: null },
  ]) {
    assert.equal((await executeOperation(database, 'mark_queued_message_pending', changed)).status, 'conflict');
    assert.equal(JSON.stringify(database.rows), before);
  }
  assert.equal((await executeOperation(database, 'mark_queued_message_pending', {
    ...body, hashed_user_id: 'f'.repeat(64),
  })).status, 'forbidden');
  assert.equal(JSON.stringify(database.rows), before);
  database.rows.messages[0].queue_dispatch_task_id = JOB_ID;
  const wrongTask = JSON.stringify(database.rows);
  assert.equal((await executeOperation(database, 'mark_queued_message_pending', body)).status, 'conflict');
  assert.equal(JSON.stringify(database.rows), wrongTask);
  database.rows.messages[0].queue_dispatch_task_id = TASK_ID;
  database.rows.chat_turn_preflights[0].hashed_user_id = 'f'.repeat(64);
  const wrongOwner = JSON.stringify(database.rows);
  assert.equal((await executeOperation(database, 'mark_queued_message_pending', body)).status, 'conflict');
  assert.equal(JSON.stringify(database.rows), wrongOwner);
});

// contract-test: direct surface=rest_api assertions=chat-queued-followups.editing.stable-revision
test('epoch-one queued edit rejects a preflight already claimed by inference', async () => {
  const database = fakeDatabase(queuedRecoverySeed());
  await executeOperation(database, 'mark_queued_message_pending', queuedRecoveryPendingBody());
  database.rows.chat_turn_preflights[0].state = 'RUNNING';
  database.rows.chat_inference_outbox[0].state = 'DISPATCHED';
  const result = await executeOperation(database, 'revise_queued_message_ciphertext', {
    protocol_version: 1, chat_id: CHAT_ID, message_id: 'epoch-queued',
    hashed_user_id: OWNER, hashed_team_id: null, encrypted_content: clientCiphertext(2),
    encrypted_pii_mappings: null, expected_revision: 1, queue_mode: 'follow_up',
    stage_token: '9'.repeat(32), recovery_preflight_id: PREFLIGHT_ID,
    recovery_task_id: TASK_ID, expected_inference_commitment: COMMITMENT,
    next_inference_commitment: 'd'.repeat(64),
  });
  assert.equal(result.status, 'conflict');
  assert.equal(database.rows.messages[0].encrypted_content, clientCiphertext(1));
  assert.equal(database.rows.messages[0].queue_pending_token ?? null, null);
  assert.equal(database.rows.chat_turn_preflights[0].inference_commitment, COMMITMENT);
});

// contract-test: direct surface=rest_api assertions=chat-queued-followups.editing.stable-revision
test('epoch-one queued start rejects Redis content newer than durable HMAC', async () => {
  const database = fakeDatabase(queuedRecoverySeed());
  await executeOperation(database, 'mark_queued_message_pending', queuedRecoveryPendingBody());
  const result = await executeOperation(database, 'mark_queued_message_started', {
    protocol_version: 1, chat_id: CHAT_ID, message_id: 'epoch-queued',
    hashed_user_id: OWNER, hashed_team_id: null, queue_revision: 1, task_id: TASK_ID,
    mode: 'follow_up', recovery_preflight_id: PREFLIGHT_ID, recovery_task_id: TASK_ID,
    expected_inference_commitment: 'd'.repeat(64),
  });
  assert.equal(result.status, 'conflict');
  assert.equal(database.rows.messages[0].queue_dispatch_status, 'queued');
  assert.equal(database.rows.chat_inference_outbox[0].state, 'HELD');
});

// contract-test: direct surface=rest_api assertions=chat-queued-followups.admission.synced
test('sealed predecessor receipt is exact and allows current Team member without revealing payload', async () => {
  const member = 'd'.repeat(64);
  const database = fakeDatabase({
    chats: [{ id: CHAT_ID, hashed_user_id: OWNER, hashed_team_id: TEAM_HASH }],
    teams: [{ hashed_team_id: TEAM_HASH, status: 'active' }],
    team_memberships: [{ hashed_team_id: TEAM_HASH, hashed_user_id: member,
      status: 'active', role: 'member' }],
    chat_completion_recovery_jobs: [{ id: JOB_ID, hashed_user_id: OWNER,
      chat_id: CHAT_ID, preflight_id: PREFLIGHT_ID, inference_task_id: TASK_ID,
      assistant_message_id: 'assistant-1', state: 'AVAILABLE',
      sealed_payload: SEALED_PAYLOAD, sealed_payload_digest: 'e'.repeat(64) }],
  });
  const receipt = await executeOperation(database, 'get_sealed_job_receipt', {
    protocol_version: 1, chat_id: CHAT_ID, hashed_user_id: member,
    hashed_team_id: TEAM_HASH, inference_task_id: TASK_ID,
    assistant_message_id: 'assistant-1',
  });
  assert.equal(receipt.status, 'found');
  assert.equal(receipt.job_id, JOB_ID);
  assert.equal(JSON.stringify(receipt).includes(SEALED_PAYLOAD), false);
  assert.equal((await executeOperation(database, 'get_sealed_job_receipt', {
    protocol_version: 1, chat_id: CHAT_ID, hashed_user_id: member,
    hashed_team_id: TEAM_HASH, inference_task_id: TASK_ID,
    assistant_message_id: 'assistant-other',
  })).status, 'not_found');
});

// contract-test: direct surface=rest_api assertions=chat-queued-followups.admission.synced
test('epoch-one steer consumes its own outbox and failed queue claim can restore it', async () => {
  const database = fakeDatabase(queuedRecoverySeed('steer'));
  await executeOperation(database, 'mark_queued_message_pending', queuedRecoveryPendingBody('steer'));
  const startBody = { protocol_version: 1, chat_id: CHAT_ID, message_id: 'epoch-queued',
    hashed_user_id: OWNER, hashed_team_id: null, queue_revision: 1, task_id: JOB_ID,
    mode: 'steer', recovery_preflight_id: PREFLIGHT_ID, recovery_task_id: TASK_ID,
    expected_inference_commitment: COMMITMENT };
  assert.equal((await executeOperation(database, 'mark_queued_message_started', startBody)).status, 'started');
  assert.equal(database.rows.chat_turn_preflights[0].state, 'CONSUMED');
  assert.equal(database.rows.chat_inference_outbox[0].state, 'CONSUMED');
  assert.equal((await executeOperation(database, 'claim_inference', {
    protocol_version: 1, inference_task_id: TASK_ID,
  })).state, 'CONSUMED');
  assert.equal((await executeOperation(database, 'restore_queued_message_pending', startBody)).status, 'restored');
  assert.equal(database.rows.chat_turn_preflights[0].state, 'ENQUEUED');
  assert.equal(database.rows.chat_inference_outbox[0].state, 'HELD');
  assert.equal((await executeOperation(database, 'claim_inference', {
    protocol_version: 1, inference_task_id: TASK_ID,
  })).state, 'HELD');
});

// contract-test: direct surface=rest_api assertions=chat-queued-followups.steering.active-artifact
test('completion race dispatches the exact queued steer as a follow-up once', async () => {
  const database = fakeDatabase(queuedRecoverySeed('steer'));
  await executeOperation(database, 'mark_queued_message_pending', queuedRecoveryPendingBody('steer'));
  const start = { protocol_version: 1, chat_id: CHAT_ID, message_id: 'epoch-queued',
    hashed_user_id: OWNER, hashed_team_id: null, queue_revision: 1, task_id: TASK_ID,
    mode: 'follow_up', recovery_preflight_id: PREFLIGHT_ID, recovery_task_id: TASK_ID,
    expected_inference_commitment: COMMITMENT };

  assert.equal((await executeOperation(database, 'mark_queued_message_started', {
    ...start, hashed_user_id: 'f'.repeat(64),
  })).status, 'forbidden');
  assert.equal((await executeOperation(database, 'mark_queued_message_started', {
    ...start, queue_revision: 2,
  })).status, 'conflict');
  assert.equal((await executeOperation(database, 'mark_queued_message_started', {
    ...start, task_id: JOB_ID,
  })).status, 'conflict');
  assert.equal(database.rows.chat_inference_outbox[0].state, 'HELD');

  assert.equal((await executeOperation(database, 'mark_queued_message_started', start)).status, 'started');
  assert.equal((await executeOperation(database, 'mark_queued_message_started', start)).status, 'already_started');
  assert.equal((await executeOperation(database, 'mark_queued_message_started', {
    ...start, mode: 'steer', task_id: JOB_ID,
  })).status, 'conflict');
  assert.equal(database.rows.messages[0].queue_dispatch_mode, 'follow_up');
  assert.equal(database.rows.messages[0].queue_revision, 1);
  assert.equal(database.rows.chat_turn_preflights[0].inference_commitment, COMMITMENT);
  assert.equal(database.rows.chat_inference_outbox[0].state, 'PENDING');
});

// contract-test: direct surface=rest_api assertions=chat-queued-followups.admission.synced
test('failed steering task pauses consumed same-ID rows without re-enabling inference', async () => {
  const database = fakeDatabase(queuedRecoverySeed('steer'));
  await executeOperation(database, 'mark_queued_message_pending', queuedRecoveryPendingBody('steer'));
  const taskId = JOB_ID;
  assert.equal((await executeOperation(database, 'mark_queued_message_started', {
    protocol_version: 1, chat_id: CHAT_ID, message_id: 'epoch-queued',
    hashed_user_id: OWNER, hashed_team_id: null, queue_revision: 1, task_id: taskId,
    mode: 'steer', recovery_preflight_id: PREFLIGHT_ID, recovery_task_id: TASK_ID,
    expected_inference_commitment: COMMITMENT,
  })).status, 'started');
  const version = database.rows.chats[0].messages_v;
  const request = { protocol_version: 1, chat_id: CHAT_ID, hashed_user_id: OWNER,
    hashed_team_id: null, task_id: taskId };
  assert.equal((await executeOperation(database, 'pause_consumed_steers_for_task', {
    ...request, task_id: TASK_ID,
  })).status, 'not_found');
  const paused = await executeOperation(database, 'pause_consumed_steers_for_task', request);
  assert.equal(paused.status, 'paused');
  assert.deepEqual(paused.messages, [{ message_id: 'epoch-queued', queue_revision: 1,
    queue_mode: 'steer', pause_reason: 'dispatch_failed' }]);
  assert.equal(paused.messages_v, version + 1);
  assert.equal(database.rows.messages[0].queue_dispatch_status, 'paused');
  assert.equal(database.rows.chat_turn_preflights[0].state, 'CONSUMED');
  assert.equal(database.rows.chat_inference_outbox[0].state, 'CONSUMED');
  assert.equal((await executeOperation(database, 'claim_inference', {
    protocol_version: 1, inference_task_id: TASK_ID,
  })).state, 'CONSUMED');
  assert.equal((await executeOperation(database, 'pause_consumed_steers_for_task', request)).status, 'already_paused');
  assert.equal(database.rows.chats[0].messages_v, version + 1);
  assert.equal((await executeOperation(database, 'pause_consumed_steers_for_task', {
    ...request, hashed_user_id: 'f'.repeat(64),
  })).status, 'forbidden');
});
const assistantMessage = () => ({
  client_message_id: 'assistant-message-1', chat_id: CHAT_ID, hashed_user_id: OWNER,
  encrypted_content: 'encrypted-assistant', role: 'assistant', created_at: 200, updated_at: 200,
  user_message_id: 'user-message-1',
});
const prepareBody = (overrides = {}) => ({
  protocol_version: 1, hashed_user_id: OWNER, chat_id: CHAT_ID, turn_id: TURN_ID,
  user_message_id: 'user-message-1', device_hash: 'device-a', chat_key_version: 1,
  wrapped_chat_key: 'wrapped-key-1', recovery_public_key: RECOVERY_KEY,
  inference_commitment: COMMITMENT, commitment_version: 1, expected_messages_v: 0,
  encrypted_user_message: userMessage(),
  encrypted_chat_metadata: { encrypted_title: 'encrypted-title', encrypted_chat_key: 'wrapped-key-1', created_at: 100, updated_at: 100 },
  ...overrides,
});
const preparedSeed = () => ({
  chats: [{ id: CHAT_ID, hashed_user_id: OWNER, encrypted_chat_key: 'wrapped-key-1', messages_v: 1 }],
  messages: [userMessage()],
  chat_turn_preflights: [{
    id: PREFLIGHT_ID, hashed_user_id: OWNER, chat_id: CHAT_ID, turn_id: TURN_ID,
    user_message_id: 'user-message-1', device_hash: 'device-a', chat_key_version: 1,
    wrapped_chat_key: 'wrapped-key-1', recovery_public_key: RECOVERY_KEY,
    encrypted_user_digest: testing.digest(userMessage()), inference_commitment: COMMITMENT,
    commitment_version: 1, expected_messages_v: 0, committed_messages_v: 1,
    state: 'PREPARED', prepared_at: new Date('2029-01-01T00:00:00Z'), expires_at: new Date('2030-01-01T00:00:00Z'),
  }],
  chat_inference_outbox: [], chat_completion_recovery_jobs: [],
});
const leasedSeed = (now = new Date('2029-01-01T00:00:00Z')) => ({
  chats: [{ id: CHAT_ID, hashed_user_id: OWNER, encrypted_chat_key: 'wrapped-key-1', messages_v: 1 }],
  messages: [userMessage()],
  chat_turn_preflights: [{ id: PREFLIGHT_ID, hashed_user_id: OWNER, chat_id: CHAT_ID, turn_id: TURN_ID, state: 'RUNNING' }],
  chat_inference_outbox: [],
  operational_monitoring_events: [],
  chat_completion_recovery_jobs: [{
    id: JOB_ID, hashed_user_id: OWNER, chat_id: CHAT_ID, turn_id: TURN_ID, preflight_id: PREFLIGHT_ID,
    inference_task_id: TASK_ID, assistant_message_id: 'assistant-message-1', chat_key_version: 1,
    sealed_payload: SEALED_PAYLOAD, sealed_payload_digest: testing.digest(SEALED_PAYLOAD), state: 'AVAILABLE',
    lease_generation: 0, created_at: now, expires_at: new Date(now.getTime() + 7 * 24 * 60 * 60_000),
  }],
});
const lifecycleRecord = (taskIdentity, state, expiresAt, persistenceObserved) => ({
  task_identity: taskIdentity,
  state,
  expires_at: expiresAt,
  ...(persistenceObserved === undefined ? {} : { persistence_observed: persistenceObserved }),
});
const protocolSeed = ({
  epoch = 0,
  paused = false,
  active = [],
  lifecycle = [],
} = {}) => ({
  chat_recovery_protocol_state: [{
    id: 'chat-recovery', protocol_epoch: epoch, sends_paused: paused,
    legacy_in_flight: active.length, active_legacy_tasks: active,
    legacy_task_lifecycle: lifecycle,
  }],
});
const legacyBody = (taskIdentity) => ({ protocol_version: 1, task_identity: taskIdentity });

test('internal authentication fails closed', () => {
  assert.equal(isAuthorized({}, undefined), false);
  assert.equal(isAuthorized({}, 'configured'), false);
  assert.equal(isAuthorized({ 'x-internal-service-token': 'wrong' }, 'configured'), false);
  assert.equal(isAuthorized({ 'x-internal-service-token': 'configured' }, 'configured'), true);
});

test('operation dispatch rejects unknown operations before database access', async () => {
  await assert.rejects(
    executeOperation(null, 'not_supported', {}),
    (error) => error instanceof ProtocolError && error.code === 'unsupported_operation',
  );
});

test('operation bodies reject unrecognized plaintext-bearing fields before database access', async () => {
  await assert.rejects(
    executeOperation(null, 'prepare_preflight', { protocol_version: 1, plaintext: 'must-not-cross-boundary' }),
    (error) => error instanceof ProtocolError && error.code === 'invalid_request',
  );
});

test('sealed envelope validation accepts exact fields and rejects duplicates', () => {
  const valid = JSON.stringify({ v: 1, epk: b64(32, 1), nonce: b64(12, 2), ciphertext: b64(17, 3) });
  assert.equal(testing.validateEnvelope(valid), valid);
  const duplicate = `{"v":1,"v":1,"epk":"${b64(32, 1)}","nonce":"${b64(12, 2)}","ciphertext":"${b64(17, 3)}"}`;
  assert.throws(
    () => testing.validateEnvelope(duplicate),
    (error) => error instanceof ProtocolError && error.code === 'invalid_sealed_payload',
  );
});

test('encrypted message validation rejects unknown plaintext fields', () => {
  const message = {
    client_message_id: 'message-1',
    chat_id: '018f1111-1111-7111-8111-111111111111',
    hashed_user_id: 'owner-hash',
    encrypted_content: 'ciphertext',
    role: 'user',
    created_at: 1,
    updated_at: 1,
    plaintext: 'must-not-cross-boundary',
  };
  assert.throws(
    () => testing.validateMessage(message, 'user', { chatId: message.chat_id, ownerHash: message.hashed_user_id }),
    (error) => error instanceof ProtocolError && error.code === 'invalid_encrypted_message',
  );
});

test('new-chat metadata is strict, encrypted, and private by construction', () => {
  const metadata = {
    encrypted_title: 'encrypted-title',
    encrypted_slug: 'encrypted-slug',
    slug_lookup_hash: 'a'.repeat(64),
    encrypted_chat_key: 'wrapped-chat-key',
    created_at: 100,
    updated_at: 100,
  };
  assert.deepEqual(
    testing.validateNewChatMetadata(metadata, {
      chatId: '018f1111-1111-7111-8111-111111111111',
      ownerHash: 'a'.repeat(64),
      wrappedKey: 'wrapped-chat-key',
    }),
    metadata,
  );
  assert.throws(
    () => testing.validateNewChatMetadata({ ...metadata, title: 'plaintext' }, {
      chatId: '018f1111-1111-7111-8111-111111111111',
      ownerHash: 'a'.repeat(64),
      wrappedKey: 'wrapped-chat-key',
    }),
    (error) => error instanceof ProtocolError && error.code === 'invalid_encrypted_chat_metadata',
  );
});

test('inference claim decision prevents duplicate RUNNING or terminal execution', () => {
  assert.equal(testing.inferenceClaimDecision('ENQUEUED'), true);
  assert.equal(testing.inferenceClaimDecision('RUNNING'), false);
  assert.equal(testing.inferenceClaimDecision('TERMINAL'), false);
  assert.equal(testing.inferenceClaimDecision('FAILED'), false);
  assert.throws(
    () => testing.inferenceClaimDecision('PREPARED'),
    (error) => error instanceof ProtocolError && error.code === 'invalid_inference_state',
  );
});

test('cleanup fails only RUNNING preflights that have no sealed job', () => {
  assert.deepEqual(
    testing.unsealedPreflightIds(['preflight-1', 'preflight-2'], ['preflight-2']),
    ['preflight-1'],
  );
});

test('worker lifecycle operations are explicitly registered', () => {
  for (const operation of [
    'claim_inference', 'mark_outbox_dispatched', 'mark_inference_failed', 'list_available_jobs',
    'acknowledge_failure_alert',
    'mark_legacy_inference_completed', 'acknowledge_legacy_persistence', 'authorize_legacy_completion',
  ]) {
    assert.equal(typeof operations[operation], 'function');
  }
});

test('legacy admission is serialized, durable, and released exactly once', async () => {
  const database = fakeDatabase({ chat_recovery_protocol_state: [] });
  const now = new Date('2029-01-01T00:00:00.000Z');

  const [first, second] = await Promise.all([
    executeOperation(database, 'admit_legacy_inference', legacyBody('message-a'), now),
    executeOperation(database, 'admit_legacy_inference', legacyBody('message-b'), now),
  ]);
  const duplicate = await executeOperation(database, 'admit_legacy_inference', legacyBody('message-a'), now);
  const released = await executeOperation(database, 'release_legacy_inference', legacyBody('message-a'), now);
  const duplicateRelease = await executeOperation(database, 'release_legacy_inference', legacyBody('message-a'), now);

  assert.equal(first.admitted, true);
  assert.equal(second.admitted, true);
  assert.equal(duplicate.idempotent, true);
  assert.equal(released.released, true);
  assert.equal(duplicateRelease.idempotent, true);
  assert.equal(database.rows.chat_recovery_protocol_state[0].legacy_in_flight, 1);
  assert.deepEqual(database.rows.chat_recovery_protocol_state[0].active_legacy_tasks, ['message-b']);
  assert.deepEqual(database.rows.chat_recovery_protocol_state[0].legacy_task_lifecycle, [
    lifecycleRecord('message-b', 'RUNNING', '2029-01-01T00:15:00.000Z'),
  ]);
});

test('server-trigger admission is allowed after epoch one without reopening legacy client sends', async () => {
  const now = new Date('2029-01-01T00:00:00.000Z');
  const database = fakeDatabase(protocolSeed({ epoch: 1, paused: true }));

  await assert.rejects(
    executeOperation(database, 'admit_legacy_inference', legacyBody('message-a'), now),
    (error) => error instanceof ProtocolError && error.code === 'client_update_required',
  );

  const result = await executeOperation(
    database,
    'admit_legacy_inference',
    legacyBody('server-trigger:message-a'),
    now,
  );

  assert.equal(result.admitted, true);
  assert.equal(result.idempotent, false);
  assert.equal(database.rows.chat_recovery_protocol_state[0].protocol_epoch, 1);
  assert.equal(database.rows.chat_recovery_protocol_state[0].legacy_in_flight, 1);
  assert.deepEqual(database.rows.chat_recovery_protocol_state[0].active_legacy_tasks, ['server-trigger:message-a']);
});

test('legacy admission prunes an expired running retry before admitting it once', async () => {
  const now = new Date('2029-01-01T00:15:00.000Z');
  const database = fakeDatabase(protocolSeed({
    active: ['message-a'],
    lifecycle: [lifecycleRecord('message-a', 'RUNNING', now.toISOString())],
  }));

  const result = await executeOperation(
    database, 'admit_legacy_inference', legacyBody('message-a'), now,
  );

  assert.equal(result.admitted, true);
  assert.equal(result.idempotent, false);
  assert.equal(result.legacy_in_flight, 1);
  assert.deepEqual(database.rows.chat_recovery_protocol_state[0].active_legacy_tasks, ['message-a']);
  assert.deepEqual(database.rows.chat_recovery_protocol_state[0].legacy_task_lifecycle, [
    lifecycleRecord('message-a', 'RUNNING', '2029-01-01T00:30:00.000Z'),
  ]);
  assert.equal(database.rows.chat_recovery_protocol_state[0].legacy_in_flight, 1);
});

test('early persistence does not decrement until completion, which records a persisted tombstone', async () => {
  const now = new Date('2029-01-01T00:00:00.000Z');
  const database = fakeDatabase(protocolSeed());
  await executeOperation(database, 'admit_legacy_inference', legacyBody('message-a'), now);

  const acknowledged = await executeOperation(
    database, 'acknowledge_legacy_persistence', legacyBody('message-a'), new Date(now.getTime() + 1000),
  );
  assert.equal(acknowledged.state, 'RUNNING');
  assert.equal(database.rows.chat_recovery_protocol_state[0].legacy_in_flight, 1);
  assert.deepEqual(database.rows.chat_recovery_protocol_state[0].active_legacy_tasks, ['message-a']);
  assert.equal(database.rows.chat_recovery_protocol_state[0].legacy_task_lifecycle[0].persistence_observed, true);

  const completed = await executeOperation(
    database, 'mark_legacy_inference_completed', legacyBody('message-a'), new Date(now.getTime() + 2000),
  );
  assert.equal(completed.state, 'PERSISTED');
  assert.equal(database.rows.chat_recovery_protocol_state[0].legacy_in_flight, 0);
  assert.deepEqual(database.rows.chat_recovery_protocol_state[0].active_legacy_tasks, []);
  assert.deepEqual(database.rows.chat_recovery_protocol_state[0].legacy_task_lifecycle, [
    lifecycleRecord('message-a', 'PERSISTED', '2029-01-02T00:00:02.000Z', true),
  ]);
});

test('completion awaits persistence, authorizes terminal work, and pending state does not block activation', async () => {
  const now = new Date('2029-01-01T00:00:00.000Z');
  const database = fakeDatabase(protocolSeed({ active: ['message-a'], lifecycle: [
    lifecycleRecord('message-a', 'RUNNING', '2029-01-01T00:15:00.000Z'),
  ] }));
  const completed = await executeOperation(database, 'mark_legacy_inference_completed', legacyBody('message-a'), now);
  assert.equal(completed.state, 'AWAITING_PERSISTENCE');
  assert.equal((await executeOperation(database, 'authorize_legacy_completion', legacyBody('message-a'), now)).authorized, true);
  await executeOperation(database, 'set_sends_paused', { protocol_version: 1, sends_paused: true }, now);
  const activated = await executeOperation(
    database, 'activate_protocol_epoch', { protocol_version: 1, target_epoch: 1 }, now,
  );
  assert.equal(activated.activated, true);

  const persisted = await executeOperation(
    database, 'acknowledge_legacy_persistence', legacyBody('message-a'), new Date(now.getTime() + 1000),
  );
  const retry = await executeOperation(
    database, 'acknowledge_legacy_persistence', legacyBody('message-a'), new Date(now.getTime() + 2000),
  );
  const duplicateCompletion = await executeOperation(
    database, 'mark_legacy_inference_completed', legacyBody('message-a'), new Date(now.getTime() + 3000),
  );
  assert.equal(persisted.state, 'PERSISTED');
  assert.equal((await executeOperation(
    database, 'authorize_legacy_completion', legacyBody('message-a'), new Date(now.getTime() + 3000),
  )).authorized, true);
  assert.equal(retry.idempotent, true);
  assert.equal(duplicateCompletion.idempotent, true);
});

test('legacy completion authorization rejects running, absent, and expired identities explicitly', async () => {
  const now = new Date('2029-01-01T00:00:00.000Z');
  const running = fakeDatabase(protocolSeed({ active: ['running'], lifecycle: [
    lifecycleRecord('running', 'RUNNING', '2029-01-01T00:15:00.000Z'),
  ] }));
  await assert.rejects(
    executeOperation(running, 'authorize_legacy_completion', legacyBody('running'), now),
    (error) => error instanceof ProtocolError && error.code === 'legacy_completion_not_ready',
  );
  await assert.rejects(
    executeOperation(running, 'authorize_legacy_completion', legacyBody('absent'), now),
    (error) => error instanceof ProtocolError && error.code === 'legacy_completion_not_found',
  );
  const expired = fakeDatabase(protocolSeed({ lifecycle: [
    lifecycleRecord('expired', 'AWAITING_PERSISTENCE', now.toISOString()),
  ] }));
  await assert.rejects(
    executeOperation(expired, 'authorize_legacy_completion', legacyBody('expired'), now),
    (error) => error instanceof ProtocolError && error.code === 'legacy_completion_expired',
  );
});

test('absent lifecycle updates never recreate records and release removes running state', async () => {
  const now = new Date('2029-01-01T00:00:00.000Z');
  const database = fakeDatabase(protocolSeed({ active: ['message-a'], lifecycle: [
    lifecycleRecord('message-a', 'RUNNING', '2029-01-01T00:15:00.000Z'),
  ] }));
  const absentCompletion = await executeOperation(database, 'mark_legacy_inference_completed', legacyBody('absent'), now);
  const absentPersistence = await executeOperation(database, 'acknowledge_legacy_persistence', legacyBody('absent'), now);
  assert.equal(absentCompletion.state, null);
  assert.equal(absentPersistence.state, null);
  assert.equal(database.rows.chat_recovery_protocol_state[0].legacy_task_lifecycle.length, 1);

  const released = await executeOperation(database, 'release_legacy_inference', legacyBody('message-a'), now);
  assert.equal(released.released, true);
  assert.equal(database.rows.chat_recovery_protocol_state[0].legacy_in_flight, 0);
  assert.deepEqual(database.rows.chat_recovery_protocol_state[0].active_legacy_tasks, []);
  assert.deepEqual(database.rows.chat_recovery_protocol_state[0].legacy_task_lifecycle, []);
});

test('legacy lifecycle cleanup prunes all expired states and active running identities', async () => {
  const now = new Date('2029-01-02T00:00:00.000Z');
  const database = fakeDatabase({
    ...protocolSeed({
      active: ['expired-running', 'live-running'],
      lifecycle: [
        lifecycleRecord('expired-running', 'RUNNING', now.toISOString()),
        lifecycleRecord('live-running', 'RUNNING', '2029-01-02T00:01:00.000Z'),
        lifecycleRecord('awaiting', 'AWAITING_PERSISTENCE', now.toISOString()),
        lifecycleRecord('persisted', 'PERSISTED', now.toISOString()),
      ],
    }),
    chat_turn_preflights: [], chat_completion_recovery_jobs: [], chat_inference_outbox: [],
  });
  const result = await executeOperation(database, 'cleanup_expired', { protocol_version: 1 }, now);
  assert.deepEqual({
    expired_legacy_running: result.expired_legacy_running,
    expired_legacy_awaiting_persistence: result.expired_legacy_awaiting_persistence,
    expired_legacy_persisted: result.expired_legacy_persisted,
  }, {
    expired_legacy_running: 1,
    expired_legacy_awaiting_persistence: 1,
    expired_legacy_persisted: 1,
  });
  assert.deepEqual(database.rows.chat_recovery_protocol_state[0].active_legacy_tasks, ['live-running']);
  assert.equal(database.rows.chat_recovery_protocol_state[0].legacy_in_flight, 1);
  assert.deepEqual(database.rows.chat_recovery_protocol_state[0].legacy_task_lifecycle, [
    lifecycleRecord('live-running', 'RUNNING', '2029-01-02T00:01:00.000Z'),
  ]);
});

test('activation prunes expired running identities before enforcing the active drain', async () => {
  const now = new Date('2029-01-01T00:15:00.000Z');
  const database = fakeDatabase(protocolSeed({
    paused: true,
    active: ['expired-running'],
    lifecycle: [lifecycleRecord('expired-running', 'RUNNING', now.toISOString())],
  }));
  const result = await executeOperation(
    database, 'activate_protocol_epoch', { protocol_version: 1, target_epoch: 1 }, now,
  );
  assert.equal(result.activated, true);
  assert.equal(result.legacy_in_flight, 0);
  assert.deepEqual(database.rows.chat_recovery_protocol_state[0].legacy_task_lifecycle, []);
});

test('cutover state reads an initialized valid row without taking the global transaction lock', async () => {
  const database = fakeDatabase(protocolSeed());

  const state = await executeOperation(database, 'get_cutover_state', { protocol_version: 1 });

  assert.equal(state.protocol_epoch, 0);
  assert.equal(database.transactions, 0);
});

test('legacy lifecycle state fails closed on malformed, duplicate, or mismatched records', async () => {
  const corruptStates = [
    protocolSeed({ lifecycle: {} }),
    protocolSeed({ lifecycle: [lifecycleRecord('duplicate', 'PERSISTED', '2029-01-02T00:00:00.000Z'), lifecycleRecord('duplicate', 'PERSISTED', '2029-01-02T00:00:00.000Z')] }),
    { chat_recovery_protocol_state: [{
      id: 'chat-recovery', protocol_epoch: 0, sends_paused: false,
      legacy_in_flight: 2, active_legacy_tasks: ['running'],
      legacy_task_lifecycle: [lifecycleRecord('running', 'RUNNING', '2029-01-02T00:00:00.000Z')],
    }] },
    protocolSeed({ active: ['running'], lifecycle: [lifecycleRecord('other', 'RUNNING', '2029-01-02T00:00:00.000Z')] }),
    protocolSeed({ active: ['running'], lifecycle: [lifecycleRecord('running', 'PERSISTED', '2029-01-02T00:00:00.000Z')] }),
    protocolSeed({ lifecycle: [{ ...lifecycleRecord('extra', 'PERSISTED', '2029-01-02T00:00:00.000Z'), chat_id: 'forbidden' }] }),
  ];
  for (const seed of corruptStates) {
    await assert.rejects(
      executeOperation(fakeDatabase(seed), 'get_cutover_state', { protocol_version: 1 }),
      (error) => error instanceof ProtocolError && error.code === 'cutover_state_corrupt',
    );
  }
});

test('epoch-zero cutover state repairs missing empty legacy task placeholders', async () => {
  for (const placeholder of [null, {}]) {
    const database = fakeDatabase({
      chat_recovery_protocol_state: [{
        id: 'chat-recovery', protocol_epoch: 0, sends_paused: false,
        legacy_in_flight: 0, active_legacy_tasks: placeholder, legacy_task_lifecycle: null,
      }],
    });

    const state = await executeOperation(database, 'get_cutover_state', { protocol_version: 1 });

    assert.equal(state.protocol_epoch, 0);
    assert.deepEqual(database.rows.chat_recovery_protocol_state[0].active_legacy_tasks, []);
    assert.deepEqual(database.rows.chat_recovery_protocol_state[0].legacy_task_lifecycle, []);
  }
});

test('cutover state keeps unsafe missing legacy task lists fail-closed', async () => {
  for (const state of [
    { protocol_epoch: 0, legacy_in_flight: 1 },
    { protocol_epoch: 1, legacy_in_flight: 0 },
  ]) {
    const database = fakeDatabase({
      chat_recovery_protocol_state: [{
        id: 'chat-recovery', sends_paused: false, active_legacy_tasks: null,
        legacy_task_lifecycle: null, ...state,
      }],
    });
    await assert.rejects(
      executeOperation(database, 'get_cutover_state', { protocol_version: 1 }),
      (error) => error instanceof ProtocolError && error.code === 'cutover_state_corrupt',
    );
  }
});

test('pause and activation are atomic and epoch monotonic', async () => {
  const database = fakeDatabase({ chat_recovery_protocol_state: [] });
  await executeOperation(database, 'set_sends_paused', { protocol_version: 1, sends_paused: true });
  await assert.rejects(
    executeOperation(database, 'admit_legacy_inference', { protocol_version: 1, task_identity: 'message-a' }),
    (error) => error instanceof ProtocolError && error.code === 'inference_temporarily_paused',
  );
  const activated = await executeOperation(database, 'activate_protocol_epoch', {
    protocol_version: 1, target_epoch: 1,
  });
  assert.equal(activated.protocol_epoch, 1);
  await assert.rejects(
    executeOperation(database, 'activate_protocol_epoch', { protocol_version: 1, target_epoch: 0 }),
    (error) => error instanceof ProtocolError && error.code === 'protocol_epoch_rollback',
  );
  assert.equal(database.rows.chat_recovery_protocol_state[0].protocol_epoch, 1);
});

test('activation rollback preserves epoch zero when its durable update fails', async () => {
  const database = fakeDatabase({
    chat_recovery_protocol_state: [{
      id: 'chat-recovery', protocol_epoch: 0, sends_paused: true,
      legacy_in_flight: 0, active_legacy_tasks: [], legacy_task_lifecycle: [],
    }],
  }, { operation: 'update', table: 'chat_recovery_protocol_state' });
  await assert.rejects(
    executeOperation(database, 'activate_protocol_epoch', { protocol_version: 1, target_epoch: 1 }),
    /injected update:chat_recovery_protocol_state failure/,
  );
  assert.equal(database.rows.chat_recovery_protocol_state[0].protocol_epoch, 0);
});

test('activation retires epoch-zero output producers idle for a day, never a live one', async () => {
  const now = new Date('2029-01-03T00:00:00Z');
  const hoursAgo = (hours) => new Date(now.getTime() - hours * 60 * 60_000);
  const producer = (id, state, registered, started = null) => ({
    id, state, registered_at: registered, started_at: started,
    expires_at: new Date(registered.getTime() + 7 * 24 * 60 * 60_000), invalidated_at: null,
  });
  const database = fakeDatabase({
    chat_recovery_protocol_state: [{
      id: 'chat-recovery', protocol_epoch: 0, sends_paused: true,
      legacy_in_flight: 0, active_legacy_tasks: [], legacy_task_lifecycle: [],
    }],
    chat_recovery_legacy_output_producers: [
      producer('stale-pending', 'PENDING', hoursAgo(25)),
      producer('stale-running', 'RUNNING', hoursAgo(48), hoursAgo(30)),
      producer('stale-running-unstamped', 'RUNNING', hoursAgo(26)),
      producer('live-running', 'RUNNING', hoursAgo(30), hoursAgo(1)),
      producer('finished', 'COMPLETED', hoursAgo(72), hoursAgo(71)),
    ],
    chat_recovery_legacy_batch_claims: [],
  });
  const states = () => Object.fromEntries(database.rows.chat_recovery_legacy_output_producers
    .map((row) => [row.id, row.state]));
  const activate = () => executeOperation(database, 'activate_protocol_epoch', {
    protocol_version: 1, target_epoch: 1,
  }, now);
  // A producer that started an hour ago is still live: activation keeps waiting
  // and its failed transaction leaves every row untouched.
  await assert.rejects(activate(), (error) => error.code === 'legacy_output_producers_pending');
  assert.equal(database.rows.chat_recovery_protocol_state[0].protocol_epoch, 0);
  assert.equal(states()['live-running'], 'RUNNING');
  database.rows.chat_recovery_legacy_output_producers
    .find((row) => row.id === 'live-running').state = 'COMPLETED';
  assert.equal((await activate()).protocol_epoch, 1);
  assert.deepEqual(states(), {
    'stale-pending': 'INVALIDATED', 'stale-running': 'INVALIDATED',
    'stale-running-unstamped': 'INVALIDATED', 'live-running': 'COMPLETED', finished: 'COMPLETED',
  });
  assert.ok(database.rows.chat_recovery_legacy_output_producers
    .filter((row) => row.state === 'INVALIDATED')
    .every((row) => row.invalidated_at.getTime() === now.getTime()));
});

test('activation retires epoch-zero batch claims idle for a day, never a live one', async () => {
  const now = new Date('2029-01-03T00:00:00Z');
  const hoursAgo = (hours) => new Date(now.getTime() - hours * 60 * 60_000);
  const claim = (id, state, created, claimed = null) => ({
    id, task_identity: `task-${id}`, state, created_at: created, claimed_at: claimed,
    worker_completed: false, persistence_observed: false, invalidated_at: null,
  });
  const database = fakeDatabase({
    chat_recovery_protocol_state: [{
      id: 'chat-recovery', protocol_epoch: 0, sends_paused: true,
      legacy_in_flight: 0, active_legacy_tasks: [], legacy_task_lifecycle: [],
    }],
    chat_recovery_legacy_output_producers: [],
    chat_recovery_legacy_batch_claims: [
      claim('stale-prepared', 'PREPARED', hoursAgo(25)),
      claim('stale-claimed', 'CLAIMED', hoursAgo(48), hoursAgo(30)),
      claim('stale-claimed-unstamped', 'CLAIMED', hoursAgo(26)),
      claim('live-claimed', 'CLAIMED', hoursAgo(30), hoursAgo(1)),
      claim('recent-completed', 'COMPLETED', hoursAgo(2)),
      claim('finished', 'COMPLETED', hoursAgo(72), hoursAgo(71)),
    ],
  });
  const states = () => Object.fromEntries(database.rows.chat_recovery_legacy_batch_claims
    .map((row) => [row.id, row.state]));
  const activate = () => executeOperation(database, 'activate_protocol_epoch', {
    protocol_version: 1, target_epoch: 1,
  }, now);
  // A claim taken an hour ago is still live: activation keeps waiting and the
  // failed transaction leaves every row untouched.
  await assert.rejects(activate(), (error) => error.code === 'legacy_batches_pending');
  assert.equal(database.rows.chat_recovery_protocol_state[0].protocol_epoch, 0);
  assert.equal(states()['stale-prepared'], 'PREPARED');
  assert.equal(states()['live-claimed'], 'CLAIMED');
  database.rows.chat_recovery_legacy_batch_claims
    .find((row) => row.id === 'live-claimed').state = 'COMPLETED';
  assert.equal((await activate()).protocol_epoch, 1);
  assert.deepEqual(states(), {
    'stale-prepared': 'INVALIDATED', 'stale-claimed': 'INVALIDATED',
    'stale-claimed-unstamped': 'INVALIDATED', 'live-claimed': 'COMPLETED',
    'recent-completed': 'COMPLETED', finished: 'COMPLETED',
  });
  assert.ok(database.rows.chat_recovery_legacy_batch_claims
    .filter((row) => row.state === 'INVALIDATED')
    .every((row) => row.invalidated_at.getTime() === now.getTime()));
});

test('activation keeps waiting on an epoch-zero batch claim prepared exactly a day ago', async () => {
  const now = new Date('2029-01-03T00:00:00Z');
  const database = fakeDatabase({
    chat_recovery_protocol_state: [{
      id: 'chat-recovery', protocol_epoch: 0, sends_paused: true,
      legacy_in_flight: 0, active_legacy_tasks: [], legacy_task_lifecycle: [],
    }],
    chat_recovery_legacy_output_producers: [],
    chat_recovery_legacy_batch_claims: [{
      id: 'recent', task_identity: 'task-recent', state: 'PREPARED',
      created_at: new Date('2029-01-02T00:00:00Z'), claimed_at: null, invalidated_at: null,
    }],
  });
  await assert.rejects(executeOperation(database, 'activate_protocol_epoch', {
    protocol_version: 1, target_epoch: 1,
  }, now), (error) => error.code === 'legacy_batches_pending');
  assert.equal(database.rows.chat_recovery_legacy_batch_claims[0].state, 'PREPARED');
});

test('activation never retires an epoch-zero producer while sends are still open', async () => {
  const now = new Date('2029-01-03T00:00:00Z');
  const database = fakeDatabase({
    chat_recovery_protocol_state: [{
      id: 'chat-recovery', protocol_epoch: 0, sends_paused: false,
      legacy_in_flight: 0, active_legacy_tasks: [], legacy_task_lifecycle: [],
    }],
    chat_recovery_legacy_output_producers: [{
      id: 'stale-pending', state: 'PENDING', registered_at: new Date('2029-01-01T00:00:00Z'),
      started_at: null, invalidated_at: null,
    }],
  });
  await assert.rejects(executeOperation(database, 'activate_protocol_epoch', {
    protocol_version: 1, target_epoch: 1,
  }, now), (error) => error.code === 'sends_not_paused');
  assert.equal(database.rows.chat_recovery_legacy_output_producers[0].state, 'PENDING');
});

test('available-job projection never discloses sealed payload or lease secrets', () => {
  const projected = testing.availableJobMetadata({
    id: '018f7777-7777-7777-8777-777777777777',
    chat_id: '018f4444-4444-7444-8444-444444444444',
    turn_id: '018f5555-5555-7555-8555-555555555555',
    inference_task_id: TASK_ID,
    assistant_message_id: 'assistant-message-1',
    chat_key_version: 1,
    state: 'AVAILABLE',
    sealed_payload: 'must-not-be-returned',
    sealed_payload_digest: 'must-not-be-returned',
    lease_token_digest: 'must-not-be-returned',
    lease_holder_hash: 'must-not-be-returned',
    lease_expires_at: '2030-01-01T00:00:00.000Z',
  });

  assert.deepEqual(projected, {
    job_id: '018f7777-7777-7777-8777-777777777777',
    chat_id: '018f4444-4444-7444-8444-444444444444',
    turn_id: '018f5555-5555-7555-8555-555555555555',
    inference_task_id: TASK_ID,
    assistant_message_id: 'assistant-message-1',
    chat_key_version: 1,
    state: 'AVAILABLE',
  });
  assert.equal('sealed_payload' in projected, false);
  assert.equal('lease_token_digest' in projected, false);
  assert.equal('lease_holder_hash' in projected, false);
  assert.equal('lease_expires_at' in projected, false);
});

test('claim_inference atomically claims once and suppresses duplicate delivery', async () => {
  const database = fakeDatabase({
    chat_turn_preflights: [{
      id: '018f1111-1111-7111-8111-111111111111',
      inference_task_id: TASK_ID,
      state: 'ENQUEUED',
      expires_at: '2030-01-01T00:00:00.000Z',
      hashed_user_id: 'a'.repeat(64),
      chat_id: '018f4444-4444-7444-8444-444444444444',
      turn_id: '018f5555-5555-7555-8555-555555555555',
      billing_identity: '018f6666-6666-7666-8666-666666666666',
      outbox_id: OUTBOX_ID,
    }],
    chat_inference_outbox: [{ id: OUTBOX_ID, preflight_id: PREFLIGHT_ID,
      inference_task_id: TASK_ID, state: 'PENDING' }],
  });
  const body = { protocol_version: 1, inference_task_id: TASK_ID };

  const claimed = await executeOperation(database, 'claim_inference', body, new Date('2029-01-01T00:00:00.000Z'));
  const duplicate = await executeOperation(database, 'claim_inference', body, new Date('2029-01-01T00:00:01.000Z'));

  assert.equal(database.transactions, 2);
  assert.equal(claimed.claimed, true);
  assert.equal(duplicate.claimed, false);
  assert.equal(duplicate.state, 'RUNNING');
});

test('direct inference claim checks the immutable turn tuple before changing outbox state', async () => {
  const chatId = '018f4444-4444-7444-8444-444444444444';
  const database = fakeDatabase({
    chat_turn_preflights: [{
      id: PREFLIGHT_ID, inference_task_id: TASK_ID, state: 'ENQUEUED',
      expires_at: '2030-01-01T00:00:00.000Z', hashed_user_id: OWNER,
      chat_id: chatId, turn_id: TURN_ID, outbox_id: OUTBOX_ID,
    }],
    chat_inference_outbox: [{
      id: OUTBOX_ID, preflight_id: PREFLIGHT_ID, inference_task_id: TASK_ID,
      hashed_user_id: OWNER, chat_id: chatId, turn_id: TURN_ID, state: 'PENDING',
    }],
  });
  const now = new Date('2029-01-01T00:00:00.000Z');
  const body = {
    protocol_version: 1, inference_task_id: TASK_ID,
    expected_preflight_id: PREFLIGHT_ID, expected_chat_id: chatId, expected_owner_hash: OWNER,
    expected_turn_id: TURN_ID, expected_outbox_id: OUTBOX_ID,
  };
  await assert.rejects(executeOperation(database, 'claim_inference', {
    ...body, expected_outbox_id: chatId,
  }, now), /inference_claim_scope_mismatch/);
  await assert.rejects(executeOperation(database, 'claim_inference', {
    protocol_version: 1, inference_task_id: TASK_ID, expected_outbox_id: OUTBOX_ID,
  }, now), /invalid_preflight_id/);
  assert.equal(database.rows.chat_turn_preflights[0].state, 'ENQUEUED');
  assert.equal(database.rows.chat_inference_outbox[0].state, 'PENDING');
  assert.equal((await executeOperation(database, 'claim_inference', body, now)).claimed, true);
  assert.equal((await executeOperation(database, 'claim_inference', {
    protocol_version: 1, inference_task_id: TASK_ID,
  }, now)).claimed, false);
});

test('same-turn skill pause authorizes one bounded successor delivery', async () => {
  const secondDelivery = '018f8888-8888-7888-8888-888888888888';
  const database = fakeDatabase({ chat_turn_preflights: [{
    id: PREFLIGHT_ID, inference_task_id: TASK_ID, state: 'RUNNING',
    turn_id: TURN_ID,
    async_current_delivery_task_id: TASK_ID,
    expires_at: '2030-01-01T00:00:00.000Z',
  }] });
  const now = new Date('2029-01-01T00:00:00.000Z');
  const pause = { protocol_version: 1, inference_task_id: TASK_ID,
    delivery_task_id: TASK_ID, step_id: `${TASK_ID}:0`, deadline_seconds: 180 };
  assert.equal((await executeOperation(database, 'pause_inference_for_skill', pause, now)).paused, true);
  assert.equal((await executeOperation(database, 'mark_inference_failed', {
    protocol_version: 1, inference_task_id: TASK_ID, delivery_task_id: TASK_ID,
    failure_category: 'runtime_error',
  }, now)).state, 'DELIVERY_MISMATCH');
  assert.equal(database.rows.chat_turn_preflights[0].state, 'RUNNING');
  assert.equal((await executeOperation(database, 'pause_inference_for_skill', pause, now)).paused, true);
  await assert.rejects(() => executeOperation(database, 'pause_inference_for_skill',
    { ...pause, delivery_task_id: secondDelivery }, now));
  const resume = { protocol_version: 1, inference_task_id: TASK_ID,
    delivery_task_id: secondDelivery, step_id: `${TASK_ID}:0` };
  assert.equal((await executeOperation(database, 'resume_inference_for_skill', resume, now)).claimed, true);
  assert.equal((await executeOperation(database, 'mark_inference_failed', {
    protocol_version: 1, inference_task_id: TASK_ID, delivery_task_id: TASK_ID,
    failure_category: 'runtime_error',
  }, now)).state, 'DELIVERY_MISMATCH');
  assert.equal(database.rows.chat_turn_preflights[0].state, 'RUNNING');
  assert.equal((await executeOperation(database, 'mark_inference_failed', {
    protocol_version: 1, inference_task_id: TASK_ID, turn_id: TURN_ID,
    failure_category: 'user_cancelled',
  }, now)).failed, true);
  assert.equal(database.rows.chat_turn_preflights[0].state, 'FAILED');
  assert.equal((await executeOperation(database, 'resume_inference_for_skill', resume, now)).claimed, false);
  assert.equal(database.rows.chat_turn_preflights[0].async_current_delivery_task_id, secondDelivery);
  assert.equal(database.rows.chat_turn_preflights[0].state, 'FAILED');
});

test('Project callback handoff permits nested Code Run pause only for the claimed delivery', async () => {
  const callback = '018f8888-8888-7888-8888-888888888888';
  const nested = '018f9999-9999-7999-8999-999999999999';
  const database = fakeDatabase({ chat_turn_preflights: [{
    id: PREFLIGHT_ID, inference_task_id: TASK_ID, state: 'RUNNING', turn_id: TURN_ID,
    async_current_delivery_task_id: TASK_ID,
  }] });
  const now = new Date('2029-01-01T00:00:00.000Z');
  const pause = { protocol_version: 1, inference_task_id: TASK_ID,
    delivery_task_id: TASK_ID, step_id: 'async:project-catalog', deadline_seconds: 300 };
  assert.equal((await executeOperation(database, 'pause_inference_for_skill', pause, now)).paused, true);
  const resume = { protocol_version: 1, inference_task_id: TASK_ID,
    delivery_task_id: callback, step_id: pause.step_id };
  assert.equal((await executeOperation(database, 'resume_inference_for_skill', resume, now)).claimed, true);
  assert.equal((await executeOperation(database, 'resume_inference_for_skill', resume, now)).claimed, false);
  const codePause = { ...pause, delivery_task_id: callback, step_id: 'nested-code-run' };
  assert.equal((await executeOperation(database, 'pause_inference_for_skill', codePause, now)).paused, true);
  for (const wrongDelivery of [TASK_ID, nested]) {
    await assert.rejects(() => executeOperation(database, 'pause_inference_for_skill',
      { ...codePause, delivery_task_id: wrongDelivery }, now),
    error => error.code === 'inference_delivery_mismatch');
  }
  assert.equal((await executeOperation(database, 'resume_inference_for_skill',
    { ...resume, delivery_task_id: nested, step_id: 'forged-step' }, now)).claimed, false);
  assert.equal(database.rows.chat_turn_preflights[0].async_current_delivery_task_id, callback);
  assert.equal((await executeOperation(database, 'resume_inference_for_skill',
    { ...resume, delivery_task_id: nested, step_id: codePause.step_id }, now)).claimed, true);
  assert.equal(database.rows.chat_turn_preflights[0].async_current_delivery_task_id, nested);
});

test('same-turn skill resume expires and cannot claim a cancelled inference', async () => {
  const database = fakeDatabase({ chat_turn_preflights: [{
    id: PREFLIGHT_ID, inference_task_id: TASK_ID, state: 'RUNNING',
    async_current_delivery_task_id: TASK_ID,
  }] });
  const now = new Date('2029-01-01T00:00:00.000Z');
  const stepId = `${TASK_ID}:0`;
  await executeOperation(database, 'pause_inference_for_skill', {
    protocol_version: 1, inference_task_id: TASK_ID, delivery_task_id: TASK_ID,
    step_id: stepId, deadline_seconds: 30,
  }, now);
  const resume = { protocol_version: 1, inference_task_id: TASK_ID,
    delivery_task_id: '018f8888-8888-7888-8888-888888888888', step_id: stepId };
  assert.equal((await executeOperation(database, 'resume_inference_for_skill', resume,
    new Date(now.getTime() + 31_000))).state, 'EXPIRED');
  const cancelled = await executeOperation(database, 'mark_inference_failed', {
    protocol_version: 1, inference_task_id: TASK_ID, step_id: stepId,
    failure_category: 'user_cancelled',
  }, now);
  assert.equal(cancelled.failed, true);
  assert.equal(database.rows.chat_turn_preflights[0].state, 'FAILED');
  assert.equal((await executeOperation(database, 'resume_inference_for_skill', resume, now)).claimed, false);
});

test('claim_inference returns the durable failure category for cancellation-safe classification', async () => {
  const cancelled = fakeDatabase({
    chat_turn_preflights: [{
      id: PREFLIGHT_ID, inference_task_id: TASK_ID, state: 'FAILED', failure_category: 'user_cancelled',
    }],
  });
  const cancelledResult = await executeOperation(cancelled, 'claim_inference', {
    protocol_version: 1, inference_task_id: TASK_ID,
  });
  assert.deepEqual(cancelledResult, {
    inference_task_id: TASK_ID, claimed: false, state: 'FAILED', failure_category: 'user_cancelled',
  });

  const expired = fakeDatabase({
    chat_turn_preflights: [{
      id: PREFLIGHT_ID, inference_task_id: TASK_ID, state: 'ENQUEUED', outbox_id: OUTBOX_ID,
      expires_at: new Date('2029-01-01T00:00:00Z'),
    }],
    chat_inference_outbox: [{ id: OUTBOX_ID, preflight_id: PREFLIGHT_ID,
      inference_task_id: TASK_ID, state: 'PENDING' }],
  });
  const expiredResult = await executeOperation(expired, 'claim_inference', {
    protocol_version: 1, inference_task_id: TASK_ID,
  }, new Date('2029-01-01T00:00:01Z'));
  assert.deepEqual(expiredResult, {
    inference_task_id: TASK_ID, claimed: false, state: 'FAILED', failure_category: 'claim_expired',
  });
});

test('outbox dispatch and worker failure transitions are idempotent and sanitized', async () => {
  const database = fakeDatabase({
    chat_turn_preflights: [{
      id: '018f1111-1111-7111-8111-111111111111',
      inference_task_id: TASK_ID,
      state: 'RUNNING',
      outbox_id: OUTBOX_ID,
    }],
    chat_inference_outbox: [{
      id: OUTBOX_ID,
      inference_task_id: TASK_ID,
      state: 'PENDING',
      attempts: 0,
    }],
    chat_completion_recovery_jobs: [],
  });
  const dispatched = await executeOperation(database, 'mark_outbox_dispatched', {
    protocol_version: 1,
    outbox_id: OUTBOX_ID,
    inference_task_id: TASK_ID,
  });
  const failed = await executeOperation(database, 'mark_inference_failed', {
    protocol_version: 1,
    inference_task_id: TASK_ID,
    failure_category: 'provider_timeout',
  });
  const duplicate = await executeOperation(database, 'mark_inference_failed', {
    protocol_version: 1,
    inference_task_id: TASK_ID,
    failure_category: 'provider_timeout',
  });

  assert.equal(dispatched.dispatched, true);
  assert.equal(failed.failed, true);
  assert.equal(duplicate.failed, false);
  assert.equal(database.rows.chat_turn_preflights[0].state, 'FAILED');
  assert.ok(database.rows.chat_turn_preflights[0].failure_alert_pending_at instanceof Date);
  assert.equal(database.rows.chat_inference_outbox[0].state, 'FAILED');
  await assert.rejects(
    executeOperation(database, 'mark_inference_failed', {
      protocol_version: 1,
      inference_task_id: TASK_ID,
      failure_category: 'contains plaintext spaces',
    }),
    (error) => error instanceof ProtocolError && error.code === 'invalid_failure_category',
  );
});

test('new failure transitions mark unknown technical failures pending but exclude expected cancellation', async () => {
  const failedDatabase = (taskId) => fakeDatabase({
    chat_turn_preflights: [{
      id: PREFLIGHT_ID, inference_task_id: taskId, state: 'RUNNING', outbox_id: OUTBOX_ID,
      chat_id: CHAT_ID, user_message_id: 'user-message-1',
    }],
    chat_inference_outbox: [{ id: OUTBOX_ID, inference_task_id: taskId, state: 'DISPATCHED' }],
    chat_completion_recovery_jobs: [],
  });
  const technical = failedDatabase(TASK_ID);
  await executeOperation(technical, 'mark_inference_failed', {
    protocol_version: 1, inference_task_id: TASK_ID, failure_category: 'future_transport_error',
  });
  assert.ok(technical.rows.chat_turn_preflights[0].failure_alert_pending_at instanceof Date);
  assert.deepEqual(
    (await executeOperation(technical, 'cleanup_expired', {
      protocol_version: 1, failure_alerts_enabled: true,
    })).failure_alert_candidates.map((candidate) => candidate.failure_category),
    ['future_transport_error'],
  );

  const cancelled = failedDatabase(TASK_ID);
  await executeOperation(cancelled, 'mark_inference_failed', {
    protocol_version: 1, inference_task_id: TASK_ID, failure_category: 'user_cancelled',
  });
  assert.equal(cancelled.rows.chat_turn_preflights[0].failure_alert_pending_at, null);
  assert.deepEqual(
    (await executeOperation(cancelled, 'cleanup_expired', {
      protocol_version: 1, failure_alerts_enabled: true,
    })).failure_alert_candidates,
    [],
  );
});

test('dispatch failure before worker claim marks enqueued inference failed', async () => {
  const database = fakeDatabase({
    chat_turn_preflights: [{
      id: '018f1111-1111-7111-8111-111111111111',
      inference_task_id: TASK_ID,
      state: 'ENQUEUED',
      outbox_id: OUTBOX_ID,
    }],
    chat_inference_outbox: [{
      id: OUTBOX_ID,
      inference_task_id: TASK_ID,
      state: 'PENDING',
      attempts: 0,
    }],
    chat_completion_recovery_jobs: [],
  });

  const failed = await executeOperation(database, 'mark_inference_failed', {
    protocol_version: 1,
    inference_task_id: TASK_ID,
    failure_category: 'dispatch_failed',
  });

  assert.deepEqual(failed, { inference_task_id: TASK_ID, failed: true, state: 'FAILED' });
  assert.equal(database.rows.chat_turn_preflights[0].state, 'FAILED');
  assert.equal(database.rows.chat_inference_outbox[0].state, 'FAILED');
  assert.equal(database.rows.chat_inference_outbox[0].last_error_category, 'dispatch_failed');
});

test('worker failure after sealed job is treated as stale and idempotent', async () => {
  const database = fakeDatabase({
    chat_turn_preflights: [{
      id: PREFLIGHT_ID,
      inference_task_id: TASK_ID,
      state: 'RUNNING',
      outbox_id: OUTBOX_ID,
    }],
    chat_inference_outbox: [{
      id: OUTBOX_ID,
      inference_task_id: TASK_ID,
      state: 'DISPATCHED',
      attempts: 1,
    }],
    chat_completion_recovery_jobs: [{
      id: JOB_ID,
      inference_task_id: TASK_ID,
      state: 'AVAILABLE',
    }],
  });

  const result = await executeOperation(database, 'mark_inference_failed', {
    protocol_version: 1,
    inference_task_id: TASK_ID,
    failure_category: 'runtime_error',
  });

  assert.deepEqual(result, {
    inference_task_id: TASK_ID,
    failed: false,
    state: 'RUNNING',
    sealed_job_id: JOB_ID,
  });
  assert.equal(database.rows.chat_turn_preflights[0].state, 'FAILED');
  assert.equal(database.rows.chat_inference_outbox[0].state, 'DISPATCHED');
});

// contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted,chats.message.identity-idempotent
test('prepare_preflight atomically writes chat, user message, and preflight', async () => {
  const database = fakeDatabase({ chats: [], messages: [], chat_turn_preflights: [] });
  const result = await executeOperation(database, 'prepare_preflight', prepareBody(), new Date('2029-01-01T00:00:00Z'));

  assert.equal(result.state, 'PREPARED');
  assert.equal(result.committed_messages_v, 1);
  assert.equal(database.rows.chats.length, 1);
  assert.equal(database.rows.chats[0].messages_v, 1);
  assert.equal(database.rows.chats[0].is_private, true);
  assert.equal(database.rows.messages.length, 1);
  assert.equal(database.rows.messages[0].client_message_id, 'user-message-1');
  assert.equal(database.rows.chat_turn_preflights.length, 1);
  assert.equal(database.rows.chat_turn_preflights[0].state, 'PREPARED');
});

// contract-test: supporting surface=rest_api assertions=teams.workspace.surface-parity,chats.persistence.client-encrypted
test('prepare_preflight creates team chat wrapper for new team chats', async () => {
  const database = fakeDatabase({ chats: [], messages: [], chat_turn_preflights: [], chat_key_wrappers: [],
    chat_inference_outbox: [],
    teams: [{ hashed_team_id: TEAM_HASH, status: 'active' }],
    team_memberships: [{ hashed_team_id: TEAM_HASH, hashed_user_id: OWNER, status: 'active', role: 'member' }],
  });
  const result = await executeOperation(
    database,
    'prepare_preflight',
    prepareBody({ hashed_team_id: TEAM_HASH }),
    new Date('2029-01-01T00:00:00Z'),
  );

  assert.equal(result.state, 'PREPARED');
  assert.equal(database.rows.chats[0].hashed_team_id, TEAM_HASH);
  assert.equal(database.rows.chat_key_wrappers.length, 1);
  assert.deepEqual(
    Object.fromEntries(
      Object.entries(database.rows.chat_key_wrappers[0])
        .filter(([key]) => key !== 'id'),
    ),
    {
      hashed_chat_id: testing.digest(CHAT_ID),
      hashed_team_id: TEAM_HASH,
      key_type: 'team',
      team_key_epoch: 1,
      encrypted_chat_key: 'wrapped-key-1',
      wrapper_version: 1,
      created_at: 1861920000,
    },
  );
  database.rows.team_memberships[0].status = 'removed';
  await assert.rejects(executeOperation(database, 'prepare_preflight',
    prepareBody({ hashed_team_id: TEAM_HASH }), new Date('2029-01-01T00:00:01Z')),
  /chat_not_found/);
  await assert.rejects(executeOperation(database, 'enqueue_inference', {
    protocol_version: 1, preflight_id: result.preflight_id, hashed_user_id: OWNER,
    device_hash: 'device-a', inference_commitment: COMMITMENT,
    inference_task_id: TASK_ID, billing_identity: BILLING_ID, outbox_id: OUTBOX_ID,
  }, new Date('2029-01-01T00:00:02Z')), /chat_not_found/);
  assert.equal(database.rows.chat_inference_outbox.length, 0);
});

// contract-test: direct surface=rest_api assertions=teams.direct-chat.participant-isolation,chats.persistence.client-encrypted
test('direct-chat preflight permits active participants including viewers, never a Team owner outsider', async () => {
  const peer = 'd'.repeat(64);
  const outsider = 'e'.repeat(64);
  const ownerEnvelope = `OMDM1.${'a'.repeat(40)}`;
  const peerEnvelope = `OMDM1.${'b'.repeat(40)}`;
  const directChat = {
    id: CHAT_ID, hashed_user_id: OWNER, hashed_team_id: TEAM_HASH,
    chat_visibility: 'direct', participant_user_hashes: JSON.stringify([OWNER, peer]),
    participant_key_envelopes: JSON.stringify({
      [OWNER]: { key_id: 'key-owner', encrypted_chat_key: ownerEnvelope },
      [peer]: { key_id: 'key-peer', encrypted_chat_key: peerEnvelope },
    }),
    encrypted_chat_key: null, messages_v: 0, title_v: 0, metadata_v: 0,
  };
  const seed = (actor, role, status = 'active', chat = directChat) => fakeDatabase({
    chats: [chat], messages: [], chat_turn_preflights: [], chat_inference_outbox: [],
    teams: [{ hashed_team_id: TEAM_HASH, status: 'active' }],
    team_memberships: [{ hashed_team_id: TEAM_HASH, hashed_user_id: actor, status, role }],
  });
  const body = (actor, envelope) => prepareBody({
    hashed_user_id: actor, hashed_team_id: TEAM_HASH, wrapped_chat_key: envelope,
    encrypted_chat_metadata: undefined,
    encrypted_user_message: { ...userMessage(), hashed_user_id: actor },
  });

  for (const [actor, role, envelope] of [[OWNER, 'member', ownerEnvelope], [peer, 'viewer', peerEnvelope]]) {
    const database = seed(actor, role);
    const result = await executeOperation(database, 'prepare_preflight', body(actor, envelope));
    assert.equal(result.state, 'PREPARED');
    assert.equal(database.rows.messages.length, 1);
    assert.equal(database.rows.chats[0].encrypted_chat_key, null);
    assert.equal(database.rows.chat_key_wrappers?.length ?? 0, 0);
  }
  for (const [actor, role, status, envelope] of [
    [outsider, 'owner', 'active', ownerEnvelope],
    [peer, 'viewer', 'removed', peerEnvelope],
  ]) {
    const database = seed(actor, role, status);
    await assert.rejects(executeOperation(database, 'prepare_preflight', body(actor, envelope)), /chat_not_found/);
    assert.equal(database.rows.messages.length, 0);
  }
  await assert.rejects(executeOperation(seed(OWNER, 'member'), 'prepare_preflight', body(OWNER, peerEnvelope)),
    /immutable_chat_key_mismatch/);
  await assert.rejects(executeOperation(seed(OWNER, 'member', 'active', {
    ...directChat, chat_visibility: null,
  }), 'prepare_preflight', body(OWNER, ownerEnvelope)), /chat_not_found/);

  const deleting = seed(OWNER, 'admin');
  await assert.rejects(executeOperation(deleting, 'invalidate_deletion', {
    protocol_version: 1, hashed_user_id: OWNER, scope: 'chat', chat_id: CHAT_ID,
  }), /chat_not_found/);
  assert.equal(deleting.rows.chat_recovery_chat_deletion_fences?.length ?? 0, 0);

  const fenced = seed(outsider, 'owner');
  fenced.rows.chat_recovery_chat_deletion_fences = [{
    id: CHAT_ID, chat_id: CHAT_ID, hashed_team_id: TEAM_HASH, hashed_user_id: OWNER,
  }];
  assert.deepEqual(await executeOperation(fenced, 'lookup_chat_deletion_fences', {
    protocol_version: 1, hashed_user_id: outsider, chat_ids: [CHAT_ID],
  }), { fenced_chat_ids: [] });
  fenced.rows.chats = [];
  assert.deepEqual(await executeOperation(fenced, 'lookup_chat_deletion_fences', {
    protocol_version: 1, hashed_user_id: outsider, chat_ids: [CHAT_ID],
  }), { fenced_chat_ids: [] });
});

// contract-test: supporting surface=rest_api assertions=teams.workspace.surface-parity,chats.persistence.client-encrypted
test('prepare_preflight rolls back team chat when team wrapper insert fails', async () => {
  const seed = { chats: [], messages: [], chat_turn_preflights: [], chat_key_wrappers: [],
    teams: [{ hashed_team_id: TEAM_HASH, status: 'active' }],
    team_memberships: [{ hashed_team_id: TEAM_HASH, hashed_user_id: OWNER, status: 'active', role: 'member' }],
  };
  const database = fakeDatabase(
    seed,
    { operation: 'insert', table: 'chat_key_wrappers' },
  );

  await assert.rejects(
    executeOperation(database, 'prepare_preflight', prepareBody({ hashed_team_id: TEAM_HASH }), new Date('2029-01-01T00:00:00Z')),
    /injected insert:chat_key_wrappers failure/,
  );
  assert.deepEqual(database.rows, seed);
});

// contract-test: direct surface=rest_api assertions=teams.chat.encrypted-until-invoked,chats.message.identity-idempotent
test('ordinary Team relay proof binds preflight, sender, team, message, and ciphertext', async () => {
  const database = fakeDatabase({
    chats: [], messages: [], chat_turn_preflights: [], chat_key_wrappers: [],
    teams: [{ hashed_team_id: TEAM_HASH, status: 'active' }],
    team_memberships: [{ hashed_team_id: TEAM_HASH, hashed_user_id: OWNER, status: 'active', role: 'member' }],
    ...protocolSeed(),
  });
  const prepared = await executeOperation(database, 'prepare_preflight',
    prepareBody({ hashed_team_id: TEAM_HASH }), new Date('2029-01-01T00:00:00Z'));
  const proof = {
    protocol_version: 1, preflight_id: prepared.preflight_id,
    hashed_user_id: OWNER, hashed_team_id: TEAM_HASH, chat_id: CHAT_ID,
    user_message_id: 'user-message-1', encrypted_content_digest: testing.digest('encrypted-user'),
  };
  assert.deepEqual(await executeOperation(database, 'verify_committed_team_message', proof), { committed: true });
  assert.deepEqual(await executeOperation(database, 'verify_committed_team_message', proof), { committed: true });
  for (const [field, value] of [
    ['preflight_id', JOB_ID], ['hashed_user_id', 'd'.repeat(64)],
    ['hashed_team_id', 'd'.repeat(64)], ['chat_id', JOB_ID],
    ['user_message_id', 'different-message'], ['encrypted_content_digest', 'd'.repeat(64)],
  ]) {
    await assert.rejects(
      executeOperation(database, 'verify_committed_team_message', { ...proof, [field]: value }),
      (error) => error instanceof ProtocolError && [
        'preflight_not_found', 'chat_not_found', 'message_identity_mismatch',
      ].includes(error.code),
    );
  }
  database.rows.chat_recovery_protocol_state[0].sends_paused = true;
  await assert.rejects(
    executeOperation(database, 'verify_committed_team_message', proof),
    (error) => error instanceof ProtocolError && error.code === 'inference_temporarily_paused',
  );
});

// contract-test: direct surface=rest_api assertions=teams.chat.encrypted-until-invoked,chats.message.identity-idempotent
test('lost ordinary Team ACK replays one committed turn and rejects changed ciphertext', async () => {
  const database = fakeDatabase({
    chats: [], messages: [], chat_turn_preflights: [], chat_key_wrappers: [],
    teams: [{ hashed_team_id: TEAM_HASH, status: 'active' }],
    team_memberships: [{ hashed_team_id: TEAM_HASH, hashed_user_id: OWNER, status: 'active', role: 'member' }],
    ...protocolSeed(),
  });
  const original = prepareBody({ hashed_team_id: TEAM_HASH });
  const first = await executeOperation(database, 'prepare_preflight', original);
  const retry = await executeOperation(database, 'prepare_preflight', structuredClone(original));
  assert.deepEqual(retry, first);
  assert.equal(database.rows.chats.length, 1);
  assert.equal(database.rows.messages.length, 1);
  assert.equal(database.rows.chat_turn_preflights.length, 1);
  assert.equal(database.rows.chat_key_wrappers.length, 1);
  await assert.rejects(
    executeOperation(database, 'prepare_preflight', prepareBody({
      hashed_team_id: TEAM_HASH,
      encrypted_user_message: { ...userMessage(), encrypted_content: 'different-ciphertext' },
    })),
    (error) => error instanceof ProtocolError && error.code === 'preflight_mismatch',
  );
  assert.equal(database.rows.messages.length, 1);
});

// contract-test: direct surface=rest_api assertions=teams.chat.encrypted-until-invoked
test('failed Team preflight cannot authorize a relay', async () => {
  const database = fakeDatabase({
    chats: [], messages: [], chat_turn_preflights: [], chat_key_wrappers: [],
    teams: [{ hashed_team_id: TEAM_HASH, status: 'active' }],
    team_memberships: [{ hashed_team_id: TEAM_HASH, hashed_user_id: OWNER, status: 'active', role: 'member' }],
    ...protocolSeed(),
  }, { operation: 'insert', table: 'chat_key_wrappers' });
  await assert.rejects(
    executeOperation(database, 'prepare_preflight', prepareBody({ hashed_team_id: TEAM_HASH })),
    /injected insert:chat_key_wrappers failure/,
  );
  await assert.rejects(
    executeOperation(database, 'verify_committed_team_message', {
      protocol_version: 1, preflight_id: PREFLIGHT_ID, hashed_user_id: OWNER,
      hashed_team_id: TEAM_HASH, chat_id: CHAT_ID, user_message_id: 'user-message-1',
      encrypted_content_digest: testing.digest('encrypted-user'),
    }),
    (error) => error instanceof ProtocolError && error.code === 'preflight_not_found',
  );
});

// contract-test: supporting surface=rest_api assertions=teams.chat.encrypted-until-invoked
test('paused sends cannot commit an ordinary Team preflight', async () => {
  const database = fakeDatabase({
    chats: [], messages: [], chat_turn_preflights: [], chat_key_wrappers: [],
    teams: [{ hashed_team_id: TEAM_HASH, status: 'active' }],
    team_memberships: [{ hashed_team_id: TEAM_HASH, hashed_user_id: OWNER, status: 'active', role: 'member' }],
    ...protocolSeed({ paused: true }),
  });
  await assert.rejects(
    executeOperation(database, 'prepare_preflight', prepareBody({ hashed_team_id: TEAM_HASH })),
    (error) => error instanceof ProtocolError && error.code === 'inference_temporarily_paused',
  );
  assert.equal(database.rows.messages.length, 0);
  assert.equal(database.rows.chats.length, 0);
});

// contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted,chats.message.identity-idempotent
test('prepare_preflight rolls back all writes when the final preflight insert fails', async () => {
  const database = fakeDatabase(
    { chats: [], messages: [], chat_turn_preflights: [] },
    { operation: 'insert', table: 'chat_turn_preflights' },
  );

  await assert.rejects(
    executeOperation(database, 'prepare_preflight', prepareBody(), new Date('2029-01-01T00:00:00Z')),
    /injected insert:chat_turn_preflights failure/,
  );
  assert.deepEqual(database.rows, { chats: [], messages: [], chat_turn_preflights: [] });
});

// contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted,chats.message.identity-idempotent
test('prepare_preflight accepts matching metadata for an existing empty draft shell', async () => {
  const metadata = prepareBody().encrypted_chat_metadata;
  const database = fakeDatabase({
    chats: [{
      id: CHAT_ID,
      hashed_user_id: OWNER,
      ...metadata,
      messages_v: 0,
      title_v: 0,
      metadata_v: 0,
      last_message_timestamp: null,
    }],
    messages: [],
    chat_turn_preflights: [],
  });

  const result = await executeOperation(database, 'prepare_preflight', prepareBody(), new Date('2029-01-01T00:00:00Z'));

  assert.equal(result.state, 'PREPARED');
  assert.equal(result.committed_messages_v, 1);
  assert.equal(database.rows.chats.length, 1);
  assert.equal(database.rows.chats[0].messages_v, 1);
  assert.equal(database.rows.messages.length, 1);
  assert.equal(database.rows.chat_turn_preflights.length, 1);
});

// contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted,chats.message.identity-idempotent
test('prepare_preflight completes a key-only empty shell but rejects conflicting encrypted metadata', async () => {
  const metadata = prepareBody().encrypted_chat_metadata;
  const shell = {
    id: CHAT_ID,
    hashed_user_id: OWNER,
    encrypted_chat_key: metadata.encrypted_chat_key,
    created_at: metadata.created_at,
    updated_at: metadata.updated_at,
    messages_v: 0,
    title_v: 0,
    metadata_v: 0,
    last_message_timestamp: null,
  };
  const database = fakeDatabase({ chats: [shell], messages: [], chat_turn_preflights: [] });

  const result = await executeOperation(database, 'prepare_preflight', prepareBody(), new Date('2029-01-01T00:00:00Z'));

  assert.equal(result.state, 'PREPARED');
  assert.equal(database.rows.chats[0].encrypted_title, metadata.encrypted_title);
  assert.equal(database.rows.chats[0].messages_v, 1);

  const conflicting = fakeDatabase({
    chats: [{ ...shell, encrypted_title: 'different-encrypted-title' }],
    messages: [],
    chat_turn_preflights: [],
  });
  await assert.rejects(
    executeOperation(conflicting, 'prepare_preflight', prepareBody(), new Date('2029-01-01T00:00:00Z')),
    (error) => error instanceof ProtocolError && error.code === 'existing_chat_metadata_forbidden',
  );
});

// TASK-6166: a call's own "started" system message must not make the key shell look like a real chat.
// contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted,chats.message.identity-idempotent
test('prepare_preflight completes a voice-call shell whose only message is the call-started lifecycle message', async () => {
  const metadata = prepareBody().encrypted_chat_metadata;
  const lifecycleId = `00000000-voice-call-${'a'.repeat(32)}-started`;
  const shell = {
    id: CHAT_ID, hashed_user_id: OWNER, encrypted_chat_key: metadata.encrypted_chat_key,
    created_at: metadata.created_at, updated_at: metadata.updated_at,
    messages_v: 1, title_v: 0, metadata_v: 0, last_message_timestamp: 100,
  };
  const lifecycle = { ...userMessage(lifecycleId), client_message_id: lifecycleId, role: 'system', chat_id: CHAT_ID };
  const database = fakeDatabase({ chats: [shell], messages: [lifecycle], chat_turn_preflights: [] });
  const result = await executeOperation(database, 'prepare_preflight', prepareBody({ expected_messages_v: 1 }),
    new Date('2029-01-01T00:00:00Z'));
  assert.equal(result.state, 'PREPARED');
  assert.equal(database.rows.chats[0].encrypted_title, metadata.encrypted_title);
  assert.equal(database.rows.chats[0].messages_v, 2);
});

// contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted,chats.message.identity-idempotent
test('prepare_preflight rejects metadata for an existing non-empty chat', async () => {
  const metadata = prepareBody().encrypted_chat_metadata;
  const database = fakeDatabase({
    chats: [{
      id: CHAT_ID,
      hashed_user_id: OWNER,
      ...metadata,
      messages_v: 1,
      title_v: 0,
      metadata_v: 0,
      last_message_timestamp: 100,
    }],
    messages: [userMessage()],
    chat_turn_preflights: [],
  });

  await assert.rejects(
    executeOperation(database, 'prepare_preflight', prepareBody({
      expected_messages_v: 1,
      user_message_id: 'user-message-2',
      encrypted_user_message: userMessage('user-message-2'),
    }), new Date('2029-01-01T00:00:00Z')),
    (error) => error instanceof ProtocolError && error.code === 'existing_chat_metadata_forbidden',
  );
});

// contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted,chats.message.identity-idempotent
test('prepare_preflight is idempotent for an exact duplicate and rejects immutable key changes', async () => {
  const database = fakeDatabase({ chats: [], messages: [], chat_turn_preflights: [] });
  const now = new Date('2029-01-01T00:00:00Z');
  const first = await executeOperation(database, 'prepare_preflight', prepareBody(), now);
  const duplicate = await executeOperation(database, 'prepare_preflight', prepareBody(), new Date(now.getTime() + 1000));

  assert.deepEqual(duplicate, first);
  assert.equal(database.rows.messages.length, 1);
  assert.equal(database.rows.chat_turn_preflights.length, 1);
  await assert.rejects(
    executeOperation(database, 'prepare_preflight', prepareBody({
      turn_id: '018f8888-8888-7888-8888-888888888888',
      user_message_id: 'user-message-2',
      wrapped_chat_key: 'wrapped-key-2',
      expected_messages_v: 1,
      encrypted_user_message: userMessage('user-message-2'),
      encrypted_chat_metadata: undefined,
    }), now),
    (error) => error instanceof ProtocolError && error.code === 'immutable_chat_key_mismatch',
  );
});

test('enqueue_inference atomically transitions PREPARED and creates its outbox row', async () => {
  const body = {
    protocol_version: 1, preflight_id: PREFLIGHT_ID, hashed_user_id: OWNER, device_hash: 'device-a',
    inference_commitment: COMMITMENT, inference_task_id: TASK_ID, billing_identity: BILLING_ID, outbox_id: OUTBOX_ID,
  };
  const database = fakeDatabase(preparedSeed());
  const result = await executeOperation(database, 'enqueue_inference', body, new Date('2029-01-01T00:01:00Z'));

  assert.equal(result.state, 'ENQUEUED');
  assert.equal(result.newly_enqueued, true);
  const duplicate = await executeOperation(database, 'enqueue_inference', body, new Date('2029-01-01T00:01:01Z'));
  assert.equal(duplicate.inference_task_id, result.inference_task_id);
  assert.equal(duplicate.newly_enqueued, undefined);
  assert.equal(database.rows.chat_turn_preflights[0].state, 'ENQUEUED');
  assert.deepEqual(database.rows.chat_inference_outbox.map(({ id, state, inference_task_id }) => ({ id, state, inference_task_id })), [{
    id: OUTBOX_ID, state: 'HELD', inference_task_id: TASK_ID,
  }]);
  assert.equal((await executeOperation(database, 'claim_inference', {
    protocol_version: 1, inference_task_id: TASK_ID,
  })).state, 'HELD');
  assert.equal((await executeOperation(database, 'release_inference_outbox', {
    protocol_version: 1, preflight_id: PREFLIGHT_ID, inference_task_id: TASK_ID,
    outbox_id: OUTBOX_ID, hashed_user_id: OWNER,
  })).status, 'released');
  assert.equal(database.rows.chat_inference_outbox[0].state, 'PENDING');

  const failing = fakeDatabase(preparedSeed(), { operation: 'update', table: 'chat_turn_preflights' });
  await assert.rejects(
    executeOperation(failing, 'enqueue_inference', body, new Date('2029-01-01T00:01:00Z')),
    /injected update:chat_turn_preflights failure/,
  );
  assert.equal(failing.rows.chat_turn_preflights[0].state, 'PREPARED');
  assert.deepEqual(failing.rows.chat_inference_outbox, []);
});

const atomicFirstPersonalSeed = () => ({
  chats: [], messages: [], chat_turn_preflights: [], chat_inference_outbox: [],
  ...protocolSeed({ epoch: 1 }),
});

// contract-test: direct surface=rest_api assertions=chats.send.immediate-admission,chats.persistence.client-encrypted
test('first Personal admission shares only the protocol gate and retains owner and chat locks', async () => {
  const database = fakeDatabase(atomicFirstPersonalSeed());
  await executeOperation(database, 'admit_first_personal', prepareBody());
  const protocolId = database.rows.chat_recovery_protocol_state[0].id;
  const protocolLocks = database.rawStatements.filter((row) => row.bindings?.[0] === protocolId);
  assert.deepEqual(protocolLocks.map((row) => row.sql), [
    'SELECT pg_advisory_xact_lock_shared(hashtextextended(?, 0))',
  ]);
  assert.ok(database.shareLocks.includes('chat_recovery_protocol_state'));
  assert.ok(database.rawStatements.some((row) => row.sql.includes('pg_advisory_xact_lock(')
    && row.bindings[0] === `chat-recovery-delete:${CHAT_ID}`));
  assert.ok(database.rawStatements.some((row) => row.sql.includes('pg_advisory_xact_lock(')
    && row.bindings[0] === `${OWNER}:${CHAT_ID}:1`));
});

// contract-test: direct surface=rest_api assertions=chats.send.immediate-admission,chats.persistence.client-encrypted
test('shared protocol probe leaves missing or repairable state for exclusive fallback', async () => {
  for (const shape of ['missing', 'empty-map', 'missing-lifecycle']) {
    const seed = atomicFirstPersonalSeed();
    if (shape === 'missing') seed.chat_recovery_protocol_state = [];
    if (shape === 'empty-map') Object.assign(seed.chat_recovery_protocol_state[0], {
      protocol_epoch: 0, active_legacy_tasks: {},
    });
    if (shape === 'missing-lifecycle') seed.chat_recovery_protocol_state[0].legacy_task_lifecycle = null;
    const before = structuredClone(seed);
    const database = fakeDatabase(seed);
    assert.deepEqual(await executeOperation(database, 'admit_first_personal', prepareBody()),
      { atomic_fallback: true });
    assert.deepEqual(database.rows, before);
    const protocolId = before.chat_recovery_protocol_state[0]?.id;
    assert.ok(!database.rawStatements.some((row) => row.sql.includes('pg_advisory_xact_lock(')
      && row.bindings?.[0] === protocolId));
  }
});

// contract-test: direct surface=rest_api assertions=chats.persistence.client-encrypted,chats.message.identity-idempotent
test('atomic first Personal admission commits one message, preflight and held outbox and replays exactly', async () => {
  const database = fakeDatabase(atomicFirstPersonalSeed());
  const now = new Date('2029-01-01T00:00:00Z');
  const first = await executeOperation(database, 'admit_first_personal', prepareBody(), now);
  assert.equal(database.transactions, 1);
  assert.equal(first.state, 'ENQUEUED');
  assert.equal(first.committed_messages_v, 1);
  assert.equal(first.admission_protocol_epoch, 1);
  assert.equal(first.admission_chat_projection.encrypted_chat_key, 'wrapped-key-1');
  assert.equal(database.rows.chats[0].messages_v, 1);
  assert.equal(database.rows.messages.length, 1);
  assert.equal(database.rows.chat_turn_preflights[0].state, 'ENQUEUED');
  assert.equal(database.rows.chat_inference_outbox[0].state, 'HELD');
  assert.equal(database.rows.chat_inference_outbox[0].inference_task_id, first.inference_task_id);
  const replay = await executeOperation(database, 'admit_first_personal', prepareBody(), new Date(now.getTime() + 1_000));
  const { newly_enqueued: firstEnqueue, ...admittedIdentity } = first;
  assert.equal(firstEnqueue, true);
  assert.deepEqual(replay, admittedIdentity);
  assert.equal(database.rows.messages.length, 1);
  assert.equal(database.rows.chat_turn_preflights.length, 1);
  assert.equal(database.rows.chat_inference_outbox.length, 1);
  // A context-binding failure never reaches release. The worker cannot claim
  // the HELD outbox; an exact retry can later release and claim it once.
  const claim = { protocol_version: 1, inference_task_id: first.inference_task_id };
  assert.deepEqual(await executeOperation(database, 'claim_inference', claim), {
    inference_task_id: first.inference_task_id, claimed: false, state: 'HELD',
  });
  const release = { protocol_version: 1, preflight_id: first.preflight_id,
    inference_task_id: first.inference_task_id, outbox_id: first.outbox_id,
    hashed_user_id: OWNER };
  assert.equal((await executeOperation(database, 'release_inference_outbox', release)).status, 'released');
  assert.equal((await executeOperation(database, 'release_inference_outbox', release)).status, 'already_released');
  assert.equal((await executeOperation(database, 'claim_inference', claim)).claimed, true);
  assert.equal((await executeOperation(database, 'claim_inference', claim)).claimed, false);
  assert.equal(database.rows.chat_inference_outbox.length, 1);
});

// contract-test: supporting surface=rest_api assertions=chats.message.identity-idempotent
test('unreleased atomic HELD outbox expires to FAILED instead of remaining enqueued forever', async () => {
  const database = fakeDatabase(atomicFirstPersonalSeed());
  const first = await executeOperation(database, 'admit_first_personal', prepareBody(),
    new Date('2029-01-01T00:00:00Z'));
  assert.equal(first.state, 'ENQUEUED');
  await executeOperation(database, 'cleanup_expired', { protocol_version: 1 },
    new Date('2031-01-01T00:00:00Z'));
  assert.equal(database.rows.chat_turn_preflights[0].state, 'FAILED');
  assert.deepEqual(database.rows.chat_inference_outbox, []);
});

// contract-test: direct surface=rest_api assertions=chats.persistence.client-encrypted,chats.message.identity-idempotent
test('atomic first Personal outbox failure rolls back chat, message and preflight', async () => {
  const database = fakeDatabase(atomicFirstPersonalSeed(), { operation: 'insert', table: 'chat_inference_outbox' });
  await assert.rejects(executeOperation(database, 'admit_first_personal', prepareBody()),
    /injected insert:chat_inference_outbox failure/);
  assert.deepEqual(database.rows.chats, []);
  assert.deepEqual(database.rows.messages, []);
  assert.deepEqual(database.rows.chat_turn_preflights, []);
  assert.deepEqual(database.rows.chat_inference_outbox, []);
});

// contract-test: direct surface=rest_api assertions=chats.persistence.client-encrypted,chats.message.identity-idempotent
test('atomic first Personal admission fails closed for key, version, pause, owner, device, deletion and account', async () => {
  const cases = [
    { name: 'key', body: prepareBody({ wrapped_chat_key: 'wrong-key' }), code: 'immutable_chat_key_mismatch' },
    { name: 'version', body: prepareBody({ expected_messages_v: 1 }), code: 'invalid_first_personal_admission' },
    { name: 'pause', change: (seed) => { seed.chat_recovery_protocol_state[0].sends_paused = true; }, code: 'inference_temporarily_paused' },
    { name: 'owner', change: (seed) => { seed.chats = [{ id: CHAT_ID, hashed_user_id: 'd'.repeat(64) }]; }, code: 'chat_not_found' },
    { name: 'deletion', change: (seed) => { seed.chat_recovery_chat_deletion_fences = [{ id: CHAT_ID }]; }, code: 'chat_not_found' },
    { name: 'account', change: (seed) => { seed.chat_recovery_account_fences = [{ id: OWNER }]; }, code: 'account_recovery_fenced' },
  ];
  for (const { name, body = prepareBody(), change, code } of cases) {
    const seed = atomicFirstPersonalSeed();
    change?.(seed);
    const database = fakeDatabase(seed);
    await assert.rejects(executeOperation(database, 'admit_first_personal', body),
      (error) => error instanceof ProtocolError && error.code === code, name);
    assert.deepEqual(database.rows.messages, [], name);
    assert.deepEqual(database.rows.chat_inference_outbox, [], name);
  }
  const database = fakeDatabase(atomicFirstPersonalSeed());
  await executeOperation(database, 'admit_first_personal', prepareBody());
  await assert.rejects(executeOperation(database, 'admit_first_personal', prepareBody({ device_hash: 'device-b' })),
    (error) => error instanceof ProtocolError && error.code === 'preflight_mismatch');
  assert.equal(database.rows.chat_inference_outbox.length, 1);
});

// contract-test: direct surface=rest_api assertions=chats.persistence.client-encrypted,chats.message.identity-idempotent
test('atomic first Personal incomplete locked projection rolls back before fallback', async () => {
  const metadata = prepareBody().encrypted_chat_metadata;
  const database = fakeDatabase({
    ...atomicFirstPersonalSeed(),
    chats: [{ id: CHAT_ID, hashed_user_id: OWNER, hashed_team_id: null,
      ...metadata, messages_v: 0, title_v: 0, metadata_v: 0,
      last_message_timestamp: null, chat_visibility: null,
      participant_user_hashes: null, participant_key_envelopes: null,
      is_shared: false, parent_id: null, is_sub_chat: false,
      budget_limit: null, budget_spent: 'bad-budget' }],
  });
  assert.deepEqual(await executeOperation(database, 'admit_first_personal', prepareBody()),
    { atomic_fallback: true });
  assert.equal(database.rows.chats[0].messages_v, 0);
  assert.deepEqual(database.rows.messages, []);
  assert.deepEqual(database.rows.chat_turn_preflights, []);
  assert.deepEqual(database.rows.chat_inference_outbox, []);
});

// contract-test: supporting surface=rest_api assertions=chats.message.identity-idempotent
test('atomic first Personal epoch zero and unsupported Team mode leave no message or outbox', async () => {
  const seed = atomicFirstPersonalSeed();
  seed.chat_recovery_protocol_state[0].protocol_epoch = 0;
  const database = fakeDatabase(seed);
  assert.deepEqual(await executeOperation(database, 'admit_first_personal', prepareBody()), { atomic_fallback: true });
  assert.deepEqual(database.rows.messages, []);
  assert.deepEqual(database.rows.chat_inference_outbox, []);
  await assert.rejects(executeOperation(database, 'admit_first_personal',
    prepareBody({ hashed_team_id: TEAM_HASH })),
  (error) => error instanceof ProtocolError && error.code === 'invalid_request');
});

const firstPersonalPreparedSeed = () => {
  const seed = { ...preparedSeed(), ...protocolSeed({ epoch: 1 }) };
  Object.assign(seed.chats[0], {
    hashed_team_id: null, chat_visibility: null,
    participant_user_hashes: null, participant_key_envelopes: null,
    encrypted_title: 'title-ciphertext', title_v: 0, is_shared: false,
    parent_id: null, is_sub_chat: false, budget_limit: null, budget_spent: 0,
  });
  return seed;
};

// contract-test: direct surface=rest_api assertions=chats.message.identity-idempotent
test('atomic retry of a prepared row uses Python UUIDv5-compatible task, billing and outbox identities', async () => {
  const seed = { ...firstPersonalPreparedSeed(), ...protocolSeed({ epoch: 1 }) };
  seed.chats[0].encrypted_title = prepareBody().encrypted_chat_metadata.encrypted_title;
  seed.chats[0].created_at = prepareBody().encrypted_chat_metadata.created_at;
  const database = fakeDatabase(seed);
  const result = await executeOperation(database, 'admit_first_personal', prepareBody(),
    new Date('2029-01-01T00:01:00Z'));
  assert.equal(result.preflight_id, PREFLIGHT_ID);
  assert.equal(result.inference_task_id, '09669db4-6c90-5406-bf39-713c90889b0d');
  assert.equal(result.billing_identity, 'c38fd7c8-d996-5baf-b25d-d6ed229a7e3e');
  assert.equal(result.outbox_id, '69020e13-040c-51d4-b0d3-e35effa828a4');
  assert.equal(database.rows.chat_inference_outbox.length, 1);
  const duplicate = await executeOperation(database, 'enqueue_inference', {
    protocol_version: 1, preflight_id: PREFLIGHT_ID, hashed_user_id: OWNER,
    device_hash: 'device-a', inference_commitment: COMMITMENT,
    inference_task_id: result.inference_task_id,
    billing_identity: result.billing_identity, outbox_id: result.outbox_id,
  });
  assert.equal(duplicate.outbox_id, result.outbox_id);
  assert.equal(database.rows.chat_inference_outbox.length, 1);
});

// contract-test: direct surface=rest_api assertions=chats.message.identity-idempotent
// The fast admission projection is trusted only inside the same locked enqueue
// transaction; duplicate retries retain one outbox and one projection.
test('first Personal enqueue returns an authorized locked projection for exact duplicate', async () => {
  const seed = firstPersonalPreparedSeed();
  const database = fakeDatabase(seed);
  const body = {
    protocol_version: 1, preflight_id: PREFLIGHT_ID, hashed_user_id: OWNER,
    device_hash: 'device-a', inference_commitment: COMMITMENT,
    inference_task_id: TASK_ID, billing_identity: BILLING_ID, outbox_id: OUTBOX_ID,
    include_first_personal_projection: true, expected_wrapped_chat_key: 'wrapped-key-1',
  };
  const first = await executeOperation(database, 'enqueue_inference', body, new Date('2029-01-01T00:01:00Z'));
  const duplicate = await executeOperation(database, 'enqueue_inference', body, new Date('2029-01-01T00:01:01Z'));
  const { newly_enqueued: firstEnqueue, ...admittedIdentity } = first;
  assert.equal(firstEnqueue, true);
  assert.deepEqual(duplicate, admittedIdentity);
  assert.equal(first.admission_protocol_epoch, 1);
  assert.equal(first.admission_sends_paused, false);
  assert.deepEqual(first.admission_chat_projection, {
    id: CHAT_ID, hashed_user_id: OWNER, hashed_team_id: null,
    chat_visibility: null, participant_user_hashes: null, participant_key_envelopes: null,
    messages_v: 1, title_v: 0, encrypted_title: 'title-ciphertext',
    encrypted_chat_key: 'wrapped-key-1', is_shared: false,
    parent_id: null, is_sub_chat: false, budget_limit: null, budget_spent: 0,
  });
  assert.equal(database.rows.chat_inference_outbox.length, 1);
  assert.equal((await executeOperation(database, 'enqueue_inference', {
    ...body, include_first_personal_projection: false, expected_wrapped_chat_key: undefined,
  })).admission_chat_projection, undefined);
});

// contract-test: direct surface=rest_api assertions=chats.persistence.client-encrypted,chats.message.identity-idempotent
test('first Personal projection rejects owner, direct, deletion, epoch and pause races', async () => {
  const body = {
    protocol_version: 1, preflight_id: PREFLIGHT_ID, hashed_user_id: OWNER,
    device_hash: 'device-a', inference_commitment: COMMITMENT,
    inference_task_id: TASK_ID, billing_identity: BILLING_ID, outbox_id: OUTBOX_ID,
    include_first_personal_projection: true, expected_wrapped_chat_key: 'wrapped-key-1',
  };
  const cases = [
    { name: 'owner', change: (seed) => { seed.chats[0].hashed_user_id = 'd'.repeat(64); }, code: 'chat_not_found' },
    { name: 'direct', change: (seed) => { seed.chats[0].chat_visibility = 'direct'; }, code: 'chat_not_found' },
    { name: 'deleted', change: (seed) => { seed.chat_recovery_chat_deletion_fences = [{ id: CHAT_ID }]; }, code: 'chat_not_found' },
    { name: 'epoch', change: (seed) => { seed.chat_recovery_protocol_state[0].protocol_epoch = 0; }, code: 'client_update_required' },
    { name: 'paused', change: (seed) => { seed.chat_recovery_protocol_state[0].sends_paused = true; }, code: 'inference_temporarily_paused' },
  ];
  for (const { name, change, code } of cases) {
    const seed = firstPersonalPreparedSeed();
    change(seed);
    const database = fakeDatabase(seed);
    await assert.rejects(
      executeOperation(database, 'enqueue_inference', body, new Date('2029-01-01T00:01:00Z')),
      (error) => error instanceof ProtocolError && error.code === code,
      name,
    );
    assert.deepEqual(database.rows.chat_inference_outbox, [], name);
  }
});

// contract-test: supporting surface=rest_api assertions=chats.message.identity-idempotent
test('stale first Personal version omits projection for fresh-read fallback', async () => {
  const seed = firstPersonalPreparedSeed();
  seed.chats[0].messages_v = 2;
  const database = fakeDatabase(seed);
  const result = await executeOperation(database, 'enqueue_inference', {
    protocol_version: 1, preflight_id: PREFLIGHT_ID, hashed_user_id: OWNER,
    device_hash: 'device-a', inference_commitment: COMMITMENT,
    inference_task_id: TASK_ID, billing_identity: BILLING_ID, outbox_id: OUTBOX_ID,
    include_first_personal_projection: true, expected_wrapped_chat_key: 'wrapped-key-1',
  }, new Date('2029-01-01T00:01:00Z'));
  assert.equal(result.state, 'PREPARED');
  assert.equal(result.admission_projection_unavailable, true);
  assert.equal(database.rows.chat_turn_preflights[0].state, 'PREPARED');
  assert.deepEqual(database.rows.chat_inference_outbox, []);
});

// contract-test: supporting surface=rest_api assertions=chats.message.identity-idempotent
test('first Personal projection omits malformed or mismatched locked metadata', async () => {
  const changes = [
    (seed) => { seed.chats[0].title_v = '0'; },
    (seed) => { seed.chats[0].budget_spent = '0'; },
  ];
  for (const change of changes) {
    const seed = firstPersonalPreparedSeed();
    change(seed);
    const database = fakeDatabase(seed);
    const result = await executeOperation(database, 'enqueue_inference', {
      protocol_version: 1, preflight_id: PREFLIGHT_ID, hashed_user_id: OWNER,
      device_hash: 'device-a', inference_commitment: COMMITMENT,
      inference_task_id: TASK_ID, billing_identity: BILLING_ID, outbox_id: OUTBOX_ID,
      include_first_personal_projection: true, expected_wrapped_chat_key: 'wrapped-key-1',
    }, new Date('2029-01-01T00:01:00Z'));
    assert.equal(result.state, 'PREPARED');
    assert.equal(result.admission_projection_unavailable, true);
    assert.equal(database.rows.chat_turn_preflights[0].state, 'PREPARED');
    assert.deepEqual(database.rows.chat_inference_outbox, []);
  }
});

// contract-test: direct surface=rest_api assertions=chats.persistence.client-encrypted,chats.message.identity-idempotent
// A rejected wrapper must not allocate billable inference or change preflight state.
test('first Personal wrong wrapped key leaves no outbox or enqueue transition', async () => {
  for (const change of [
    (seed) => { seed.chat_turn_preflights[0].wrapped_chat_key = 'other-wrapper'; },
    (seed) => { seed.chats[0].encrypted_chat_key = 'other-wrapper'; },
  ]) {
    const seed = firstPersonalPreparedSeed();
    change(seed);
    const database = fakeDatabase(seed);
    await assert.rejects(executeOperation(database, 'enqueue_inference', {
      protocol_version: 1, preflight_id: PREFLIGHT_ID, hashed_user_id: OWNER,
      device_hash: 'device-a', inference_commitment: COMMITMENT,
      inference_task_id: TASK_ID, billing_identity: BILLING_ID, outbox_id: OUTBOX_ID,
      include_first_personal_projection: true, expected_wrapped_chat_key: 'wrapped-key-1',
    }, new Date('2029-01-01T00:01:00Z')),
    (error) => error instanceof ProtocolError && error.code === 'immutable_chat_key_mismatch');
    assert.equal(database.rows.chat_turn_preflights[0].state, 'PREPARED');
    assert.deepEqual(database.rows.chat_inference_outbox, []);
  }
});

test('lease_job supports expiry takeover with monotonic generations and rejects stale leases', async () => {
  const database = fakeDatabase(leasedSeed());
  const start = new Date('2029-01-01T00:00:00Z');
  const first = await executeOperation(database, 'lease_job', {
    protocol_version: 1, job_id: JOB_ID, hashed_user_id: OWNER, device_hash: 'device-a',
  }, start);
  assert.equal(first.lease_generation, 1);
  await assert.rejects(
    executeOperation(database, 'lease_job', {
      protocol_version: 1, job_id: JOB_ID, hashed_user_id: OWNER, device_hash: 'device-b',
    }, new Date(start.getTime() + 59_000)),
    (error) => error instanceof ProtocolError && error.code === 'lease_conflict',
  );

  const takeover = await executeOperation(database, 'lease_job', {
    protocol_version: 1, job_id: JOB_ID, hashed_user_id: OWNER, device_hash: 'device-b',
  }, new Date(start.getTime() + 60_001));
  assert.equal(takeover.lease_generation, 2);
  assert.notEqual(takeover.lease_token, first.lease_token);
  await assert.rejects(
    executeOperation(database, 'renew_lease', {
      protocol_version: 1, job_id: JOB_ID, hashed_user_id: OWNER, device_hash: 'device-a',
      lease_generation: first.lease_generation, lease_token: first.lease_token,
    }, new Date(start.getTime() + 60_002)),
    (error) => error instanceof ProtocolError && error.code === 'stale_lease',
  );
});

// contract-test: direct surface=rest_api assertions=teams.workspace.surface-parity,storage.background.complete-sealed-recovery
test('active Team member can seal, lease, and persist an AI response in a chat created by another member', async () => {
  const member = 'd'.repeat(64);
  const now = new Date('2029-01-01T00:00:00Z');
  const database = fakeDatabase({
    ...protocolSeed(),
    chats: [{ id: CHAT_ID, hashed_user_id: OWNER, hashed_team_id: TEAM_HASH,
      encrypted_chat_key: 'wrapped-key-1', messages_v: 0 }],
    messages: [], chat_turn_preflights: [], chat_inference_outbox: [],
    chat_completion_recovery_jobs: [],
    teams: [{ hashed_team_id: TEAM_HASH, status: 'active' }],
    team_memberships: [{ hashed_team_id: TEAM_HASH, hashed_user_id: member,
      status: 'active', role: 'member' }],
  });
  const prepared = await executeOperation(database, 'prepare_preflight', prepareBody({
    hashed_user_id: member, hashed_team_id: TEAM_HASH,
    encrypted_user_message: { ...userMessage(), hashed_user_id: member },
    encrypted_chat_metadata: undefined,
  }), now);
  assert.equal(prepared.state, 'PREPARED');
  await executeOperation(database, 'enqueue_inference', {
    protocol_version: 1, preflight_id: prepared.preflight_id, hashed_user_id: member,
    device_hash: 'device-a', inference_commitment: COMMITMENT,
    inference_task_id: TASK_ID, billing_identity: BILLING_ID, outbox_id: OUTBOX_ID,
  }, new Date(now.getTime() + 1000));
  assert.equal((await executeOperation(database, 'release_inference_outbox', {
    protocol_version: 1, preflight_id: prepared.preflight_id,
    inference_task_id: TASK_ID, outbox_id: OUTBOX_ID, hashed_user_id: member,
  })).status, 'released');
  assert.equal((await executeOperation(database, 'claim_inference', {
    protocol_version: 1, inference_task_id: TASK_ID,
  }, new Date(now.getTime() + 2000))).state, 'RUNNING');
  const job = {
    protocol_version: 1, job_id: JOB_ID, hashed_user_id: member,
    chat_id: CHAT_ID, turn_id: TURN_ID, preflight_id: prepared.preflight_id,
    inference_task_id: TASK_ID, assistant_message_id: 'assistant-message-1',
    chat_key_version: 1, sealed_payload: SEALED_PAYLOAD,
  };
  assert.equal((await executeOperation(database, 'create_sealed_job', job,
    new Date(now.getTime() + 3000))).state, 'AVAILABLE');
  const lease = await executeOperation(database, 'lease_job', {
    protocol_version: 1, job_id: JOB_ID, hashed_user_id: member, device_hash: 'device-a',
  }, new Date(now.getTime() + 4000));
  assert.equal(lease.sealed_payload, SEALED_PAYLOAD);
  const terminalBody = {
    protocol_version: 1, job_id: JOB_ID, hashed_user_id: member, device_hash: 'device-a',
    lease_generation: lease.lease_generation, lease_token: lease.lease_token,
    expected_messages_v: 1,
    encrypted_assistant_message: { ...assistantMessage(), hashed_user_id: member },
  };
  await assert.rejects(executeOperation(database, 'persist_terminal', {
    ...terminalBody, expected_messages_v: 0,
  }, new Date(now.getTime() + 5000)),
  (error) => error instanceof ProtocolError && error.code === 'version_conflict');
  await assert.rejects(executeOperation(database, 'persist_terminal', {
    ...terminalBody, encrypted_assistant_message: {
      ...terminalBody.encrypted_assistant_message, client_message_id: 'wrong-assistant-id',
    },
  }, new Date(now.getTime() + 5000)),
  (error) => error instanceof ProtocolError && error.code === 'message_identity_mismatch');
  assert.equal(database.rows.messages.length, 1);
  const response = await executeOperation(database, 'persist_terminal', terminalBody,
    new Date(now.getTime() + 5000));
  assert.equal(response.committed_messages_v, 2);
  assert.equal((await executeOperation(database, 'persist_terminal', terminalBody,
    new Date(now.getTime() + 6000))).idempotent, true);
  assert.equal(database.rows.chats[0].hashed_user_id, OWNER);
  assert.equal(database.rows.chats[0].messages_v, 2);
  assert.equal(database.rows.messages[1].hashed_user_id, member);
  assert.equal(database.rows.chat_completion_recovery_jobs[0].sealed_payload, null);
});

// contract-test: direct surface=rest_api assertions=teams.workspace.surface-parity,storage.background.complete-sealed-recovery
test('Team recovery never leases sealed payload after membership removal or role downgrade', async () => {
  const member = 'd'.repeat(64);
  for (const change of [
    { status: 'removed', role: 'member' },
    { status: 'active', role: 'viewer' },
    { status: 'active', role: 'member', hashed_team_id: 'e'.repeat(64) },
  ]) {
    const seed = leasedSeed();
    seed.chats[0].hashed_team_id = TEAM_HASH;
    seed.chats[0].hashed_user_id = OWNER;
    seed.chat_turn_preflights[0].hashed_user_id = member;
    seed.chat_completion_recovery_jobs[0].hashed_user_id = member;
    seed.teams = [{ hashed_team_id: TEAM_HASH, status: 'active' }];
    seed.team_memberships = [{ hashed_team_id: TEAM_HASH, hashed_user_id: member, ...change }];
    const database = fakeDatabase(seed);
    await assert.rejects(executeOperation(database, 'lease_job', {
      protocol_version: 1, job_id: JOB_ID, hashed_user_id: member, device_hash: 'device-a',
    }), (error) => error instanceof ProtocolError && error.code === 'chat_not_found');
    assert.equal(database.rows.chat_completion_recovery_jobs[0].state, 'AVAILABLE');
    database.rows.chat_completion_recovery_jobs = [];
    Object.assign(database.rows.chat_turn_preflights[0], {
      hashed_user_id: member, inference_task_id: TASK_ID, chat_key_version: 1,
    });
    await assert.rejects(executeOperation(database, 'create_sealed_job', {
      protocol_version: 1, job_id: JOB_ID, hashed_user_id: member,
      chat_id: CHAT_ID, turn_id: TURN_ID, preflight_id: PREFLIGHT_ID,
      inference_task_id: TASK_ID, assistant_message_id: 'assistant-message-1',
      chat_key_version: 1, sealed_payload: SEALED_PAYLOAD,
    }), (error) => error instanceof ProtocolError && error.code === 'chat_not_found');
    assert.equal(database.rows.chat_completion_recovery_jobs.length, 0);
  }
});

// contract-test: direct surface=rest_api assertions=teams.workspace.surface-parity,storage.background.complete-sealed-recovery
test('removing a Team member revokes existing sealed-job replay, renewal, and terminal persistence', async () => {
  const member = 'd'.repeat(64);
  const now = new Date('2029-01-01T00:00:00Z');
  const seed = leasedSeed(now);
  seed.chats[0].hashed_team_id = TEAM_HASH;
  seed.chat_completion_recovery_jobs[0].hashed_user_id = member;
  seed.teams = [{ hashed_team_id: TEAM_HASH, status: 'active' }];
  seed.team_memberships = [{ hashed_team_id: TEAM_HASH, hashed_user_id: member,
    status: 'active', role: 'member' }];
  const database = fakeDatabase(seed);
  const lease = await executeOperation(database, 'lease_job', {
    protocol_version: 1, job_id: JOB_ID, hashed_user_id: member, device_hash: 'device-a',
  }, now);
  database.rows.team_memberships[0].status = 'removed';
  const denial = (error) => error instanceof ProtocolError && error.code === 'chat_not_found';
  await assert.rejects(executeOperation(database, 'create_sealed_job', {
    protocol_version: 1, job_id: JOB_ID, hashed_user_id: member,
    chat_id: CHAT_ID, turn_id: TURN_ID, preflight_id: PREFLIGHT_ID,
    inference_task_id: TASK_ID, assistant_message_id: 'assistant-message-1',
    chat_key_version: 1, sealed_payload: SEALED_PAYLOAD,
  }, new Date(now.getTime() + 1000)), denial);
  await assert.rejects(executeOperation(database, 'renew_lease', {
    protocol_version: 1, job_id: JOB_ID, hashed_user_id: member, device_hash: 'device-a',
    lease_generation: lease.lease_generation, lease_token: lease.lease_token,
  }, new Date(now.getTime() + 1000)), denial);
  await assert.rejects(executeOperation(database, 'persist_terminal', {
    protocol_version: 1, job_id: JOB_ID, hashed_user_id: member, device_hash: 'device-a',
    lease_generation: lease.lease_generation, lease_token: lease.lease_token,
    expected_messages_v: 1,
    encrypted_assistant_message: { ...assistantMessage(), hashed_user_id: member },
  }, new Date(now.getTime() + 1000)), denial);
  assert.equal(database.rows.chat_completion_recovery_jobs[0].state, 'LEASED');
  assert.equal(database.rows.messages.length, 1);
});

// contract-test: direct surface=rest_api assertions=chats.persistence.client-encrypted,storage.background.complete-sealed-recovery
test('a Personal chat never lends a recovery job to a different user', async () => {
  const seed = leasedSeed();
  const member = 'd'.repeat(64);
  seed.chat_completion_recovery_jobs[0].hashed_user_id = member;
  const database = fakeDatabase(seed);
  await assert.rejects(executeOperation(database, 'lease_job', {
    protocol_version: 1, job_id: JOB_ID, hashed_user_id: member, device_hash: 'device-a',
  }), (error) => error instanceof ProtocolError && error.code === 'chat_not_found');
  assert.equal(database.rows.chat_completion_recovery_jobs[0].state, 'AVAILABLE');
});

test('persist_terminal atomically commits ciphertext and erases recovery material, then retries idempotently', async () => {
  const database = fakeDatabase(leasedSeed());
  const now = new Date('2029-01-01T00:00:00Z');
  const lease = await executeOperation(database, 'lease_job', {
    protocol_version: 1, job_id: JOB_ID, hashed_user_id: OWNER, device_hash: 'device-a',
  }, now);
  const body = {
    protocol_version: 1, job_id: JOB_ID, hashed_user_id: OWNER, device_hash: 'device-a',
    lease_generation: lease.lease_generation, lease_token: lease.lease_token, expected_messages_v: 1,
    encrypted_assistant_message: assistantMessage(),
  };
  const result = await executeOperation(database, 'persist_terminal', body, new Date(now.getTime() + 1000));
  const retry = await executeOperation(database, 'persist_terminal', body, new Date(now.getTime() + 2000));
  const terminalClaim = await executeOperation(database, 'lease_job', {
    protocol_version: 1, job_id: JOB_ID, hashed_user_id: OWNER, device_hash: 'device-a',
  }, new Date(now.getTime() + 3000));

  assert.equal(result.idempotent, false);
  assert.equal(result.committed_messages_v, 2);
  assert.equal(retry.idempotent, true);
  assert.deepEqual(terminalClaim, {
    job_id: JOB_ID,
    state: 'TERMINAL',
    chat_id: CHAT_ID,
    turn_id: TURN_ID,
    assistant_message_id: 'assistant-message-1',
    chat_key_version: 1,
    committed_messages_v: 2,
  });
  assert.equal(database.rows.messages.length, 2);
  assert.equal(database.rows.chats[0].messages_v, 2);
  assert.equal(database.rows.chat_turn_preflights[0].state, 'TERMINAL');
  assert.deepEqual({
    state: database.rows.chat_completion_recovery_jobs[0].state,
    sealed_payload: database.rows.chat_completion_recovery_jobs[0].sealed_payload,
    sealed_payload_digest: database.rows.chat_completion_recovery_jobs[0].sealed_payload_digest,
    lease_token_digest: database.rows.chat_completion_recovery_jobs[0].lease_token_digest,
    lease_holder_hash: database.rows.chat_completion_recovery_jobs[0].lease_holder_hash,
    lease_expires_at: database.rows.chat_completion_recovery_jobs[0].lease_expires_at,
  }, {
    state: 'TERMINAL', sealed_payload: null, sealed_payload_digest: null,
    lease_token_digest: null, lease_holder_hash: null, lease_expires_at: null,
  });
});

test('scoped personal recovery binds the chat, turn and originating device', async () => {
  const seed = leasedSeed();
  seed.chat_turn_preflights[0].device_hash = 'device-a';
  const database = fakeDatabase(seed);
  const now = new Date('2029-01-01T00:00:00Z');
  const scope = {
    protocol_version: 1, job_id: JOB_ID, hashed_user_id: OWNER, device_hash: 'device-a',
    personal_chat_id: CHAT_ID, personal_turn_id: TURN_ID,
  };
  await assert.rejects(executeOperation(database, 'lease_job', {
    ...scope, personal_chat_id: TURN_ID,
  }, now), (error) => error.code === 'recovery_job_not_found');
  await assert.rejects(executeOperation(database, 'lease_job', {
    ...scope, device_hash: 'device-b',
  }, now), (error) => error.code === 'recovery_job_not_found');
  assert.equal(database.rows.chat_completion_recovery_jobs[0].state, 'AVAILABLE');

  const lease = await executeOperation(database, 'lease_job', scope, now);
  const completion = {
    ...scope, lease_generation: lease.lease_generation, lease_token: lease.lease_token,
    expected_messages_v: 1, encrypted_assistant_message: assistantMessage(),
  };
  await assert.rejects(executeOperation(database, 'persist_terminal', {
    ...completion, personal_turn_id: CHAT_ID,
  }, now), (error) => error.code === 'recovery_job_not_found');
  assert.equal(database.rows.messages.length, 1);
  assert.equal(database.rows.chat_completion_recovery_jobs[0].state, 'LEASED');
  const result = await executeOperation(database, 'persist_terminal', completion, now);
  assert.equal(result.committed_messages_v, 2);
  assert.equal(database.rows.chat_completion_recovery_jobs[0].state, 'TERMINAL');
});

test('persist_terminal completes idempotently when another path already stored the assistant message', async () => {
  const seed = leasedSeed();
  seed.chats[0].messages_v = 2;
  seed.messages.push(assistantMessage());
  const database = fakeDatabase(seed);
  const now = new Date('2029-01-01T00:00:00Z');
  const lease = await executeOperation(database, 'lease_job', {
    protocol_version: 1, job_id: JOB_ID, hashed_user_id: OWNER, device_hash: 'device-a',
  }, now);

  const result = await executeOperation(database, 'persist_terminal', {
    protocol_version: 1, job_id: JOB_ID, hashed_user_id: OWNER, device_hash: 'device-a',
    lease_generation: lease.lease_generation, lease_token: lease.lease_token, expected_messages_v: 1,
    encrypted_assistant_message: assistantMessage(),
  }, new Date(now.getTime() + 1000));

  assert.deepEqual(result, {
    job_id: JOB_ID,
    state: 'TERMINAL',
    idempotent: true,
    committed_messages_v: 2,
  });
  assert.equal(database.rows.messages.length, 2);
  assert.equal(database.rows.chats[0].messages_v, 2);
  assert.equal(database.rows.chat_completion_recovery_jobs[0].state, 'TERMINAL');
  assert.equal(database.rows.chat_completion_recovery_jobs[0].sealed_payload, null);
  assert.equal(database.rows.chat_turn_preflights[0].state, 'TERMINAL');
});

test('persist_terminal rolls back message and chat writes when terminal job update fails', async () => {
  const database = fakeDatabase(leasedSeed(), { operation: 'update', table: 'chat_completion_recovery_jobs', occurrence: 2 });
  const now = new Date('2029-01-01T00:00:00Z');
  const lease = await executeOperation(database, 'lease_job', {
    protocol_version: 1, job_id: JOB_ID, hashed_user_id: OWNER, device_hash: 'device-a',
  }, now);

  await assert.rejects(
    executeOperation(database, 'persist_terminal', {
      protocol_version: 1, job_id: JOB_ID, hashed_user_id: OWNER, device_hash: 'device-a',
      lease_generation: lease.lease_generation, lease_token: lease.lease_token, expected_messages_v: 1,
      encrypted_assistant_message: assistantMessage(),
    }, new Date(now.getTime() + 1000)),
    /injected update:chat_completion_recovery_jobs failure/,
  );
  assert.equal(database.rows.messages.length, 1);
  assert.equal(database.rows.chats[0].messages_v, 1);
  assert.equal(database.rows.chat_turn_preflights[0].state, 'RUNNING');
  assert.equal(database.rows.chat_completion_recovery_jobs[0].state, 'LEASED');
  assert.equal(database.rows.chat_completion_recovery_jobs[0].sealed_payload, SEALED_PAYLOAD);
});

test('cleanup_expired retains pending sealed output while removing terminal tombstones', async () => {
  const now = new Date('2029-01-08T00:00:00Z');
  const seed = leasedSeed(new Date('2029-01-01T00:00:00Z'));
  seed.chat_completion_recovery_jobs.push({
    ...structuredClone(seed.chat_completion_recovery_jobs[0]), id: '018f9999-9999-7999-8999-999999999999',
    state: 'TERMINAL', expires_at: new Date('2029-01-02T00:00:00Z'), tombstone_expires_at: now,
  });
  seed.chat_completion_recovery_jobs.push({
    ...structuredClone(seed.chat_completion_recovery_jobs[0]), id: '018faaaa-aaaa-7aaa-8aaa-aaaaaaaaaaaa',
    expires_at: new Date(now.getTime() + 1),
  });
  const database = fakeDatabase(seed);
  const result = await executeOperation(database, 'cleanup_expired', { protocol_version: 1 }, now);

  assert.equal(result.expired_jobs, 0);
  assert.equal(result.expired_tombstones, 1);
  assert.deepEqual(database.rows.chat_completion_recovery_jobs.map((row) => row.id), [JOB_ID, '018faaaa-aaaa-7aaa-8aaa-aaaaaaaaaaaa']);
  const lateLease = await executeOperation(database, 'lease_job', {
    protocol_version: 1, job_id: JOB_ID, hashed_user_id: OWNER, device_hash: 'device-b',
  }, now);
  assert.equal(lateLease.state, 'LEASED');
});

test('typed output is atomically saved and remains discoverable after the old job deadline', async () => {
  const seed = preparedSeed();
  seed.chats[0].hashed_team_id = 'team-scope-hash';
  seed.team_memberships = [{ hashed_team_id: 'team-scope-hash', hashed_user_id: OWNER,
    status: 'active', role: 'member' }];
  seed.teams = [{ hashed_team_id: 'team-scope-hash', status: 'active' }];
  seed.chat_turn_preflights[0].state = 'RUNNING';
  seed.chat_turn_preflights[0].inference_task_id = TASK_ID;
  seed.chat_recovery_outputs = [];
  const database = fakeDatabase(seed);
  const recordId = '018f8888-8888-7888-8888-888888888888';
  const body = {
    protocol_version: 1, record_id: recordId, hashed_user_id: OWNER,
    root_chat_id: CHAT_ID, target_chat_id: CHAT_ID, turn_id: TURN_ID,
    preflight_id: PREFLIGHT_ID, inference_task_id: TASK_ID,
    subject_id: JOB_ID, output_kind: 'message', output_version: 2,
    chat_key_version: 1, sealed_payload: SEALED_OUTPUT,
  };
  const created = await executeOperation(database, 'create_sealed_output', body);
  assert.equal(created.state, 'PENDING');
  const listed = await executeOperation(database, 'list_pending_outputs', {
    protocol_version: 1, hashed_user_id: OWNER, device_hash: 'device-a',
  }, new Date('2040-01-01T00:00:00Z'));
  assert.equal(listed.outputs[0].record_id, recordId);
  assert.equal(listed.outputs[0].root_hashed_team_id, 'team-scope-hash');
  const fetched = await executeOperation(database, 'get_pending_output', {
    protocol_version: 1, hashed_user_id: OWNER, device_hash: 'device-a', record_id: recordId,
  });
  assert.equal(fetched.sealed_payload, SEALED_OUTPUT);
  assert.equal(fetched.output_version, 2);
  assert.equal(fetched.root_hashed_team_id, 'team-scope-hash');
  await assert.rejects(executeOperation(database, 'create_sealed_output', {
    ...body, sealed_payload: JSON.stringify({ ...JSON.parse(SEALED_OUTPUT), ciphertext: b64(17, 4) }),
  }), /sealed_output_mismatch/);
});

test('large sealed output registers a durable writer intent before regional publication', async () => {
  const seed = preparedSeed();
  seed.chat_turn_preflights[0].state = 'RUNNING';
  seed.chat_turn_preflights[0].inference_task_id = TASK_ID;
  seed.chat_recovery_outputs = [];
  const database = fakeDatabase(seed);
  const recordId = '018f8888-8888-7888-8888-888888888888';
  const checksum = 'a'.repeat(64);
  const key = `chat-recovery/v2/aa/${recordId}/${checksum}.json`;
  const intent = {
    protocol_version: 1, record_id: recordId, hashed_user_id: OWNER,
    root_chat_id: CHAT_ID, target_chat_id: CHAT_ID, turn_id: TURN_ID,
    preflight_id: PREFLIGHT_ID, inference_task_id: TASK_ID,
    subject_id: JOB_ID, output_kind: 'embed', output_version: 1,
    chat_key_version: 1, payload_s3_key: key, payload_size_bytes: 300_000,
    sealed_payload_digest: checksum,
  };
  await assert.rejects(executeOperation(database, 'create_sealed_output', {
    ...intent, payload_verified_regions: ['region-a'],
  }), /sealed_output_intent_required/);
  const prepared = await executeOperation(database, 'prepare_sealed_output', intent);
  assert.equal(prepared.state, 'PREPARING');
  assert.equal(database.rows.chat_recovery_outputs[0].payload_s3_key, key);
  assert.ok(database.rows.chat_recovery_outputs[0].writer_lease_until);
  await assert.rejects(executeOperation(database, 'prepare_sealed_output', {
    ...intent, payload_size_bytes: 300_001,
  }), /sealed_output_mismatch/);
  const discovery = { protocol_version: 1, hashed_user_id: OWNER, device_hash: 'device-a' };
  assert.deepEqual((await executeOperation(database, 'list_pending_outputs', discovery)).outputs, []);
  await assert.rejects(executeOperation(database, 'get_pending_output', {
    ...discovery, record_id: recordId,
  }), /recovery_output_not_found/);
  const published = await executeOperation(database, 'create_sealed_output', {
    ...intent, payload_verified_regions: ['region-a'],
  });
  assert.equal(published.state, 'PENDING');
  assert.equal(database.rows.chat_recovery_outputs[0].writer_lease_until, null);
  assert.equal((await executeOperation(database, 'list_pending_outputs', discovery)).outputs[0].record_id, recordId);
  await executeOperation(database, 'invalidate_deletion', {
    protocol_version: 1, hashed_user_id: OWNER, scope: 'chat', chat_id: CHAT_ID,
  });
  await assert.rejects(executeOperation(database, 'create_sealed_output', {
    ...intent, payload_verified_regions: ['region-a'],
  }), /sealed_output_invalidated/);
});

test('Team recovery requires current membership before discovery, read, and canonical message write', async () => {
  const seed = preparedSeed();
  seed.chats[0].hashed_user_id = 'different-chat-creator';
  seed.chats[0].hashed_team_id = TEAM_HASH;
  seed.team_memberships = [{ hashed_team_id: TEAM_HASH, hashed_user_id: OWNER,
    status: 'active', role: 'member' }];
  seed.teams = [{ hashed_team_id: TEAM_HASH, status: 'active' }];
  seed.chat_turn_preflights[0].state = 'RUNNING';
  seed.chat_turn_preflights[0].inference_task_id = TASK_ID;
  seed.chat_recovery_outputs = [];
  const database = fakeDatabase(seed);
  const recordId = '018f8888-8888-7888-8888-888888888888';
  await executeOperation(database, 'create_sealed_output', {
    protocol_version: 1, record_id: recordId, hashed_user_id: OWNER,
    root_chat_id: CHAT_ID, target_chat_id: CHAT_ID, turn_id: TURN_ID,
    preflight_id: PREFLIGHT_ID, inference_task_id: TASK_ID,
    subject_id: 'assistant-message-1', output_kind: 'message', output_version: 1,
    chat_key_version: 1, sealed_payload: SEALED_OUTPUT,
  });
  const index = { protocol_version: 1, hashed_user_id: OWNER, device_hash: 'device-a' };
  assert.equal((await executeOperation(database, 'list_pending_outputs', index)).outputs[0].root_hashed_team_id, TEAM_HASH);
  database.rows.team_memberships[0].status = 'removed';
  assert.deepEqual((await executeOperation(database, 'list_pending_outputs', index)).outputs, []);
  await assert.rejects(executeOperation(database, 'get_pending_output', {
    ...index, record_id: recordId,
  }), /chat_not_found/);
  await assert.rejects(executeOperation(database, 'get_output_status', {
    ...index, record_id: recordId,
  }), /recovery_output_not_found/);
  await assert.rejects(executeOperation(database, 'persist_output_message', {
    ...index, record_id: recordId, expected_messages_v: 1,
    encrypted_assistant_message: assistantMessage(),
  }), /chat_not_found/);
  assert.equal(database.rows.chats[0].messages_v, 1);
  database.rows.team_memberships[0].status = 'active';
  const committed = await executeOperation(database, 'persist_output_message', {
    ...index, record_id: recordId, expected_messages_v: 1,
    encrypted_assistant_message: assistantMessage(),
  });
  assert.equal(committed.committed_messages_v, 2);
  assert.equal(database.rows.chats[0].messages_v, 2);
  assert.ok(database.shareLocks.includes('team_memberships'));
  assert.ok(database.shareLocks.includes('teams'));
});

// contract-test: supporting surface=rest_api assertions=storage.background.complete-sealed-recovery,teams.workspace.surface-parity
test('account deletion preserves the sole pending Team output and fences later publication', async () => {
  const seed = preparedSeed();
  seed.chats[0].hashed_team_id = TEAM_HASH;
  seed.team_memberships = [{ hashed_team_id: TEAM_HASH, hashed_user_id: OWNER, status: 'active', role: 'member' }];
  seed.teams = [{ hashed_team_id: TEAM_HASH, status: 'active' }];
  seed.chat_turn_preflights[0].state = 'RUNNING';
  seed.chat_turn_preflights[0].inference_task_id = TASK_ID;
  seed.chat_recovery_outputs = [];
  const database = fakeDatabase(seed);
  const recordId = '018f8888-8888-7888-8888-888888888888';
  const output = {
    protocol_version: 1, record_id: recordId, hashed_user_id: OWNER,
    root_chat_id: CHAT_ID, target_chat_id: CHAT_ID, turn_id: TURN_ID,
    preflight_id: PREFLIGHT_ID, inference_task_id: TASK_ID,
    subject_id: 'assistant-message-1', output_kind: 'message', output_version: 1,
    message_role: 'assistant', chat_key_version: 1, sealed_payload: SEALED_OUTPUT,
  };
  await executeOperation(database, 'create_sealed_output', output);
  // Typed outputs can outlive their still-RUNNING legacy preflight; the typed
  // row itself is authoritative for the deletion gate.
  const accountDelete = { protocol_version: 1, hashed_user_id: OWNER, scope: 'account' };
  for (const state of ['PREPARING', 'PENDING']) {
    database.rows.chat_recovery_outputs[0].state = state;
    await assert.rejects(executeOperation(database, 'invalidate_deletion', accountDelete), /pending_team_recovery/);
    assert.equal(database.rows.chat_recovery_account_fences?.length ?? 0, 0);
    assert.equal(database.rows.chat_recovery_outputs[0].state, state);
  }
  database.rows.chat_recovery_outputs[0].state = 'PENDING';
  await executeOperation(database, 'persist_output_message', {
    protocol_version: 1, hashed_user_id: OWNER, device_hash: 'device-a',
    record_id: recordId, expected_messages_v: 1, encrypted_assistant_message: assistantMessage(),
  });
  assert.equal(database.rows.chat_recovery_outputs[0].state, 'ACKNOWLEDGED');
  await executeOperation(database, 'invalidate_deletion', accountDelete);
  await executeOperation(database, 'invalidate_deletion', accountDelete);
  assert.equal(database.rows.chat_recovery_account_fences.length, 1);
  assert.equal(database.rows.chat_recovery_account_fences[0].id, OWNER);
  assert.equal(database.rows.chat_recovery_outputs[0].state, 'ACKNOWLEDGED');
  await assert.rejects(executeOperation(database, 'create_sealed_output', {
    ...output, record_id: '018f9999-9999-7999-9999-999999999999', subject_id: 'assistant-message-2',
  }), /account_recovery_fenced/);
  await assert.rejects(executeOperation(database, 'prepare_preflight', prepareBody()), /account_recovery_fenced/);
  await assert.rejects(executeOperation(database, 'enqueue_inference', {
    protocol_version: 1, preflight_id: PREFLIGHT_ID, hashed_user_id: OWNER,
    device_hash: 'device-a', inference_commitment: COMMITMENT,
    inference_task_id: TASK_ID, billing_identity: BILLING_ID, outbox_id: OUTBOX_ID,
  }), /account_recovery_fenced/);
});

// contract-test: supporting surface=rest_api assertions=storage.background.complete-sealed-recovery,teams.workspace.surface-parity
test('account deletion refuses active legacy Team job or unpublished preflight', async () => {
  const seed = leasedSeed();
  seed.chats[0].hashed_team_id = TEAM_HASH;
  const database = fakeDatabase(seed);
  const accountDelete = { protocol_version: 1, hashed_user_id: OWNER, scope: 'account' };
  await assert.rejects(executeOperation(database, 'invalidate_deletion', accountDelete), /pending_team_recovery/);
  database.rows.chat_completion_recovery_jobs[0].state = 'TERMINAL';
  for (const state of ['PREPARED', 'ENQUEUED', 'RUNNING']) {
    database.rows.chat_turn_preflights[0].state = state;
    await assert.rejects(executeOperation(database, 'invalidate_deletion', accountDelete), /pending_team_recovery/);
  }
  database.rows.chat_turn_preflights[0].state = 'TERMINAL';
  const result = await executeOperation(database, 'invalidate_deletion', accountDelete);
  assert.equal(result.deleted_jobs, 1);
  assert.equal(database.rows.chat_recovery_account_fences[0].id, OWNER);
  await assert.rejects(executeOperation(database, 'create_sealed_job', {
    protocol_version: 1, job_id: JOB_ID, hashed_user_id: OWNER,
    chat_id: CHAT_ID, turn_id: TURN_ID, preflight_id: PREFLIGHT_ID,
    inference_task_id: TASK_ID, assistant_message_id: 'assistant-message-1',
    chat_key_version: 1, sealed_payload: SEALED_PAYLOAD,
  }), /account_recovery_fenced/);
});

// contract-test: supporting surface=rest_api assertions=storage.background.complete-sealed-recovery,chats.completion.recovery-takeover
test('same-chat typed discovery authorizes each row once and rechecks the next request', async () => {
  const seed = preparedSeed();
  seed.chat_recovery_outputs = Array.from({ length: 26 }, (_, index) => ({
    id: `018f8888-8888-7888-8888-${index.toString(16).padStart(12, '0')}`,
    hashed_user_id: OWNER, state: 'PENDING', deleted_at: null,
    created_at: new Date(1_862_000_000_000 + index * 1000),
    root_chat_id: CHAT_ID, target_chat_id: CHAT_ID, root_hashed_team_id: null,
    turn_id: TURN_ID, subject_id: `subject-${index}`, output_kind: 'embed',
    output_version: 1, chat_key_version: 1, payload_storage: 'inline',
  }));
  const database = fakeDatabase(seed);
  const discovery = { protocol_version: 1, hashed_user_id: OWNER, device_hash: 'device-a' };
  const listed = await executeOperation(database, 'list_pending_outputs', discovery);
  assert.deepEqual(listed.outputs.map(row => row.record_id), seed.chat_recovery_outputs.map(row => row.id));
  assert.equal(database.firstReads.filter(row => row.table === 'chats').length, 26,
    'same identity needs one current authority query per output, with no cross-row cache');
  assert.equal(listed.next_cursor, null);

  database.rows.chats[0].hashed_user_id = 'e'.repeat(64);
  assert.deepEqual((await executeOperation(database, 'list_pending_outputs', discovery)).outputs, []);
  assert.equal(database.firstReads.filter(row => row.table === 'chats').length, 52,
    'a later request must independently recheck current ownership for every row');
});

// contract-test: supporting surface=rest_api assertions=storage.background.complete-sealed-recovery,chats.completion.recovery-takeover
test('distinct-target typed discovery separately authorizes owned and foreign target chats', async () => {
  const seed = preparedSeed();
  const ownedTarget = '018f8888-8888-7888-8888-111111111111';
  const foreignTarget = '018f8888-8888-7888-8888-222222222222';
  seed.chats.push({ id: ownedTarget, hashed_user_id: OWNER },
    { id: foreignTarget, hashed_user_id: 'e'.repeat(64) });
  seed.chat_recovery_outputs = [CHAT_ID, ownedTarget, foreignTarget].map((target, index) => ({
    id: `018f8888-8888-7888-8888-${index.toString(16).padStart(12, '0')}`,
    hashed_user_id: OWNER, state: 'PENDING', deleted_at: null,
    created_at: new Date(1_862_000_000_000 + index * 1000),
    root_chat_id: CHAT_ID, target_chat_id: target, root_hashed_team_id: null,
    turn_id: TURN_ID, subject_id: `subject-${index}`, output_kind: 'message',
    output_version: 1, chat_key_version: 1, message_role: 'assistant', payload_storage: 'inline',
  }));
  const database = fakeDatabase(seed);
  const listed = await executeOperation(database, 'list_pending_outputs', {
    protocol_version: 1, hashed_user_id: OWNER, device_hash: 'device-a',
  });
  assert.deepEqual(listed.outputs.map(row => row.target_chat_id), [CHAT_ID, ownedTarget]);
  assert.deepEqual(database.firstReads.filter(row => row.table === 'chats').map(row => row.id),
    [CHAT_ID, CHAT_ID, ownedTarget, CHAT_ID, foreignTarget]);
});

// contract-test: supporting surface=rest_api assertions=storage.background.complete-sealed-recovery,teams.workspace.surface-parity
test('distinct-target typed discovery retains independent Team role and workspace admission', async () => {
  for (const role of ['member', 'viewer', 'revoked']) {
    const seed = preparedSeed();
    const otherTeam = 'e'.repeat(64);
    const target = '018f8888-8888-7888-8888-333333333333';
    seed.chats[0].hashed_team_id = TEAM_HASH;
    seed.chats.push({ id: target, hashed_team_id: otherTeam });
    seed.teams = [{ hashed_team_id: TEAM_HASH, status: 'active' }, { hashed_team_id: otherTeam, status: 'active' }];
    seed.team_memberships = [
      { hashed_team_id: TEAM_HASH, hashed_user_id: OWNER, status: 'active', role: 'member' },
      { hashed_team_id: otherTeam, hashed_user_id: OWNER, status: role === 'revoked' ? 'revoked' : 'active', role },
    ];
    seed.chat_recovery_outputs = [{
      id: JOB_ID, hashed_user_id: OWNER, state: 'PENDING', deleted_at: null,
      created_at: new Date(), root_chat_id: CHAT_ID, target_chat_id: target, root_hashed_team_id: TEAM_HASH,
      turn_id: TURN_ID, subject_id: TASK_ID, output_kind: 'message', output_version: 1,
      chat_key_version: 1, message_role: 'assistant', payload_storage: 'inline',
    }];
    const database = fakeDatabase(seed);
    const listed = await executeOperation(database, 'list_pending_outputs', {
      protocol_version: 1, hashed_user_id: OWNER, device_hash: 'device-a',
    });
    assert.deepEqual(listed.outputs, [], `${role}: a distinct target cannot reuse the root Team authority`);
    assert.equal(database.firstReads.filter(row => row.table === 'chats').length, 2);
    assert.equal(database.firstReads.filter(row => row.table === 'team_memberships').length, 2);
  }
});

// contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted,teams.workspace.surface-parity
test('discovery cursor advances past a full page of revoked Team outputs', async () => {
  const seed = preparedSeed();
  const inaccessibleChat = '018f8888-8888-7888-8888-999999999999';
  seed.chat_recovery_outputs = Array.from({ length: 101 }, (_, index) => ({
    id: `018f8888-8888-7888-8888-${index.toString(16).padStart(12, '0')}`,
    hashed_user_id: OWNER, state: 'PENDING', deleted_at: null,
    created_at: new Date(1_862_000_000_000 + index * 1000),
    root_chat_id: index < 100 ? inaccessibleChat : CHAT_ID,
    target_chat_id: index < 100 ? inaccessibleChat : CHAT_ID,
    root_hashed_team_id: index < 100 ? TEAM_HASH : null,
    turn_id: TURN_ID, subject_id: `subject-${index}`, output_kind: 'message',
    output_version: 1, chat_key_version: 1, message_role: 'assistant', payload_storage: 'inline',
  }));
  const database = fakeDatabase(seed);
  const discovery = { protocol_version: 1, hashed_user_id: OWNER, device_hash: 'device-a' };
  const first = await executeOperation(database, 'list_pending_outputs', discovery);
  assert.deepEqual(first.outputs, []);
  assert.equal(first.next_cursor.after_record_id, seed.chat_recovery_outputs[99].id);
  const second = await executeOperation(database, 'list_pending_outputs', {
    ...discovery, ...first.next_cursor,
  });
  assert.equal(second.outputs.length, 1);
  assert.equal(second.outputs[0].record_id, seed.chat_recovery_outputs[100].id);
  assert.equal(second.next_cursor, null);
});

test('account deletion invalidates an unfinished large upload without losing its object locator', async () => {
  const seed = preparedSeed();
  seed.chat_turn_preflights[0].state = 'RUNNING';
  seed.chat_turn_preflights[0].inference_task_id = TASK_ID;
  seed.chat_recovery_outputs = [];
  const database = fakeDatabase(seed);
  const recordId = '018f8888-8888-7888-8888-888888888888';
  const checksum = 'b'.repeat(64);
  const key = `chat-recovery/v2/bb/${recordId}/${checksum}.json`;
  const intent = {
    protocol_version: 1, record_id: recordId, hashed_user_id: OWNER,
    root_chat_id: CHAT_ID, target_chat_id: CHAT_ID, turn_id: TURN_ID,
    preflight_id: PREFLIGHT_ID, inference_task_id: TASK_ID,
    subject_id: JOB_ID, output_kind: 'embed', output_version: 1,
    chat_key_version: 1, payload_s3_key: key, payload_size_bytes: 300_000,
    sealed_payload_digest: checksum,
  };
  await executeOperation(database, 'prepare_sealed_output', intent);
  await executeOperation(database, 'invalidate_deletion', {
    protocol_version: 1, hashed_user_id: OWNER, scope: 'account',
  });
  assert.equal(database.rows.chat_recovery_outputs[0].state, 'DELETED');
  assert.equal(database.rows.chat_recovery_outputs[0].payload_s3_key, key);
  assert.ok(database.rows.chat_recovery_outputs[0].writer_lease_until);
  await assert.rejects(executeOperation(database, 'create_sealed_output', {
    ...intent, payload_verified_regions: ['region-a'],
  }), /account_recovery_fenced/);
});

test('typed message acknowledgement atomically commits encrypted canonical replacement', async () => {
  const seed = preparedSeed();
  seed.chat_turn_preflights[0].state = 'RUNNING';
  seed.chat_turn_preflights[0].inference_task_id = TASK_ID;
  seed.chat_recovery_outputs = [];
  const database = fakeDatabase(seed);
  const recordId = '018f8888-8888-7888-8888-888888888888';
  await executeOperation(database, 'create_sealed_output', {
    protocol_version: 1, record_id: recordId, hashed_user_id: OWNER,
    root_chat_id: CHAT_ID, target_chat_id: CHAT_ID, turn_id: TURN_ID,
    preflight_id: PREFLIGHT_ID, inference_task_id: TASK_ID,
    subject_id: 'assistant-message-1', output_kind: 'message', output_version: 1,
    chat_key_version: 1, sealed_payload: SEALED_OUTPUT,
  });
  const request = {
    protocol_version: 1, hashed_user_id: OWNER, device_hash: 'device-a', record_id: recordId,
    expected_messages_v: 1, encrypted_assistant_message: assistantMessage(),
  };
  const acknowledged = await executeOperation(database, 'persist_output_message', request);
  assert.equal(acknowledged.committed_messages_v, 2);
  assert.equal(database.rows.chat_recovery_outputs[0].sealed_payload, null);
  assert.equal(database.rows.messages.length, 2);
  const retry = await executeOperation(database, 'persist_output_message', request);
  assert.equal(retry.idempotent, true);
  assert.equal(database.rows.messages.length, 2);
});

test('typed message revision advances canonical ciphertext and rejects stale source versions', async () => {
  const seed = preparedSeed();
  seed.chat_turn_preflights[0].state = 'RUNNING';
  seed.chat_turn_preflights[0].inference_task_id = TASK_ID;
  seed.chat_recovery_outputs = [];
  seed.messages.push({ id: JOB_ID, ...assistantMessage(), assistant_source_revision: 1 });
  seed.chats[0].messages_v = 2;
  const database = fakeDatabase(seed);
  const recordId = '018f8888-8888-7888-8888-888888888888';
  await executeOperation(database, 'create_sealed_output', {
    protocol_version: 1, record_id: recordId, hashed_user_id: OWNER,
    root_chat_id: CHAT_ID, target_chat_id: CHAT_ID, turn_id: TURN_ID,
    preflight_id: PREFLIGHT_ID, inference_task_id: TASK_ID,
    subject_id: 'assistant-message-1', output_kind: 'message', output_version: 2,
    chat_key_version: 1, sealed_payload: SEALED_OUTPUT,
  });
  const newer = { ...assistantMessage(), encrypted_content: 'encrypted-assistant-v2' };
  const request = { protocol_version: 1, hashed_user_id: OWNER, device_hash: 'device-a',
    record_id: recordId, expected_messages_v: 2, encrypted_assistant_message: newer };
  const ack = await executeOperation(database, 'persist_output_message', request);
  assert.equal(ack.committed_messages_v, 3);
  assert.equal(database.rows.messages[1].encrypted_content, newer.encrypted_content);
  assert.equal(database.rows.messages[1].assistant_source_revision, 2);
  assert.equal(database.rows.chats[0].messages_v, 3);
  const staleDb = fakeDatabase({ ...seed, messages: [{ ...seed.messages[0] },
    { ...seed.messages[1], assistant_source_revision: 3 }] });
  await executeOperation(staleDb, 'create_sealed_output', {
    protocol_version: 1, record_id: recordId, hashed_user_id: OWNER,
    root_chat_id: CHAT_ID, target_chat_id: CHAT_ID, turn_id: TURN_ID,
    preflight_id: PREFLIGHT_ID, inference_task_id: TASK_ID,
    subject_id: 'assistant-message-1', output_kind: 'message', output_version: 2,
    chat_key_version: 1, sealed_payload: SEALED_OUTPUT,
  });
  await assert.rejects(executeOperation(staleDb, 'persist_output_message', request), /stale_assistant_source_revision/);
});

test('sealed child prompt commits only as a user message with its fixed identity', async () => {
  const seed = preparedSeed();
  seed.chat_turn_preflights[0].state = 'RUNNING';
  seed.chat_turn_preflights[0].inference_task_id = TASK_ID;
  seed.chat_recovery_outputs = [];
  const database = fakeDatabase(seed);
  const recordId = '018f8888-8888-7888-8888-888888888888';
  const subjectId = 'child-prompt-1';
  await executeOperation(database, 'create_sealed_output', {
    protocol_version: 1, record_id: recordId, hashed_user_id: OWNER,
    root_chat_id: CHAT_ID, target_chat_id: CHAT_ID, turn_id: TURN_ID,
    preflight_id: PREFLIGHT_ID, inference_task_id: TASK_ID,
    subject_id: subjectId, output_kind: 'message', output_version: 1,
    message_role: 'user', chat_key_version: 1, sealed_payload: SEALED_OUTPUT,
  });
  const encryptedUser = { ...assistantMessage(), client_message_id: subjectId,
    role: 'user', encrypted_content: 'client-encrypted-child-prompt' };
  const base = { protocol_version: 1, hashed_user_id: OWNER,
    device_hash: 'device-a', record_id: recordId, expected_messages_v: 1 };
  await assert.rejects(executeOperation(database, 'persist_output_message', {
    ...base, encrypted_assistant_message: { ...encryptedUser, role: 'assistant' },
  }), /message_role_mismatch/);
  const committed = await executeOperation(database, 'persist_output_message', {
    ...base, encrypted_user_message: encryptedUser,
  });
  assert.equal(committed.state, 'ACKNOWLEDGED');
  assert.equal(database.rows.messages[1].role, 'user');
  assert.equal(database.rows.messages[1].assistant_source_revision, null);
});

test('same source revision acknowledges only the exact canonical ciphertext after fenced replacement', async () => {
  const seed = preparedSeed();
  seed.chat_turn_preflights[0].state = 'RUNNING';
  seed.chat_turn_preflights[0].inference_task_id = TASK_ID;
  seed.chat_recovery_outputs = [];
  seed.messages.push({ id: JOB_ID, ...assistantMessage(), assistant_source_revision: 1,
    encrypted_content: 'older-client-ciphertext' });
  seed.chats[0].messages_v = 2;
  const database = fakeDatabase(seed);
  const recordId = '018f8888-8888-7888-8888-888888888888';
  await executeOperation(database, 'create_sealed_output', {
    protocol_version: 1, record_id: recordId, hashed_user_id: OWNER,
    root_chat_id: CHAT_ID, target_chat_id: CHAT_ID, turn_id: TURN_ID,
    preflight_id: PREFLIGHT_ID, inference_task_id: TASK_ID,
    subject_id: 'assistant-message-1', output_kind: 'message', output_version: 1,
    message_role: 'assistant', chat_key_version: 1, sealed_payload: SEALED_OUTPUT,
  });
  const replacement = { ...assistantMessage(), encrypted_content: 'sealed-output-client-ciphertext' };
  const ack = await executeOperation(database, 'persist_output_message', {
    protocol_version: 1, hashed_user_id: OWNER, device_hash: 'device-a', record_id: recordId,
    expected_messages_v: 2, encrypted_assistant_message: replacement,
  });
  assert.equal(ack.idempotent, false);
  assert.equal(ack.committed_messages_v, 3);
  assert.equal(database.rows.messages[1].encrypted_content, replacement.encrypted_content);
  assert.match(database.rows.chat_recovery_outputs[0].canonical_digest, /^[0-9a-f]{64}$/);
});

test('typed summary acknowledgement updates encrypted chat metadata and clears pending fence', async () => {
  const seed = preparedSeed();
  seed.chats[0].metadata_v = 0;
  seed.chat_turn_preflights[0].state = 'RUNNING';
  seed.chat_turn_preflights[0].inference_task_id = TASK_ID;
  seed.chat_recovery_outputs = [];
  const database = fakeDatabase(seed);
  const recordId = '018f8888-8888-7888-8888-888888888888';
  await executeOperation(database, 'create_sealed_output', {
    protocol_version: 1, record_id: recordId, hashed_user_id: OWNER,
    root_chat_id: CHAT_ID, target_chat_id: CHAT_ID, turn_id: TURN_ID,
    preflight_id: PREFLIGHT_ID, inference_task_id: TASK_ID,
    subject_id: 'assistant-message-1', output_kind: 'summary', output_version: 1,
    chat_key_version: 1, sealed_payload: SEALED_OUTPUT,
  });
  const pendingBody = { protocol_version: 1, hashed_user_id: OWNER, target_chat_id: CHAT_ID };
  assert.equal((await executeOperation(database, 'has_pending_chat_outputs', pendingBody)).has_pending, true);
  const acknowledged = await executeOperation(database, 'persist_output_summary', {
    protocol_version: 1, hashed_user_id: OWNER, device_hash: 'device-a', record_id: recordId,
    expected_metadata_v: 0, encrypted_summary: 'encrypted summary',
  });
  assert.equal(acknowledged.committed_metadata_v, 1);
  assert.equal(database.rows.chats[0].encrypted_chat_summary, 'encrypted summary');
  database.rows.chat_turn_preflights[0].state = 'TERMINAL';
  assert.equal((await executeOperation(database, 'has_pending_chat_outputs', pendingBody)).has_pending, false);
});

test('checkpoint acknowledgement requires matching canonical client ciphertext and boundary', async () => {
  const seed = preparedSeed();
  seed.chat_turn_preflights[0].state = 'RUNNING';
  seed.chat_turn_preflights[0].inference_task_id = TASK_ID;
  seed.chat_recovery_outputs = [];
  seed.chat_compression_checkpoints = [];
  const database = fakeDatabase(seed);
  const recordId = '018f8888-8888-7888-8888-888888888888';
  await executeOperation(database, 'create_sealed_output', {
    protocol_version: 1, record_id: recordId, hashed_user_id: OWNER,
    root_chat_id: CHAT_ID, target_chat_id: CHAT_ID, turn_id: TURN_ID,
    preflight_id: PREFLIGHT_ID, inference_task_id: TASK_ID,
    subject_id: JOB_ID, output_kind: 'checkpoint', output_version: 1,
    chat_key_version: 1, sealed_payload: SEALED_OUTPUT,
  });
  const ack = {
    protocol_version: 1, hashed_user_id: OWNER, device_hash: 'device-a', record_id: recordId,
    encrypted_summary: 'encrypted-summary', compressed_up_to_message_id: 'older-message-id',
  };
  await assert.rejects(executeOperation(database, 'acknowledge_output_checkpoint', ack), /canonical_checkpoint_mismatch/);
  database.rows.chat_compression_checkpoints.push({
    id: JOB_ID, chat_id: CHAT_ID, hashed_user_id: OWNER,
    encrypted_summary: 'encrypted-summary', compressed_up_to_message_id: 'older-message-id',
    covered_message_ids: ['message-a', 'message-b'],
  });
  ack.covered_message_ids = ['message-a'];
  await assert.rejects(executeOperation(database, 'acknowledge_output_checkpoint', ack), /canonical_checkpoint_mismatch/);
  ack.covered_message_ids = ['message-a', 'message-b'];
  const result = await executeOperation(database, 'acknowledge_output_checkpoint', ack);
  assert.equal(result.state, 'ACKNOWLEDGED');
  assert.equal(database.rows.chat_recovery_outputs[0].sealed_payload, null);
});

// contract-test: direct surface=rest_api assertions=storage.background.complete-sealed-recovery
test('embed and diff recovery acknowledge only after canonical encrypted rows exist', async () => {
  const seed = preparedSeed();
  seed.chat_turn_preflights[0].state = 'RUNNING';
  seed.chat_turn_preflights[0].inference_task_id = TASK_ID;
  seed.chat_recovery_outputs = [];
  seed.embeds = [];
  seed.embed_diffs = [];
  seed.embed_keys = [];
  const database = fakeDatabase(seed);
  const embedId = '018f8888-8888-7888-8888-888888888888';
  const diffId = '018f9999-9999-7999-8999-999999999999';
  for (const [recordId, kind] of [[embedId, 'embed'], [diffId, 'diff']]) {
    await executeOperation(database, 'create_sealed_output', {
      protocol_version: 1, record_id: recordId, hashed_user_id: OWNER,
      root_chat_id: CHAT_ID, target_chat_id: CHAT_ID, turn_id: TURN_ID,
      preflight_id: PREFLIGHT_ID, inference_task_id: TASK_ID,
      subject_id: embedId, output_kind: kind, output_version: 2,
      chat_key_version: 1, sealed_payload: SEALED_OUTPUT,
    });
  }
  const request = (record_id, canonical_digest) => ({
    protocol_version: 1, hashed_user_id: OWNER, device_hash: 'device-a', record_id, canonical_digest,
  });
  const embedDigest = sha256('client-encrypted-embed');
  const diffDigest = sha256(JSON.stringify([null, 'client-encrypted-patch']));
  await assert.rejects(executeOperation(database, 'acknowledge_output_embed', request(embedId, embedDigest)), /canonical_embed_missing/);
  database.rows.embeds.push({ embed_id: embedId, hashed_user_id: OWNER, hashed_chat_id: sha256(CHAT_ID),
    version_number: 2, encrypted_content: 'client-encrypted-embed' });
  await assert.rejects(executeOperation(database, 'acknowledge_output_embed', request(embedId, embedDigest)), /canonical_embed_key_missing/);
  database.rows.embed_keys.push(
    { hashed_embed_id: sha256(embedId), hashed_user_id: OWNER, key_type: 'master', encrypted_embed_key: 'master-wrapper' },
    { hashed_embed_id: sha256(embedId), hashed_user_id: OWNER, key_type: 'chat', hashed_chat_id: sha256(CHAT_ID), encrypted_embed_key: 'chat-wrapper' },
  );
  await assert.rejects(executeOperation(database, 'acknowledge_output_embed', request(embedId, sha256('wrong'))), /canonical_output_mismatch/);
  const beforeAckLocks = database.lockEvents.length;
  const embedAck = await executeOperation(database, 'acknowledge_output_embed', request(embedId, embedDigest));
  assert.equal(embedAck.state, 'ACKNOWLEDGED');
  const ackLocks = database.lockEvents.slice(beforeAckLocks);
  assert.ok(ackLocks.indexOf(`advisory:embed:${embedId}`) >= 0
    && ackLocks.indexOf(`advisory:embed:${embedId}`) < ackLocks.indexOf('row:chat_recovery_outputs'),
  'the ACK takes the writer-compatible embed lock before the output row lock');
  await assert.rejects(executeOperation(database, 'acknowledge_output_embed', request(embedId, sha256('wrong'))), /canonical_output_mismatch/);
  await assert.rejects(executeOperation(database, 'acknowledge_output_embed', request(diffId, diffDigest)), /canonical_diff_missing/);
  database.rows.embed_diffs.push({ embed_id: embedId, version_number: 2,
    hashed_user_id: OWNER, encrypted_patch: 'client-encrypted-patch' });
  const diffAck = await executeOperation(database, 'acknowledge_output_embed', request(diffId, diffDigest));
  assert.equal(diffAck.state, 'ACKNOWLEDGED');
  const diffStatus = await executeOperation(database, 'get_output_status', {
    protocol_version: 1, hashed_user_id: OWNER, device_hash: 'device-a', record_id: diffId,
  });
  assert.equal(diffStatus.canonical_verified, true);
  assert.equal(diffStatus.canonical_source, 'version_row');
  assert.equal(database.rows.chat_recovery_outputs.every((row) => row.sealed_payload === null), true);
});

// contract-test: supporting surface=rest_api assertions=chats.completion.recovery-takeover,storage.background.complete-sealed-recovery
test('owner output status proves an acknowledged embed still has canonical encrypted bytes', async () => {
  const seed = preparedSeed();
  seed.chat_turn_preflights[0].state = 'RUNNING';
  seed.chat_turn_preflights[0].inference_task_id = TASK_ID;
  seed.chat_recovery_outputs = [];
  seed.embeds = [];
  seed.embed_keys = [];
  const database = fakeDatabase(seed);
  const recordId = '018f8888-8888-7888-8888-888888888888';
  const subjectId = '018f9999-9999-7999-8999-999999999999';
  await executeOperation(database, 'create_sealed_output', {
    protocol_version: 1, record_id: recordId, hashed_user_id: OWNER,
    root_chat_id: CHAT_ID, target_chat_id: CHAT_ID, turn_id: TURN_ID,
    preflight_id: PREFLIGHT_ID, inference_task_id: TASK_ID,
    subject_id: subjectId, output_kind: 'embed', output_version: 2,
    chat_key_version: 1, sealed_payload: SEALED_OUTPUT,
  });
  const request = { protocol_version: 1, record_id: recordId,
    hashed_user_id: OWNER, device_hash: 'device-a' };
  const pending = await executeOperation(database, 'get_output_status', request);
  assert.equal(pending.state, 'PENDING');
  assert.equal(pending.canonical_verified, false);
  assert.equal(pending.canonical_digest, null);
  assert.equal(pending.subject_id, subjectId);
  assert.equal(pending.turn_id, TURN_ID);

  const ciphertext = 'client-encrypted-embed';
  const canonicalDigest = sha256(ciphertext);
  database.rows.embeds.push({ embed_id: subjectId, hashed_user_id: OWNER,
    hashed_chat_id: sha256(CHAT_ID), version_number: 2, encrypted_content: ciphertext });
  database.rows.embed_keys.push(
    { hashed_embed_id: sha256(subjectId), hashed_user_id: OWNER,
      key_type: 'master', encrypted_embed_key: 'master-wrapper' },
    { hashed_embed_id: sha256(subjectId), hashed_user_id: OWNER,
      key_type: 'chat', hashed_chat_id: sha256(CHAT_ID), encrypted_embed_key: 'chat-wrapper' },
  );
  await executeOperation(database, 'acknowledge_output_embed', {
    ...request, canonical_digest: canonicalDigest,
  });
  const acknowledged = await executeOperation(database, 'get_output_status', request);
  assert.equal(acknowledged.state, 'ACKNOWLEDGED');
  assert.equal(acknowledged.canonical_digest, canonicalDigest);
  assert.equal(acknowledged.canonical_verified, true);
  assert.equal(acknowledged.canonical_source, 'head');
  assert.equal(acknowledged.output_kind, 'embed');
  assert.equal(acknowledged.output_version, 2);
  assert.equal(Object.hasOwn(acknowledged, 'sealed_payload'), false);
  assert.equal(Object.hasOwn(acknowledged, 'payload_s3_key'), false);

  database.rows.embeds[0].encrypted_content = 'changed-ciphertext';
  assert.equal((await executeOperation(database, 'get_output_status', request)).canonical_verified, false);
  database.rows.embeds[0].encrypted_content = ciphertext;
  await assert.rejects(executeOperation(database, 'get_output_status', {
    ...request, hashed_user_id: 'another-owner',
  }), /recovery_output_not_found/);
  database.rows.chat_recovery_outputs[0].deleted_at = '2040-01-01T00:00:00Z';
  await assert.rejects(executeOperation(database, 'get_output_status', request), /recovery_output_not_found/);
});

const selectedImageFiles = [
  { bucket: 'chatfiles', key: 'uploads/selected-image/original.encrypted' },
  { bucket: 'chatfiles', key: 'uploads/selected-image/preview.encrypted' },
];
const selectedImageOutput = (overrides = {}) => ({
  protocol_version: 1, record_id: '018fdddd-dddd-7ddd-8ddd-dddddddddddd', hashed_user_id: OWNER,
  root_chat_id: CHAT_ID, target_chat_id: CHAT_ID, turn_id: TURN_ID,
  preflight_id: PREFLIGHT_ID, inference_task_id: TASK_ID,
  subject_id: JOB_ID, output_kind: 'embed', output_version: 2,
  chat_key_version: 1, sealed_payload: SEALED_OUTPUT, s3_file_keys: selectedImageFiles,
  hashed_message_id: sha256('user-message-1'), ...overrides,
});
const selectedImageSeed = () => {
  const seed = preparedSeed();
  seed.chat_turn_preflights[0].state = 'RUNNING';
  seed.chat_turn_preflights[0].inference_task_id = TASK_ID;
  seed.chat_recovery_outputs = [];
  seed.embeds = [{ embed_id: JOB_ID, hashed_user_id: OWNER, hashed_chat_id: sha256(CHAT_ID),
    version_number: 2, encrypted_content: 'client-encrypted-image', s3_file_keys: null, hashed_message_id: sha256('user-message-1') }];
  seed.embed_keys = [
    { hashed_embed_id: sha256(JOB_ID), hashed_user_id: OWNER, key_type: 'master', encrypted_embed_key: 'master-wrapper' },
    { hashed_embed_id: sha256(JOB_ID), hashed_user_id: OWNER, key_type: 'chat', hashed_chat_id: sha256(CHAT_ID), encrypted_embed_key: 'chat-wrapper' },
  ];
  return seed;
};
const selectedImageAck = (overrides = {}) => ({
  protocol_version: 1, hashed_user_id: OWNER, device_hash: 'device-a',
  record_id: selectedImageOutput().record_id, canonical_digest: sha256('client-encrypted-image'), ...overrides,
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,storage.background.complete-sealed-recovery
test('selected storage metadata rejects malformed unbounded or duplicate descriptors in single and batch saves', async () => {
  const invalid = [
    {}, JSON.stringify(selectedImageFiles), [null], [{}], [{ bucket: 'other', key: 'object' }],
    [{ bucket: 'chatfiles', key: '' }], [{ bucket: 'chatfiles', key: '  ' }],
    [{ bucket: 'chatfiles', key: 42 }], [{ bucket: 'chatfiles', key: 'x'.repeat(4097) }],
    [{ bucket: 'chatfiles', key: 'object', url: 'https://private.invalid' }],
    [selectedImageFiles[0], selectedImageFiles[0]],
    Array.from({ length: 65 }, (_, index) => ({ bucket: 'chatfiles', key: `object-${index}` })),
  ];
  for (const batch of [false, true]) {
    for (const refs of invalid) {
      const database = fakeDatabase(selectedImageSeed());
      const output = selectedImageOutput({ s3_file_keys: refs });
      await assert.rejects(executeOperation(database, batch ? 'create_sealed_outputs' : 'create_sealed_output',
        batch ? { protocol_version: 1, outputs: [output] } : output), /invalid_output_s3_file_keys/);
      assert.deepEqual(database.rows.chat_recovery_outputs, []);
    }
  }
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,storage.background.complete-sealed-recovery
test('selected storage metadata has strict retry equality including legacy null and explicit clear', async () => {
  for (const batch of [false, true]) {
    const database = fakeDatabase(selectedImageSeed());
    const output = selectedImageOutput({ content_commitment: COMMITMENT });
    const save = (value) => executeOperation(database, batch ? 'create_sealed_outputs' : 'create_sealed_output',
      batch ? { protocol_version: 1, outputs: [value] } : value);
    await save(output);
    await save({ ...output, s3_file_keys: selectedImageFiles.map(({ bucket, key }) => ({ key, bucket })) });
    for (const refs of [null, undefined, [], [selectedImageFiles[0]], [...selectedImageFiles].reverse()]) {
      await assert.rejects(save({ ...output, s3_file_keys: refs,
        sealed_payload: JSON.stringify({ ...JSON.parse(SEALED_OUTPUT), ciphertext: b64(17, 6) }) }), /sealed_output_mismatch/);
    }
    assert.deepEqual(JSON.parse(database.rows.chat_recovery_outputs[0].s3_file_keys), selectedImageFiles);
    const randomizedRetry = { ...output, sealed_payload: JSON.stringify({ ...JSON.parse(SEALED_OUTPUT), ciphertext: b64(17, 6) }) };
    await save(randomizedRetry);
    assert.equal(database.rows.chat_recovery_outputs[0].sealed_payload, SEALED_OUTPUT);
  }
  for (const initial of [undefined, null, []]) {
    const database = fakeDatabase(selectedImageSeed());
    const output = selectedImageOutput({ s3_file_keys: initial });
    await executeOperation(database, 'create_sealed_output', output);
    await executeOperation(database, 'create_sealed_output', { ...output, s3_file_keys: initial == null ? null : [] });
    await assert.rejects(executeOperation(database, 'create_sealed_output', {
      ...output, s3_file_keys: initial == null ? [] : null,
    }), /sealed_output_mismatch/);
  }
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,storage.background.complete-sealed-recovery
test('selected storage metadata accepts exact bounds and participates in atomic batch rollback', async () => {
  const refs = Array.from({ length: 64 }, (_, index) => ({ bucket: 'chatfiles', key: `${index}-` + 'x'.repeat(4093) }));
  const database = fakeDatabase(selectedImageSeed());
  await executeOperation(database, 'create_sealed_output', selectedImageOutput({ s3_file_keys: refs }));
  assert.deepEqual(JSON.parse(database.rows.chat_recovery_outputs[0].s3_file_keys), refs);
  const other = fakeDatabase(selectedImageSeed());
  await assert.rejects(executeOperation(other, 'create_sealed_outputs', { protocol_version: 1, outputs: [
    selectedImageOutput(), selectedImageOutput({ record_id: TASK_ID, s3_file_keys: [{ bucket: 'wrong', key: 'object' }] }),
  ] }), /invalid_output_s3_file_keys/);
  assert.deepEqual(other.rows.chat_recovery_outputs, []);
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,storage.background.complete-sealed-recovery
test('selected storage metadata is immutable across external writer preparation and finalization', async () => {
  const database = fakeDatabase(selectedImageSeed());
  const output = selectedImageOutput();
  delete output.sealed_payload;
  Object.assign(output, { payload_s3_key: `chat-recovery/v2/bb/${output.record_id}/${COMMITMENT}.json`,
    payload_size_bytes: 300000, sealed_payload_digest: COMMITMENT });
  await executeOperation(database, 'prepare_sealed_output', output);
  await assert.rejects(executeOperation(database, 'create_sealed_output', {
    ...output, s3_file_keys: [], payload_verified_regions: ['eu'],
  }), /sealed_output_mismatch/);
  assert.equal(database.rows.chat_recovery_outputs[0].state, 'PREPARING');
  await executeOperation(database, 'create_sealed_output', { ...output, payload_verified_regions: ['eu'] });
  assert.equal(database.rows.chat_recovery_outputs[0].state, 'PENDING');
  assert.deepEqual(JSON.parse(database.rows.chat_recovery_outputs[0].s3_file_keys), selectedImageFiles);
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,storage.background.complete-sealed-recovery
test('canonical head reuse promotes selected dependencies before ACK without exposing server metadata', async () => {
  const database = fakeDatabase(selectedImageSeed());
  await executeOperation(database, 'create_sealed_output', selectedImageOutput());
  const statusRequest = selectedImageAck();
  delete statusRequest.canonical_digest;
  const status = await executeOperation(database, 'get_output_status', statusRequest);
  assert.equal(Object.hasOwn(status, 's3_file_keys'), false);
  await executeOperation(database, 'acknowledge_output_embed', selectedImageAck());
  assert.deepEqual(JSON.parse(database.rows.embeds[0].s3_file_keys), selectedImageFiles);
  const row = database.rows.chat_recovery_outputs[0];
  assert.equal(row.state, 'ACKNOWLEDGED');
  assert.equal(row.sealed_payload, null);
  assert.deepEqual(JSON.parse(row.s3_file_keys), selectedImageFiles);
  database.rows.embeds[0].version_number = 3;
  database.rows.embeds[0].encrypted_content = 'advanced-head';
  database.rows.embeds[0].s3_file_keys = JSON.stringify([{ bucket: 'chatfiles', key: 'advanced-object' }]);
  const retry = await executeOperation(database, 'acknowledge_output_embed', selectedImageAck());
  assert.equal(retry.idempotent, true);
  assert.deepEqual(JSON.parse(database.rows.embeds[0].s3_file_keys), [{ bucket: 'chatfiles', key: 'advanced-object' }]);
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,storage.background.complete-sealed-recovery
test('legacy null selected metadata preserves canonical dependencies while explicit empty clears them', async () => {
  for (const refs of [undefined, null, []]) {
    const seed = selectedImageSeed();
    seed.embeds[0].s3_file_keys = JSON.stringify(selectedImageFiles);
    const database = fakeDatabase(seed);
    await executeOperation(database, 'create_sealed_output', selectedImageOutput({ s3_file_keys: refs }));
    await executeOperation(database, 'acknowledge_output_embed', selectedImageAck());
    assert.deepEqual(JSON.parse(database.rows.embeds[0].s3_file_keys), refs == null ? selectedImageFiles : []);
  }
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,storage.background.complete-sealed-recovery
test('selected dependency promotion fails closed on owner chat subject version digest and wrapper mismatches', async () => {
  const cases = [
    [seed => { seed.embeds[0].hashed_user_id = 'f'.repeat(64); }, {}, /canonical_embed_missing/],
    [seed => { seed.embeds[0].hashed_chat_id = sha256(TASK_ID); }, {}, /canonical_embed_missing/],
    [seed => { seed.embeds[0].hashed_message_id = sha256('other-message'); }, {}, /canonical_output_mismatch/],
    [seed => { seed.embeds[0].embed_id = TASK_ID; }, {}, /canonical_embed_missing/],
    [seed => { seed.embeds[0].version_number = 1; }, {}, /canonical_embed_missing/],
    [seed => { seed.embeds[0].version_number = 3; }, {}, /canonical_embed_head_advanced/],
    [() => {}, { canonical_digest: sha256('wrong-ciphertext') }, /canonical_output_mismatch/],
    [() => {}, { hashed_user_id: 'f'.repeat(64) }, /recovery_output_not_found/],
    [seed => { seed.embed_keys = seed.embed_keys.filter(key => key.key_type !== 'master'); }, {}, /canonical_embed_key_missing/],
    [seed => { seed.embed_keys[1].hashed_chat_id = sha256(TASK_ID); }, {}, /canonical_embed_key_missing/],
    [seed => { seed.embed_keys[0].hashed_user_id = 'f'.repeat(64); }, {}, /canonical_embed_key_missing/],
  ];
  for (const [change, request, error] of cases) {
    const seed = selectedImageSeed();
    change(seed);
    const database = fakeDatabase(seed);
    await executeOperation(database, 'create_sealed_output', selectedImageOutput());
    await assert.rejects(executeOperation(database, 'acknowledge_output_embed', selectedImageAck(request)), error);
    assert.equal(database.rows.embeds[0].s3_file_keys, null);
    assert.equal(database.rows.chat_recovery_outputs[0].state, 'PENDING');
    assert.equal(database.rows.chat_recovery_outputs[0].sealed_payload, SEALED_OUTPUT);
  }
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,storage.background.complete-sealed-recovery
test('historical version ACK retains selected dependencies without replacing advanced head or expiring them', async () => {
  const seed = selectedImageSeed();
  seed.embeds[0].version_number = 3;
  seed.embeds[0].s3_file_keys = JSON.stringify([{ bucket: 'chatfiles', key: 'current-object' }]);
  seed.embed_diffs = [{ embed_id: JOB_ID, hashed_user_id: OWNER, version_number: 2,
    encrypted_patch: 'historical-patch' }];
  const database = fakeDatabase(seed);
  await executeOperation(database, 'create_sealed_output', selectedImageOutput());
  await executeOperation(database, 'acknowledge_output_embed', selectedImageAck({ canonical_source: 'version_row',
    canonical_digest: testing.digest([null, 'historical-patch']) }));
  await executeOperation(database, 'cleanup_expired', { protocol_version: 1 }, new Date('2040-01-01T00:00:00Z'));
  assert.deepEqual(JSON.parse(database.rows.embeds[0].s3_file_keys), [{ bucket: 'chatfiles', key: 'current-object' }]);
  assert.deepEqual(JSON.parse(database.rows.chat_recovery_outputs[0].s3_file_keys), selectedImageFiles);
  assert.equal(database.rows.chat_recovery_outputs[0].state, 'ACKNOWLEDGED');
  assert.equal(database.rows.chat_recovery_outputs[0].sealed_payload, null);
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,storage.background.complete-sealed-recovery
test('selected dependencies and ACK commit atomically and retry after a failed ACK write', async () => {
  const database = fakeDatabase(selectedImageSeed(), { operation: 'update', table: 'chat_recovery_outputs' });
  await executeOperation(database, 'create_sealed_output', selectedImageOutput());
  await assert.rejects(executeOperation(database, 'acknowledge_output_embed', selectedImageAck()), /injected update/);
  assert.equal(database.rows.embeds[0].s3_file_keys, null);
  assert.equal(database.rows.chat_recovery_outputs[0].state, 'PENDING');
  assert.equal(database.rows.chat_recovery_outputs[0].sealed_payload, SEALED_OUTPUT);
  await executeOperation(database, 'acknowledge_output_embed', selectedImageAck());
  assert.deepEqual(JSON.parse(database.rows.embeds[0].s3_file_keys), selectedImageFiles);
  assert.equal(database.rows.chat_recovery_outputs[0].state, 'ACKNOWLEDGED');
});

test('a progressed embed head acknowledges only against its immutable historical version row', async () => {
  const seed = preparedSeed();
  seed.chat_turn_preflights[0].state = 'RUNNING';
  seed.chat_turn_preflights[0].inference_task_id = TASK_ID;
  seed.chat_recovery_outputs = [];
  seed.embeds = [{ embed_id: JOB_ID, hashed_user_id: OWNER, hashed_chat_id: sha256(CHAT_ID),
    version_number: 3, encrypted_content: 'newer-head-ciphertext' }];
  seed.embed_diffs = [{ embed_id: JOB_ID, hashed_user_id: OWNER,
    version_number: 2, encrypted_patch: 'historical-patch-ciphertext' }];
  seed.embed_keys = [
    { hashed_embed_id: sha256(JOB_ID), hashed_user_id: OWNER, key_type: 'master', encrypted_embed_key: 'master-wrapper' },
    { hashed_embed_id: sha256(JOB_ID), hashed_user_id: OWNER, key_type: 'chat', hashed_chat_id: sha256(CHAT_ID), encrypted_embed_key: 'chat-wrapper' },
  ];
  const database = fakeDatabase(seed);
  const recordId = '018fdddd-dddd-7ddd-8ddd-dddddddddddd';
  await executeOperation(database, 'create_sealed_output', {
    protocol_version: 1, record_id: recordId, hashed_user_id: OWNER,
    root_chat_id: CHAT_ID, target_chat_id: CHAT_ID, turn_id: TURN_ID,
    preflight_id: PREFLIGHT_ID, inference_task_id: TASK_ID,
    subject_id: JOB_ID, output_kind: 'embed', output_version: 2,
    chat_key_version: 1, sealed_payload: SEALED_OUTPUT,
  });
  const base = { protocol_version: 1, hashed_user_id: OWNER,
    device_hash: 'device-a', record_id: recordId };
  await assert.rejects(executeOperation(database, 'acknowledge_output_embed', {
    ...base, canonical_digest: sha256('newer-head-ciphertext'), canonical_source: 'head',
  }), /canonical_embed_head_advanced/);
  await assert.rejects(executeOperation(database, 'acknowledge_output_embed', {
    ...base, canonical_digest: sha256('newer-head-ciphertext'), canonical_source: 'version_row',
  }), /canonical_output_mismatch/);
  const acknowledged = await executeOperation(database, 'acknowledge_output_embed', {
    ...base, canonical_digest: sha256(JSON.stringify([null, 'historical-patch-ciphertext'])),
    canonical_source: 'version_row',
  });
  assert.equal(acknowledged.state, 'ACKNOWLEDGED');
});

test('child archive markers require sealed delivery, the exact continuation task, and canonical acknowledgement', async () => {
  const seed = preparedSeed();
  const childId = '018faaaa-aaaa-7aaa-8aaa-aaaaaaaaaaaa';
  const batchId = '018fbbbb-bbbb-7bbb-8bbb-bbbbbbbbbbbb';
  const continuationId = '018fcccc-cccc-7ccc-8ccc-cccccccccccc';
  seed.chats.push({ id: childId, hashed_user_id: OWNER, parent_id: CHAT_ID, is_sub_chat: true,
    encrypted_chat_key: null });
  seed.sub_chat_orchestrations = [{ id: JOB_ID, hashed_user_id: OWNER, root_chat_id: CHAT_ID }];
  seed.sub_chat_orchestration_children = [{ child_chat_id: childId, orchestration_id: JOB_ID,
    batch_id: batchId, state: 'completed' }];
  seed.sub_chat_orchestration_batches = [{ id: batchId, parent_chat_id: CHAT_ID,
    continuation_task_id: continuationId, continuation_dispatched_at: new Date() }];
  seed.chat_recovery_outputs = [{ id: '018fdddd-dddd-7ddd-8ddd-dddddddddddd',
    hashed_user_id: OWNER, target_chat_id: childId, output_kind: 'message', state: 'PENDING', deleted_at: null }];
  const database = fakeDatabase(seed);
  const base = { protocol_version: 1, hashed_user_id: OWNER,
    child_chat_id: childId, root_chat_id: CHAT_ID };
  const canonicalBase = { protocol_version: 1, hashed_user_id: OWNER, child_chat_id: childId };
  await assert.rejects(executeOperation(database, 'mark_child_canonical_acknowledged', canonicalBase), /child_key_not_acknowledged/);
  await executeOperation(database, 'mark_child_result_delivered', base);
  assert.ok(database.rows.chats[1].child_result_delivered_at);
  await assert.rejects(executeOperation(database, 'mark_child_parent_consumed', {
    ...base, continuation_task_id: TASK_ID,
  }), /child_parent_not_consumed/);
  await executeOperation(database, 'mark_child_parent_consumed', {
    ...base, continuation_task_id: continuationId,
  });
  assert.ok(database.rows.chats[1].child_parent_consumed_at);
  database.rows.chats[1].encrypted_chat_key = 'client-wrapped-key';
  await assert.rejects(executeOperation(database, 'mark_child_canonical_acknowledged', canonicalBase), /child_canonical_ack_pending/);
  database.rows.chat_recovery_outputs[0].state = 'ACKNOWLEDGED';
  await executeOperation(database, 'mark_child_canonical_acknowledged', canonicalBase);
  assert.ok(database.rows.chats[1].child_canonical_acknowledged_at);
});

test('unacknowledged technical failure alerts replay until an exact idempotent acknowledgement', async () => {
  const now = new Date('2029-01-02T00:00:00Z');
  const database = fakeDatabase({
    chat_turn_preflights: [{
      id: PREFLIGHT_ID,
      inference_task_id: TASK_ID,
      chat_id: CHAT_ID,
      user_message_id: 'user-message-1',
      state: 'FAILED',
      failed_at: new Date('2029-01-01T00:00:00Z'),
      failure_category: 'claim_expired',
      failure_alert_pending_at: new Date('2029-01-01T00:00:00Z'),
      failure_alert_queued_at: null,
    }],
    chat_completion_recovery_jobs: [],
    chat_inference_outbox: [],
  });

  const disabled = await executeOperation(database, 'cleanup_expired', { protocol_version: 1 }, now);
  assert.deepEqual(disabled.failure_alert_candidates, []);
  const cleanupBody = { protocol_version: 1, failure_alerts_enabled: true };
  const first = await executeOperation(database, 'cleanup_expired', cleanupBody, now);
  const replay = await executeOperation(database, 'cleanup_expired', cleanupBody, now);
  assert.deepEqual(first.failure_alert_candidates, replay.failure_alert_candidates);
  assert.deepEqual(first.failure_alert_candidates, [{
    preflight_id: PREFLIGHT_ID,
    inference_task_id: TASK_ID,
    chat_id: CHAT_ID,
    user_message_id: 'user-message-1',
    failure_category: 'claim_expired',
  }]);

  const acknowledged = await executeOperation(database, 'acknowledge_failure_alert', {
    protocol_version: 1,
    preflight_id: PREFLIGHT_ID,
    inference_task_id: TASK_ID,
    failure_category: 'claim_expired',
  }, now);
  const duplicate = await executeOperation(database, 'acknowledge_failure_alert', {
    protocol_version: 1,
    preflight_id: PREFLIGHT_ID,
    inference_task_id: TASK_ID,
    failure_category: 'claim_expired',
  }, new Date(now.getTime() + 1000));
  assert.deepEqual(acknowledged, { preflight_id: PREFLIGHT_ID, acknowledged: true, idempotent: false });
  assert.deepEqual(duplicate, { preflight_id: PREFLIGHT_ID, acknowledged: false, idempotent: true });
  assert.deepEqual(
    (await executeOperation(database, 'cleanup_expired', cleanupBody, now)).failure_alert_candidates,
    [],
  );
});

test('failure alert replay includes future technical categories and excludes expected outcomes', async () => {
  const technical = [
    'claim_expired', 'dispatch_failed', 'runtime_error', 'soft_time_limit',
    'unhandled_error', 'worker_timeout', 'future_transport_error',
  ];
  const rows = [...technical, 'user_cancelled', 'policy_rejection'].map((failureCategory, index) => ({
    id: `018f1111-1111-7111-8111-11111111111${index}`,
    inference_task_id: `018f2222-2222-7222-8222-22222222222${index}`,
    chat_id: CHAT_ID,
    user_message_id: `user-message-${index}`,
    state: 'FAILED',
    failed_at: new Date('2029-01-01T00:00:00Z'),
    failure_category: failureCategory,
    failure_alert_pending_at: new Date('2029-01-01T00:00:00Z'),
    failure_alert_queued_at: null,
  }));
  const database = fakeDatabase({
    chat_turn_preflights: rows,
    chat_completion_recovery_jobs: [],
    chat_inference_outbox: [],
  });

  const result = await executeOperation(database, 'cleanup_expired', {
    protocol_version: 1, failure_alerts_enabled: true,
  }, new Date('2029-01-02T00:00:00Z'));
  assert.deepEqual(
    result.failure_alert_candidates.map((candidate) => candidate.failure_category).sort(),
    [...technical].sort(),
  );
});

test('sealed recovery survives cleanup and expiring sealed jobs cannot become later timeout alerts', async () => {
  const now = new Date('2029-01-08T00:00:00Z');
  const seed = leasedSeed(new Date('2029-01-01T00:00:00Z'));
  seed.chat_turn_preflights[0].expires_at = new Date('2029-01-02T00:00:00Z');
  seed.chat_turn_preflights[0].inference_task_id = TASK_ID;
  seed.chat_turn_preflights[0].user_message_id = 'user-message-1';
  seed.chat_completion_recovery_jobs[0].expires_at = now;
  const database = fakeDatabase(seed);

  const cleanupBody = { protocol_version: 1, failure_alerts_enabled: true };
  const result = await executeOperation(database, 'cleanup_expired', cleanupBody, now);
  assert.equal(result.failed_inferences, 0);
  assert.equal(result.expired_jobs, 0);
  assert.deepEqual(result.failure_alert_candidates, []);
  assert.equal(database.rows.chat_turn_preflights[0].state, 'ABANDONED');
  assert.equal(database.rows.chat_completion_recovery_jobs.length, 1);
  const later = await executeOperation(
    database, 'cleanup_expired', cleanupBody, new Date(now.getTime() + 60_000),
  );
  assert.deepEqual(later.failure_alert_candidates, []);
});

test('cleanup alerts expired enqueued work but excludes prepared abandonment and rejects stale acknowledgements', async () => {
  const now = new Date('2029-01-02T00:00:00Z');
  const preparedId = '018faaaa-aaaa-7aaa-8aaa-aaaaaaaaaaaa';
  const database = fakeDatabase({
    chat_turn_preflights: [
      {
        id: preparedId, state: 'PREPARED', chat_id: CHAT_ID, user_message_id: 'prepared-message',
        expires_at: now, inference_task_id: null,
      },
      {
        id: PREFLIGHT_ID, state: 'ENQUEUED', chat_id: CHAT_ID, user_message_id: 'user-message-1',
        expires_at: now, inference_task_id: TASK_ID, outbox_id: OUTBOX_ID,
      },
    ],
    chat_completion_recovery_jobs: [],
    chat_inference_outbox: [{ id: OUTBOX_ID, preflight_id: PREFLIGHT_ID, state: 'PENDING' }],
  });

  const result = await executeOperation(
    database, 'cleanup_expired', { protocol_version: 1, failure_alerts_enabled: true }, now,
  );
  assert.equal(database.rows.chat_turn_preflights.find((row) => row.id === preparedId).state, 'ABANDONED');
  assert.equal(database.rows.chat_turn_preflights.find((row) => row.id === PREFLIGHT_ID).state, 'FAILED');
  assert.deepEqual(result.failure_alert_candidates.map((row) => row.preflight_id), [PREFLIGHT_ID]);
  await assert.rejects(
    executeOperation(database, 'acknowledge_failure_alert', {
      protocol_version: 1,
      preflight_id: PREFLIGHT_ID,
      inference_task_id: '018f9999-9999-7999-8999-999999999999',
      failure_category: 'claim_expired',
    }, now),
    (error) => error instanceof ProtocolError && error.code === 'failure_alert_not_found',
  );
  await assert.rejects(
    executeOperation(database, 'acknowledge_failure_alert', {
      protocol_version: 1,
      preflight_id: preparedId,
      inference_task_id: TASK_ID,
      failure_category: 'claim_expired',
    }, now),
    (error) => error instanceof ProtocolError && error.code === 'failure_alert_not_found',
  );
});

test('chat deletion invalidates recovery state and rejects a late sealed job', async () => {
  const seed = leasedSeed();
  seed.chat_recovery_outputs = [{
    id: '018f8888-8888-7888-8888-888888888888', hashed_user_id: OWNER,
    root_chat_id: CHAT_ID, target_chat_id: CHAT_ID, state: 'PENDING', deleted_at: null,
    payload_storage: 's3', payload_s3_key: 'chat-recovery/v2/aa/record/hash.json',
  }];
  seed.chat_turn_preflights[0].inference_task_id = TASK_ID;
  seed.chat_turn_preflights[0].chat_key_version = 1;
  seed.chat_inference_outbox.push({ id: OUTBOX_ID, hashed_user_id: OWNER, chat_id: CHAT_ID });
  const database = fakeDatabase(seed);
  const invalidated = await executeOperation(database, 'invalidate_deletion', {
    protocol_version: 1, hashed_user_id: OWNER, scope: 'chat', chat_id: CHAT_ID,
  }, new Date('2029-01-01T00:00:00Z'));

  assert.deepEqual(invalidated, {
    deleted_preflights: 1, deleted_jobs: 1, deleted_metadata_jobs: 0,
    deleted_outbox: 1, invalidated_outputs: 1,
    invalidated_producers: 0, invalidated_rerenders: 0, invalidated_direct_skills: 0,
    invalidated_legacy_producers: 0, invalidated_legacy_batches: 0,
    chat_deletion_fenced: true, chat_id: CHAT_ID,
  });
  assert.equal(database.rows.chat_recovery_outputs[0].state, 'DELETED');
  assert.equal(database.rows.chat_recovery_outputs[0].payload_s3_key, 'chat-recovery/v2/aa/record/hash.json');
  assert.deepEqual(database.rows.operational_monitoring_events, [{
    id: database.rows.operational_monitoring_events[0].id,
    event_type: 'recovery_jobs_invalidated', count: 1,
    occurred_at: new Date('2029-01-01T00:00:00Z'),
  }]);
  await assert.rejects(
    executeOperation(database, 'create_sealed_job', {
      protocol_version: 1, job_id: JOB_ID, hashed_user_id: OWNER, chat_id: CHAT_ID, turn_id: TURN_ID,
      preflight_id: PREFLIGHT_ID, inference_task_id: TASK_ID, assistant_message_id: 'assistant-message-1',
      chat_key_version: 1, sealed_payload: SEALED_PAYLOAD,
    }, new Date('2029-01-01T00:00:01Z')),
    (error) => error instanceof ProtocolError && error.code === 'inference_not_running',
  );
});

test('chat deletion rolls back when invalidation aggregation cannot be recorded', async () => {
  const seed = leasedSeed();
  seed.chat_turn_preflights[0].inference_task_id = TASK_ID;
  seed.chat_inference_outbox.push({ id: OUTBOX_ID, hashed_user_id: OWNER, chat_id: CHAT_ID });
  const database = fakeDatabase(seed, {
    operation: 'insert', table: 'operational_monitoring_events', occurrence: 1,
  });

  await assert.rejects(
    executeOperation(database, 'invalidate_deletion', {
      protocol_version: 1, hashed_user_id: OWNER, scope: 'chat', chat_id: CHAT_ID,
    }, new Date('2029-01-01T00:00:00Z')),
    /injected insert:operational_monitoring_events failure/,
  );
  assert.equal(database.rows.chat_completion_recovery_jobs.length, 1);
  assert.equal(database.rows.chat_turn_preflights.length, 1);
  assert.equal(database.rows.chat_inference_outbox.length, 1);
});

test('permanent chat deletion fence blocks lost-ACK preflight after the Redis tombstone lifetime', async () => {
  const database = fakeDatabase({ chats: [{ id: CHAT_ID, hashed_user_id: OWNER }], messages: [], chat_turn_preflights: [] });
  const deletedAt = new Date('2029-01-01T00:00:00Z');
  const deleted = await executeOperation(database, 'invalidate_deletion', {
    protocol_version: 1, hashed_user_id: OWNER, scope: 'chat', chat_id: CHAT_ID,
  }, deletedAt);
  assert.equal(deleted.deleted_preflights, 0);
  assert.equal(deleted.chat_deletion_fenced, true);
  assert.equal(deleted.chat_id, CHAT_ID);
  assert.equal(database.rows.chat_recovery_chat_deletion_fences.length, 1);
  assert.equal(database.rows.chat_recovery_chat_deletion_fences[0].fenced_at.getTime(), deletedAt.getTime());
  const lookup = { protocol_version: 1, hashed_user_id: OWNER, chat_ids: [CHAT_ID] };
  assert.deepEqual(await executeOperation(database, 'lookup_chat_deletion_fences', lookup), {
    fenced_chat_ids: [CHAT_ID],
  });
  // The asynchronous deletion worker has now removed the chat row, and the
  // short Redis tombstone would already have expired at the next timestamp.
  database.rows.chats = [];
  await assert.rejects(
    executeOperation(database, 'prepare_preflight', prepareBody(), new Date('2029-02-02T00:00:00Z')),
    (error) => error instanceof ProtocolError && error.code === 'chat_not_found',
  );
  assert.deepEqual(database.rows.chats, []);
  assert.deepEqual(database.rows.messages, []);
  assert.deepEqual(database.rows.chat_turn_preflights, []);

  const again = await executeOperation(database, 'invalidate_deletion', {
    protocol_version: 1, hashed_user_id: OWNER, scope: 'chat', chat_id: CHAT_ID,
  }, new Date('2029-02-03T00:00:00Z'));
  assert.equal(again.chat_deletion_fenced, true);
  assert.equal(again.chat_id, CHAT_ID);
  assert.equal(database.rows.chat_recovery_chat_deletion_fences.length, 1);
  assert.equal(database.rows.chat_recovery_chat_deletion_fences[0].fenced_at.getTime(), deletedAt.getTime());
});

test('chat fence lookup is owner scoped and bounded without scanning another owner', async () => {
  const otherOwner = 'd'.repeat(64);
  const otherChat = '018f9999-9999-7999-8999-999999999999';
  const database = fakeDatabase({
    chats: [], messages: [], chat_turn_preflights: [],
    chat_recovery_chat_deletion_fences: [{
      id: CHAT_ID, hashed_user_id: OWNER,
      chat_id: CHAT_ID, fenced_at: new Date('2029-01-01T00:00:00Z'),
    }],
  });
  assert.deepEqual(await executeOperation(database, 'lookup_chat_deletion_fences', {
    protocol_version: 1, hashed_user_id: OWNER, chat_ids: [otherChat, CHAT_ID],
  }), { fenced_chat_ids: [CHAT_ID] });
  assert.deepEqual(await executeOperation(database, 'lookup_chat_deletion_fences', {
    protocol_version: 1, hashed_user_id: otherOwner, chat_ids: [CHAT_ID],
  }), { fenced_chat_ids: [] });
  await assert.rejects(executeOperation(database, 'lookup_chat_deletion_fences', {
    protocol_version: 1, hashed_user_id: OWNER, chat_ids: Array(101).fill(CHAT_ID),
  }), (error) => error instanceof ProtocolError && error.code === 'invalid_chat_ids');
  await assert.rejects(executeOperation(database, 'lookup_chat_deletion_fences', {
    protocol_version: 1, hashed_user_id: OWNER, chat_ids: [CHAT_ID, CHAT_ID],
  }), (error) => error instanceof ProtocolError && error.code === 'duplicate_chat_id');
  const prepared = await executeOperation(database, 'prepare_preflight', prepareBody({
    hashed_user_id: otherOwner,
    chat_id: otherChat,
    encrypted_user_message: { ...userMessage(), hashed_user_id: otherOwner, chat_id: otherChat },
  }));
  assert.equal(prepared.state, 'PREPARED');
  assert.equal(database.rows.chats[0].id, otherChat);
});

test('foreign existing chat cannot be fenced and a failed fence insert cannot invalidate recovery', async () => {
  const foreign = fakeDatabase({
    chats: [{ id: CHAT_ID, hashed_user_id: 'd'.repeat(64) }],
    messages: [], chat_turn_preflights: [],
  });
  await assert.rejects(executeOperation(foreign, 'invalidate_deletion', {
    protocol_version: 1, hashed_user_id: OWNER, scope: 'chat', chat_id: CHAT_ID,
  }), (error) => error instanceof ProtocolError && error.code === 'chat_not_found');
  assert.deepEqual(foreign.rows.chat_recovery_chat_deletion_fences ?? [], []);

  await assert.rejects(executeOperation(fakeDatabase({ chats: [] }), 'invalidate_deletion', {
    protocol_version: 1, hashed_user_id: OWNER, scope: 'chat', chat_id: CHAT_ID,
  }), (error) => error instanceof ProtocolError && error.code === 'chat_not_found');

  const seed = leasedSeed();
  const failed = fakeDatabase(seed, { operation: 'insert', table: 'chat_recovery_chat_deletion_fences' });
  await assert.rejects(executeOperation(failed, 'invalidate_deletion', {
    protocol_version: 1, hashed_user_id: OWNER, scope: 'chat', chat_id: CHAT_ID,
  }), /injected insert:chat_recovery_chat_deletion_fences failure/);
  assert.equal(failed.rows.chat_turn_preflights.length, 1);
  assert.equal(failed.rows.chat_completion_recovery_jobs.length, 1);
  assert.deepEqual(failed.rows.chat_recovery_chat_deletion_fences ?? [], []);
});

test('Team chat deletion fences its UUID for every member and invalidates all member work', async () => {
  const member = 'd'.repeat(64);
  const outsider = 'e'.repeat(64);
  const seed = preparedSeed();
  seed.chats[0].hashed_team_id = TEAM_HASH;
  seed.chats[0].hashed_user_id = null;
  seed.teams = [{ hashed_team_id: TEAM_HASH, status: 'active' }];
  seed.team_memberships = [
    { hashed_team_id: TEAM_HASH, hashed_user_id: OWNER, status: 'active', role: 'admin' },
    { hashed_team_id: TEAM_HASH, hashed_user_id: member, status: 'active', role: 'member' },
  ];
  seed.chat_turn_preflights.push({ ...seed.chat_turn_preflights[0], id: JOB_ID,
    hashed_user_id: member, turn_id: '018f9999-9999-7999-8999-999999999999' });
  seed.chat_completion_recovery_jobs.push({ id: JOB_ID, chat_id: CHAT_ID, hashed_user_id: member });
  const database = fakeDatabase(seed);
  await assert.rejects(executeOperation(database, 'invalidate_deletion', {
    protocol_version: 1, hashed_user_id: member, scope: 'chat', chat_id: CHAT_ID,
  }), (error) => error instanceof ProtocolError && error.code === 'chat_not_found');
  assert.deepEqual(database.rows.chat_recovery_chat_deletion_fences ?? [], []);

  const result = await executeOperation(database, 'invalidate_deletion', {
    protocol_version: 1, hashed_user_id: OWNER, scope: 'chat', chat_id: CHAT_ID,
  });
  assert.equal(result.deleted_preflights, 2);
  assert.equal(result.deleted_jobs, 1);
  assert.deepEqual(database.rows.chat_recovery_chat_deletion_fences.map((fence) => ({
    id: fence.id, hashed_team_id: fence.hashed_team_id,
  })), [{ id: CHAT_ID, hashed_team_id: TEAM_HASH }]);
  const lookup = (hashed_user_id) => executeOperation(database, 'lookup_chat_deletion_fences', {
    protocol_version: 1, hashed_user_id, chat_ids: [CHAT_ID],
  });
  assert.deepEqual(await lookup(member), { fenced_chat_ids: [CHAT_ID] });
  assert.deepEqual(await lookup(outsider), { fenced_chat_ids: [] });
  await assert.rejects(executeOperation(database, 'prepare_preflight', prepareBody({
    hashed_user_id: member, hashed_team_id: TEAM_HASH,
    encrypted_user_message: { ...userMessage(), hashed_user_id: member },
  })), (error) => error instanceof ProtocolError && error.code === 'chat_not_found');
  database.rows.team_memberships[1].status = 'removed';
  assert.deepEqual(await lookup(member), { fenced_chat_ids: [] });
  database.rows.team_memberships[0].status = 'removed';
  const retry = await executeOperation(database, 'invalidate_deletion', {
    protocol_version: 1, hashed_user_id: OWNER, scope: 'chat', chat_id: CHAT_ID,
  });
  assert.equal(retry.chat_deletion_fenced, true);
  assert.equal(database.rows.chat_recovery_chat_deletion_fences.length, 1);
});

test('active Team creator-member keeps existing delete authority without granting it to unrelated members', async () => {
  const member = 'd'.repeat(64);
  const database = fakeDatabase({
    chats: [{ id: CHAT_ID, hashed_user_id: OWNER, hashed_team_id: TEAM_HASH }],
    teams: [{ hashed_team_id: TEAM_HASH, status: 'active' }],
    team_memberships: [
      { hashed_team_id: TEAM_HASH, hashed_user_id: OWNER, status: 'active', role: 'member' },
      { hashed_team_id: TEAM_HASH, hashed_user_id: member, status: 'active', role: 'member' },
    ],
  });
  await assert.rejects(executeOperation(database, 'invalidate_deletion', {
    protocol_version: 1, hashed_user_id: member, scope: 'chat', chat_id: CHAT_ID,
  }), (error) => error instanceof ProtocolError && error.code === 'chat_not_found');
  const result = await executeOperation(database, 'invalidate_deletion', {
    protocol_version: 1, hashed_user_id: OWNER, scope: 'chat', chat_id: CHAT_ID,
  });
  assert.equal(result.chat_deletion_fenced, true);
});

test('rewind invalidates volatile recovery state without permanently deleting a surviving chat', async () => {
  const database = fakeDatabase(preparedSeed());
  const result = await executeOperation(database, 'invalidate_rewind', {
    protocol_version: 1, hashed_user_id: OWNER, chat_id: CHAT_ID,
  });
  assert.equal(result.deleted_preflights, 1);
  assert.equal(result.chat_deletion_fenced, undefined);
  assert.deepEqual(database.rows.chat_recovery_chat_deletion_fences ?? [], []);
  const nextMessage = userMessage('user-message-2');
  const next = await executeOperation(database, 'prepare_preflight', prepareBody({
    turn_id: '018f8888-8888-7888-8888-888888888888',
    user_message_id: nextMessage.client_message_id,
    encrypted_user_message: nextMessage,
    expected_messages_v: 1,
    encrypted_chat_metadata: undefined,
  }));
  assert.equal(next.state, 'PREPARED');
});

test('concurrent prepare and deletion serialize to a permanent fence and never leave a resurrected chat', async () => {
  const deleteBody = { protocol_version: 1, hashed_user_id: OWNER, scope: 'chat', chat_id: CHAT_ID };
  for (const deleteFirst of [true, false]) {
    const database = fakeDatabase(preparedSeed());
    const nextMessage = userMessage('user-message-2');
    const prepare = () => executeOperation(database, 'prepare_preflight', prepareBody({
      turn_id: '018f8888-8888-7888-8888-888888888888', user_message_id: nextMessage.client_message_id,
      encrypted_user_message: nextMessage, expected_messages_v: 1, encrypted_chat_metadata: undefined,
    }));
    const deletion = () => executeOperation(database, 'invalidate_deletion', deleteBody);
    await Promise.allSettled(deleteFirst ? [deletion(), prepare()] : [prepare(), deletion()]);
    assert.equal(database.rows.chat_recovery_chat_deletion_fences.length, 1);
    assert.equal(database.rows.chat_turn_preflights.length, 0);
    await assert.rejects(prepare(), (error) => error instanceof ProtocolError && error.code === 'chat_not_found');
  }
});

const PRODUCER_TASK = '018faaaa-aaaa-7aaa-8aaa-aaaaaaaaaaaa';
const PRODUCER_EMBED = '018fbbbb-bbbb-7bbb-8bbb-bbbbbbbbbbbb';
const PRODUCER_RECORD = '018fcccc-cccc-7ccc-8ccc-cccccccccccc';
const producerBody = (overrides = {}) => ({
  protocol_version: 1, task_uuid: PRODUCER_TASK,
  task_name: 'apps.images.tasks.generate_image', kwargs_binding: 'd'.repeat(64),
  hashed_user_id: OWNER, root_chat_id: CHAT_ID, target_chat_id: CHAT_ID,
  turn_id: TURN_ID, preflight_id: PREFLIGHT_ID, inference_task_id: TASK_ID,
  chat_key_version: 1, primary_embed_id: PRODUCER_EMBED,
  primary_message_id: 'user-message-1', primary_output_kind: 'embed',
  primary_output_version: 1, max_children: 32, ...overrides,
});
const producerSeed = () => {
  const seed = preparedSeed();
  seed.chat_turn_preflights[0].state = 'RUNNING';
  seed.chat_turn_preflights[0].inference_task_id = TASK_ID;
  seed.chat_recovery_outputs = [];
  seed.chat_recovery_output_producers = [];
  seed.chat_recovery_output_producer_children = [];
  return seed;
};

test('registered detached producer is bound to the preflight and survives terminal only for its immutable output', async () => {
  const database = fakeDatabase(producerSeed());
  const now = new Date('2029-01-01T00:00:00Z');
  const body = producerBody();
  assert.deepEqual(await executeOperation(database, 'register_output_producer', body, now), {
    producer_intent_id: PRODUCER_TASK, status: 'PENDING', idempotent: false,
  });
  await assert.rejects(executeOperation(database, 'register_output_producer', {
    ...body, kwargs_binding: 'e'.repeat(64),
  }, now), (error) => error.code === 'producer_intent_mismatch');
  database.rows.chat_turn_preflights[0].state = 'TERMINAL';
  const resolved = await executeOperation(database, 'resolve_output_producer', {
    protocol_version: 1, task_uuid: PRODUCER_TASK,
    task_name: body.task_name, kwargs_binding: body.kwargs_binding,
  }, now);
  assert.equal(resolved.status, 'PENDING');
  assert.equal(resolved.context.recovery_public_key, RECOVERY_KEY);
  const sealed = {
    protocol_version: 1, record_id: PRODUCER_RECORD, hashed_user_id: OWNER,
    root_chat_id: CHAT_ID, target_chat_id: CHAT_ID, turn_id: TURN_ID,
    preflight_id: PREFLIGHT_ID, inference_task_id: TASK_ID,
    subject_id: PRODUCER_EMBED, output_kind: 'embed', output_version: 1,
    chat_key_version: 1, sealed_payload: SEALED_OUTPUT,
    producer_intent_id: PRODUCER_TASK, producer_ordinal: 0,
    producer_task_name: body.task_name, producer_kwargs_binding: body.kwargs_binding,
    content_commitment: 'e'.repeat(64),
  };
  assert.equal((await executeOperation(database, 'create_sealed_output', sealed, now)).state, 'PENDING');
  const replay = await executeOperation(database, 'create_sealed_output', {
    ...sealed, record_id: '018fdddd-dddd-7ddd-8ddd-dddddddddddd',
    sealed_payload: JSON.stringify({ v: 2, epk: b64(32, 8), nonce: b64(12, 9), ciphertext: b64(17, 10) }),
  }, now);
  assert.equal(replay.record_id, PRODUCER_RECORD);
  await assert.rejects(executeOperation(database, 'create_sealed_output', {
    ...sealed, content_commitment: 'f'.repeat(64),
  }, now), (error) => error.code === 'producer_content_mismatch');
  const closeBody = {
    protocol_version: 1, producer_intent_id: PRODUCER_TASK,
    task_name: body.task_name, kwargs_binding: body.kwargs_binding,
    expected_children: [],
  };
  assert.equal((await executeOperation(database, 'close_output_producer', closeBody, now)).status, 'PENDING');
  assert.equal((await executeOperation(database, 'close_output_producer', closeBody, now)).idempotent, true);
  await assert.rejects(executeOperation(database, 'register_output_producer_child', {
    protocol_version: 1, producer_intent_id: PRODUCER_TASK,
    task_name: body.task_name, kwargs_binding: body.kwargs_binding,
    subject_id: '018feeee-eeee-7eee-8eee-eeeeeeeeeeee',
    output_kind: 'embed', output_version: 1,
  }, now), (error) => error.code === 'producer_registration_closed');
  database.rows.embeds = [{
    embed_id: PRODUCER_EMBED, hashed_user_id: OWNER, hashed_chat_id: sha256(CHAT_ID),
    encrypted_content: 'encrypted-embed', version_number: 1,
  }];
  database.rows.embed_keys = [
    { hashed_embed_id: sha256(PRODUCER_EMBED), hashed_user_id: OWNER,
      key_type: 'master', encrypted_embed_key: 'wrapped-master' },
    { hashed_embed_id: sha256(PRODUCER_EMBED), hashed_user_id: OWNER,
      key_type: 'chat', hashed_chat_id: sha256(CHAT_ID), encrypted_embed_key: 'wrapped-chat' },
  ];
  await executeOperation(database, 'acknowledge_output_embed', {
    protocol_version: 1, hashed_user_id: OWNER, device_hash: 'device-a',
    record_id: PRODUCER_RECORD, canonical_digest: testing.digest('encrypted-embed'),
  }, now);
  assert.equal(database.rows.chat_recovery_output_producers[0].state, 'COMPLETED');
  assert.equal((await executeOperation(database, 'resolve_output_producer', {
    protocol_version: 1, task_uuid: PRODUCER_TASK,
    task_name: body.task_name, kwargs_binding: body.kwargs_binding,
  }, now)).status, 'SEALED');
});

test('child producer binds the child prompt and cannot borrow the parent message identity', async () => {
  const childChatId = '018fdddd-dddd-7ddd-8ddd-dddddddddddd';
  const childTaskId = '018feeee-eeee-7eee-8eee-eeeeeeeeeeee';
  const seed = producerSeed();
  seed.chats.push({ id: childChatId, hashed_user_id: OWNER, encrypted_chat_key: 'child-key' });
  seed.sub_chat_orchestrations = [{
    id: '018f9999-9999-7999-8999-999999999999', root_chat_id: CHAT_ID,
    hashed_user_id: OWNER,
  }];
  seed.sub_chat_orchestration_children = [{
    child_chat_id: childChatId, orchestration_id: seed.sub_chat_orchestrations[0].id,
    inference_task_id: childTaskId, user_message_id: 'child-prompt-1',
  }];
  const database = fakeDatabase(seed);
  const body = producerBody({ target_chat_id: childChatId,
    inference_task_id: childTaskId, primary_message_id: 'child-prompt-1' });
  assert.equal((await executeOperation(database, 'register_output_producer', body)).status, 'PENDING');
  await assert.rejects(executeOperation(fakeDatabase(seed), 'register_output_producer', {
    ...body, primary_message_id: 'user-message-1',
  }), (error) => error.code === 'producer_child_identity_mismatch');
});

test('same-record main-context replay uses keyed content commitment while RUNNING', async () => {
  const database = fakeDatabase(producerSeed());
  const sealed = {
    protocol_version: 1, record_id: PRODUCER_RECORD, hashed_user_id: OWNER,
    root_chat_id: CHAT_ID, target_chat_id: CHAT_ID, turn_id: TURN_ID,
    preflight_id: PREFLIGHT_ID, inference_task_id: TASK_ID,
    subject_id: PRODUCER_EMBED, output_kind: 'embed', output_version: 1,
    chat_key_version: 1, sealed_payload: SEALED_OUTPUT,
    content_commitment: 'e'.repeat(64),
  };
  assert.equal((await executeOperation(database, 'create_sealed_output', sealed)).state, 'PENDING');
  const retry = await executeOperation(database, 'create_sealed_output', {
    ...sealed, sealed_payload: JSON.stringify({
      v: 2, epk: b64(32, 8), nonce: b64(12, 9), ciphertext: b64(17, 10),
    }),
  });
  assert.equal(retry.record_id, PRODUCER_RECORD);
  await assert.rejects(executeOperation(database, 'create_sealed_output', {
    ...sealed, content_commitment: 'f'.repeat(64),
  }), (error) => error.code === 'replay_output_mismatch');
  const probe = await executeOperation(database, 'get_replay_output', {
    protocol_version: 1, record_id: PRODUCER_RECORD, hashed_user_id: OWNER,
    preflight_id: PREFLIGHT_ID, root_chat_id: CHAT_ID, target_chat_id: CHAT_ID,
    subject_id: PRODUCER_EMBED, output_kind: 'embed', output_version: 1,
    content_commitment: 'e'.repeat(64),
  });
  assert.equal(probe.sealed_payload, SEALED_OUTPUT);
  database.rows.chat_turn_preflights[0].state = 'TERMINAL';
  await assert.rejects(executeOperation(database, 'get_replay_output', {
    protocol_version: 1, record_id: PRODUCER_RECORD, hashed_user_id: OWNER,
    preflight_id: PREFLIGHT_ID, root_chat_id: CHAT_ID, target_chat_id: CHAT_ID,
    subject_id: PRODUCER_EMBED, output_kind: 'embed', output_version: 1,
    content_commitment: 'e'.repeat(64),
  }), (error) => error.code === 'inference_not_running');
});

test('authenticated direct skill intent waits for canonical encrypted head and wrappers', async () => {
  const actorId = '018f1212-1212-7121-8121-121212121212';
  const actorHash = sha256(actorId);
  const database = fakeDatabase({
    directus_users: [{ id: actorId, status: 'active' }],
    chat_recovery_authorized_direct_skills: [],
  });
  const body = {
    protocol_version: 1, task_uuid: PRODUCER_TASK,
    task_name: 'apps.social_media.tasks.skill_get-posts',
    kwargs_binding: 'd'.repeat(64), actor_user_id: actorId,
    hashed_user_id: actorHash, hashed_team_id: null,
    target_chat_id: null, primary_message_id: null,
    primary_embed_id: PRODUCER_EMBED,
  };
  assert.equal((await executeOperation(database, 'register_authorized_direct_skill', body)).status,
    'DIRECT_AUTHORIZED');
  const resolved = await executeOperation(database, 'resolve_output_producer', {
    protocol_version: 1, task_uuid: PRODUCER_TASK,
    task_name: body.task_name, kwargs_binding: body.kwargs_binding,
  });
  assert.equal(resolved.intent_kind, 'direct_skill');
  assert.equal(resolved.context.target_chat_id, null);
  assert.deepEqual(await executeOperation(database, 'claim_authorized_direct_producer', {
    protocol_version: 1, task_uuid: PRODUCER_TASK,
    task_name: body.task_name, kwargs_binding: body.kwargs_binding,
  }), {
    producer_intent_id: PRODUCER_TASK, status: 'RUNNING', claimed: true,
    intent_kind: 'direct_skill',
  });
  assert.equal((await executeOperation(database, 'claim_authorized_direct_producer', {
    protocol_version: 1, task_uuid: PRODUCER_TASK,
    task_name: body.task_name, kwargs_binding: body.kwargs_binding,
  })).claimed, false);
  const completion = {
    protocol_version: 1, hashed_user_id: actorHash,
    primary_embed_id: PRODUCER_EMBED, target_chat_id: null,
    canonical_version: 1, intent_kind: 'direct_skill',
  };
  database.rows.embeds = [{
    embed_id: PRODUCER_EMBED, hashed_user_id: actorHash,
    encrypted_content: 'encrypted-head', version_number: 1,
  }];
  assert.deepEqual(await executeOperation(database, 'complete_authorized_direct_by_embed', completion), {
    completed: false, reason_code: 'pending_wrappers',
  });
  database.rows.embed_keys = [{
    hashed_embed_id: sha256(PRODUCER_EMBED), hashed_user_id: actorHash,
    key_type: 'master', encrypted_embed_key: 'wrapped-master',
  }];
  assert.deepEqual(await executeOperation(database, 'complete_authorized_direct_by_embed', completion), {
    completed: true, intent_kind: 'direct_skill',
  });
  assert.equal(database.rows.chat_recovery_authorized_direct_skills[0].state, 'COMPLETED');
  assert.equal((await executeOperation(database, 'resolve_output_producer', {
    protocol_version: 1, task_uuid: PRODUCER_TASK,
    task_name: body.task_name, kwargs_binding: body.kwargs_binding,
  })).status, 'COMPLETED');
});

test('standalone direct completion requires exact immutable encrypted asset proof', async () => {
  const actorId = '018f1212-1212-7121-8121-121212121212';
  const actorHash = sha256(actorId);
  const body = {
    protocol_version: 1, task_uuid: PRODUCER_TASK,
    task_name: 'apps.images.tasks.skill_generate', kwargs_binding: 'd'.repeat(64),
    actor_user_id: actorId, hashed_user_id: actorHash, hashed_team_id: null,
    target_chat_id: null, primary_message_id: null, primary_embed_id: PRODUCER_EMBED,
  };
  const database = fakeDatabase({
    directus_users: [{ id: actorId, status: 'active' }],
    chat_recovery_authorized_direct_skills: [], upload_files: [],
  });
  await executeOperation(database, 'register_authorized_direct_skill', body);
  await executeOperation(database, 'claim_authorized_direct_producer', {
    protocol_version: 1, task_uuid: PRODUCER_TASK,
    task_name: body.task_name, kwargs_binding: body.kwargs_binding,
  });
  const completion = {
    protocol_version: 1, task_uuid: PRODUCER_TASK,
    task_name: body.task_name, kwargs_binding: body.kwargs_binding,
    asset_id: PRODUCER_EMBED,
  };
  await assert.rejects(
    executeOperation(database, 'complete_authorized_standalone_asset', completion),
    (error) => error.code === 'standalone_asset_proof_missing',
  );
  assert.equal(database.rows.chat_recovery_authorized_direct_skills[0].state, 'RUNNING');
  database.rows.upload_files.push({
    embed_id: PRODUCER_EMBED, user_id: '018f9999-9999-7999-8999-999999999999',
    content_hash: 'e'.repeat(64), file_size_bytes: 12,
    vault_wrapped_aes_key: 'vault-key', aes_nonce: 'nonce',
    files_metadata: { original: { s3_key: 'owner/file.png', size_bytes: 12 } },
  });
  await assert.rejects(
    executeOperation(database, 'complete_authorized_standalone_asset', completion),
    (error) => error.code === 'standalone_asset_proof_missing',
  );
  database.rows.upload_files[0].user_id = actorId;
  database.rows.upload_files[0].files_metadata.original.encryption = 'plaintext';
  await assert.rejects(
    executeOperation(database, 'complete_authorized_standalone_asset', completion),
    (error) => error.code === 'standalone_asset_proof_missing',
  );
  delete database.rows.upload_files[0].files_metadata.original.encryption;
  assert.deepEqual(
    await executeOperation(database, 'complete_authorized_standalone_asset', completion),
    { producer_intent_id: PRODUCER_TASK, status: 'COMPLETED',
      asset_id: PRODUCER_EMBED, content_hash: 'e'.repeat(64), idempotent: false },
  );
  assert.equal(database.rows.chat_recovery_authorized_direct_skills[0].state, 'COMPLETED');
  assert.equal((await executeOperation(database, 'complete_authorized_standalone_asset', completion)).idempotent,
    true);
});

test('Team standalone direct skill requires membership and reconciles only indexed encrypted output', async () => {
  const actorId = '018f1212-1212-7121-8121-121212121212';
  const actorHash = sha256(actorId);
  const seed = {
    directus_users: [{ id: actorId, status: 'active' }],
    teams: [{ hashed_team_id: TEAM_HASH, status: 'active' }],
    team_memberships: [{ hashed_team_id: TEAM_HASH, hashed_user_id: actorHash,
      status: 'active', role: 'member' }],
    chat_recovery_authorized_direct_skills: [],
  };
  const body = {
    protocol_version: 1, task_uuid: PRODUCER_TASK,
    task_name: 'apps.images.tasks.generate_image', kwargs_binding: 'd'.repeat(64),
    actor_user_id: actorId, hashed_user_id: actorHash, hashed_team_id: TEAM_HASH,
    target_chat_id: null, primary_message_id: null, primary_embed_id: PRODUCER_EMBED,
  };
  const database = fakeDatabase(seed);
  await executeOperation(database, 'register_authorized_direct_skill', body);
  await executeOperation(database, 'claim_authorized_direct_producer', {
    protocol_version: 1, task_uuid: PRODUCER_TASK,
    task_name: body.task_name, kwargs_binding: body.kwargs_binding,
  });
  await assert.rejects(executeOperation(database, 'invalidate_deletion', {
    protocol_version: 1, hashed_user_id: actorHash, scope: 'account',
  }), (error) => error.code === 'pending_team_recovery');
  await assert.rejects(executeOperation(database, 'register_authorized_direct_skill', {
    ...body, task_uuid: '018fdddd-dddd-7ddd-8ddd-dddddddddddd',
  }), (error) => error.code === 'producer_embed_intent_conflict');
  const reconcile = { protocol_version: 1, limit: 100 };
  assert.deepEqual(await executeOperation(database, 'reconcile_authorized_direct_completions', reconcile), {
    scanned: 1, completed: 0, pending: 1, blocked: 0, next_cursor: PRODUCER_TASK,
  });
  database.rows.upload_files = [{
    embed_id: PRODUCER_EMBED, user_id: actorId, content_hash: 'e'.repeat(64), file_size_bytes: 12,
    vault_wrapped_aes_key: 'vault-key', aes_nonce: 'nonce',
    files_metadata: { original: { s3_key: 'owner/team-file.png', size_bytes: 12 } },
  }];
  assert.equal((await executeOperation(database,
    'reconcile_authorized_direct_completions', reconcile)).pending, 1);
  assert.equal((await executeOperation(database, 'complete_authorized_standalone_asset', {
    protocol_version: 1, task_uuid: PRODUCER_TASK,
    task_name: body.task_name, kwargs_binding: body.kwargs_binding,
    asset_id: PRODUCER_EMBED,
  })).status, 'COMPLETED');
  assert.equal(database.rows.chat_recovery_authorized_direct_skills[0].state, 'COMPLETED');
  assert.equal((await executeOperation(database, 'invalidate_deletion', {
    protocol_version: 1, hashed_user_id: actorHash, scope: 'account',
  })).invalidated_direct_skills, 0);
  const revoked = fakeDatabase({ ...seed,
    team_memberships: [{ ...seed.team_memberships[0], status: 'revoked' }],
  });
  await assert.rejects(executeOperation(revoked, 'register_authorized_direct_skill', body),
    (error) => error.code === 'chat_not_found');
});

test('authorized rerender registration is rejected because no rerender task is supported', async () => {
  const database = fakeDatabase({
    chats: [{ id: CHAT_ID, hashed_user_id: OWNER }],
    embeds: [{ embed_id: PRODUCER_EMBED, hashed_user_id: OWNER,
      hashed_chat_id: sha256(CHAT_ID), encrypted_content: 'source-cipher', version_number: 1 }],
    chat_recovery_authorized_rerenders: [],
  });
  await assert.rejects(executeOperation(database, 'register_authorized_rerender', {
    protocol_version: 1, task_uuid: PRODUCER_TASK,
    task_name: 'apps.example.tasks.rerender', kwargs_binding: 'd'.repeat(64),
    hashed_user_id: OWNER, target_chat_id: CHAT_ID, primary_embed_id: PRODUCER_EMBED,
    primary_message_id: null, source_version: 1, expected_embed_version: 1,
  }), (error) => error.code === 'invalid_rerender_identity');
  assert.equal(database.rows.chat_recovery_authorized_rerenders.length, 0);
});

test('epoch-zero saved-chat producer is registered while running and claims once after terminal', async () => {
  // contract-test: storage.recovery.durable-outputs
  const actorId = '018f1212-1212-7121-8121-121212121212';
  const ownerHash = sha256(actorId);
  const identity = sha256(`${actorId}:${CHAT_ID}:user-message-1`);
  const now = new Date('2029-01-01T00:00:00Z');
  const seed = {
    ...protocolSeed({
      active: [identity],
      lifecycle: [lifecycleRecord(identity, 'RUNNING', '2029-01-01T00:15:00Z')],
    }),
    directus_users: [{ id: actorId, status: 'active' }],
    chats: [{ id: CHAT_ID, hashed_user_id: ownerHash, messages_v: 1 }],
    messages: [{ ...userMessage(), hashed_user_id: ownerHash }],
    chat_recovery_legacy_output_producers: [],
  };
  const body = {
    protocol_version: 1, task_uuid: PRODUCER_TASK,
    task_name: 'apps.images.tasks.generate_image', kwargs_binding: 'd'.repeat(64),
    actor_user_id: actorId, hashed_user_id: ownerHash, legacy_task_identity: identity,
    root_chat_id: CHAT_ID, target_chat_id: CHAT_ID, root_turn_id: null,
    root_user_message_id: 'user-message-1', primary_message_id: 'user-message-1',
    primary_embed_id: PRODUCER_EMBED,
  };
  const database = fakeDatabase(seed);
  assert.equal((await executeOperation(database, 'register_legacy_output_producer', body, now)).status,
    'LEGACY_AUTHORIZED');
  database.rows.chat_recovery_protocol_state[0].active_legacy_tasks = [];
  database.rows.chat_recovery_protocol_state[0].legacy_in_flight = 0;
  database.rows.chat_recovery_protocol_state[0].legacy_task_lifecycle = [
    lifecycleRecord(identity, 'PERSISTED', '2029-01-02T00:00:00Z', true),
  ];
  database.rows.chat_recovery_protocol_state[0].sends_paused = true;
  await assert.rejects(executeOperation(database, 'activate_protocol_epoch', {
    protocol_version: 1, target_epoch: 1,
  }, now), (error) => error.code === 'legacy_output_producers_pending');
  // Simulate a cutover performed by an older coordinator to prove the registered
  // detached task remains identifiable after its root lifecycle becomes terminal.
  database.rows.chat_recovery_protocol_state[0].protocol_epoch = 1;
  const task = { protocol_version: 1, task_uuid: PRODUCER_TASK,
    task_name: body.task_name, kwargs_binding: body.kwargs_binding };
  await assert.rejects(executeOperation(database, 'resolve_output_producer', {
    ...task, kwargs_binding: 'e'.repeat(64),
  }, now), (error) => error.code === 'producer_intent_not_found');
  assert.equal((await executeOperation(database, 'resolve_output_producer', task)).status,
    'LEGACY_AUTHORIZED');
  assert.equal((await executeOperation(database, 'resolve_output_producer', task,
    new Date('2029-01-09T00:00:00Z'))).reason_code, 'legacy_producer_expired');
  assert.deepEqual(await executeOperation(database, 'claim_authorized_direct_producer', task), {
    producer_intent_id: PRODUCER_TASK, status: 'RUNNING', claimed: true,
    intent_kind: 'legacy_chat',
  });
  assert.deepEqual(await executeOperation(database, 'verify_claimed_output_producer', task, now), {
    producer_intent_id: PRODUCER_TASK, authorized: true, status: 'RUNNING',
    intent_kind: 'legacy_chat',
  });
  assert.equal((await executeOperation(database, 'claim_authorized_direct_producer', task)).claimed, false);
  await assert.rejects(executeOperation(database, 'register_legacy_output_producer', {
    ...body, task_uuid: '018fbbbb-aaaa-7aaa-8aaa-aaaaaaaaaaaa',
  }, now),
    (error) => error.code === 'legacy_admission_not_running');
  await executeOperation(database, 'release_legacy_inference', {
    protocol_version: 1, task_identity: identity,
  });
  assert.equal(database.rows.chat_recovery_legacy_output_producers[0].state, 'INVALIDATED');
  assert.equal((await executeOperation(database, 'verify_claimed_output_producer', task, now)).authorized,
    false);
});

test('volatile worker rechecks active actor and deletion fence without persisting intent', async () => {
  // contract-test: storage.recovery.durable-outputs
  const actorId = '018f1212-1212-7121-8121-121212121212';
  const ownerHash = sha256(actorId);
  const database = fakeDatabase({
    directus_users: [{ id: actorId, status: 'active' }],
    chats: [{ id: CHAT_ID, hashed_user_id: ownerHash }],
  });
  const body = { protocol_version: 1, actor_user_id: actorId,
    hashed_user_id: ownerHash, target_chat_id: CHAT_ID };
  assert.deepEqual(await executeOperation(database, 'verify_volatile_output_actor', body),
    { authorized: true });
  database.rows.chat_recovery_chat_deletion_fences = [{
    id: CHAT_ID, chat_id: CHAT_ID, hashed_user_id: ownerHash,
  }];
  await assert.rejects(executeOperation(database, 'verify_volatile_output_actor', body),
    (error) => error.code === 'producer_chat_deleted');
  assert.deepEqual(database.rows.chat_recovery_legacy_output_producers ?? [], []);
});

test('legacy child intent binds orchestration prompt and root turn', async () => {
  // contract-test: storage.recovery.durable-outputs
  const actorId = '018f1212-1212-7121-8121-121212121212';
  const ownerHash = sha256(actorId);
  const childId = '018fdddd-dddd-7ddd-8ddd-dddddddddddd';
  const identity = sha256(`${actorId}:${CHAT_ID}:user-message-1`);
  const seed = {
    ...protocolSeed({ active: [identity],
      lifecycle: [lifecycleRecord(identity, 'RUNNING', '2029-01-01T00:15:00Z')] }),
    directus_users: [{ id: actorId, status: 'active' }],
    chats: [{ id: CHAT_ID, hashed_user_id: ownerHash },
      { id: childId, hashed_user_id: ownerHash }],
    messages: [{ ...userMessage(), hashed_user_id: ownerHash }],
    sub_chat_orchestrations: [{
      id: '018f9999-9999-7999-8999-999999999999',
      root_chat_id: CHAT_ID, root_turn_id: TURN_ID, hashed_user_id: ownerHash,
    }],
    sub_chat_orchestration_children: [{
      child_chat_id: childId,
      orchestration_id: '018f9999-9999-7999-8999-999999999999',
      user_message_id: 'child-prompt-1',
    }],
  };
  const body = {
    protocol_version: 1, task_uuid: PRODUCER_TASK,
    task_name: 'apps.images.tasks.generate_image', kwargs_binding: 'd'.repeat(64),
    actor_user_id: actorId, hashed_user_id: ownerHash, legacy_task_identity: identity,
    root_chat_id: CHAT_ID, target_chat_id: childId, root_turn_id: TURN_ID,
    root_user_message_id: 'user-message-1', primary_message_id: 'child-prompt-1',
    primary_embed_id: PRODUCER_EMBED,
  };
  assert.equal((await executeOperation(fakeDatabase(seed), 'register_legacy_output_producer',
    body, new Date('2029-01-01T00:00:00Z'))).status, 'LEGACY_AUTHORIZED');
  await assert.rejects(executeOperation(fakeDatabase(seed), 'register_legacy_output_producer',
    { ...body, primary_message_id: 'user-message-1' }, new Date('2029-01-01T00:00:00Z')),
  (error) => error.code === 'legacy_child_identity_mismatch');
});

async function legacyAssetFixture(kind = 'ORDINARY', injectedFailure = null) {
  const actor = '018f1212-1212-7121-8121-121212121212';
  const owner = sha256(actor);
  const taskIdentity = sha256(`${actor}:${CHAT_ID}:user-message-1`);
  const now = new Date('2029-01-01T00:00:00Z');
  const database = fakeDatabase({
    ...protocolSeed(), directus_users: [{ id: actor, status: 'active' }],
    chats: [{ id: CHAT_ID, hashed_user_id: owner }], messages: [],
  }, injectedFailure);
  const admission = { protocol_version: 1, task_identity: taskIdentity, actor_user_id: actor,
    hashed_user_id: owner, chat_id: CHAT_ID, first_message_id: 'user-message-1', hashed_team_id: null };
  if (kind === 'ORDINARY') {
    await executeOperation(database, 'admit_legacy_inference', admission, now);
    const dispatch = { ...admission, broker_task_id: taskIdentity, dispatch_binding: COMMITMENT };
    await executeOperation(database, 'bind_ordinary_legacy_dispatch', dispatch, now);
    assert.equal((await executeOperation(database, 'claim_legacy_inference_start', dispatch, now)).claimed, true);
  } else {
    const batch = { ...admission, celery_task_id: PRODUCER_TASK, batch_commitment: COMMITMENT,
      members: [{ message_id: 'user-message-1', chat_id: CHAT_ID, hashed_user_id: owner, payload_commitment: COMMITMENT }] };
    await executeOperation(database, 'prepare_legacy_batch', batch, now);
    assert.equal((await executeOperation(database, 'claim_legacy_batch', batch, now)).claimed, true);
  }
  const request = { protocol_version: 1, task_identity: taskIdentity, actor_user_id: actor, hashed_user_id: owner,
    root_chat_id: CHAT_ID, root_turn_id: null, root_user_message_id: 'user-message-1', target_chat_id: CHAT_ID,
    primary_message_id: 'user-message-1', embed_id: JOB_ID, output_version: 1, parent_embed_id: null,
    content_commitment: COMMITMENT, s3_file_keys: selectedImageFiles };
  return { database, request, now };
}
const legacyAssetLookup = (request, overrides = {}) => ({
  protocol_version: 1, hashed_user_id: request.hashed_user_id, target_chat_id: request.target_chat_id,
  embed_id: request.embed_id, output_version: request.output_version,
  hashed_message_id: sha256(request.primary_message_id), parent_embed_id: request.parent_embed_id, ...overrides,
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,storage.background.complete-sealed-recovery
test('genuinely claimed ordinary and batch legacy outputs durably register exact selected references', async () => {
  for (const kind of ['ORDINARY', 'BATCH']) {
    const { database, request } = await legacyAssetFixture(kind);
    const run = () => executeOperation(database, 'register_legacy_output_asset_references', request);
    const receipt = { registered: true, task_identity: request.task_identity, embed_id: JOB_ID, output_version: 1 };
    assert.deepEqual(await run(), { ...receipt, idempotent: false });
    assert.deepEqual(await run(), { ...receipt, idempotent: true });
    const stored = JSON.parse(database.rows.chat_recovery_legacy_batch_claims[0].output_asset_references);
    assert.deepEqual(stored, [{ embed_id: JOB_ID, output_version: 1, target_chat_id: CHAT_ID,
      hashed_chat_id: sha256(CHAT_ID), hashed_message_id: sha256('user-message-1'), parent_embed_id: null,
      content_commitment: COMMITMENT, s3_file_keys: selectedImageFiles }]);
    const found = await executeOperation(database, 'get_legacy_output_asset_binding', legacyAssetLookup(request));
    assert.deepEqual(found, { binding: { task_identity: request.task_identity, embed_id: JOB_ID,
      output_version: 1, content_commitment: COMMITMENT } });
    assert.ok(database.rawStatements.some(row => row.sql.includes('output_asset_references::jsonb @>')));
    assert.equal(JSON.stringify(found).includes('chatfiles'), false);
  }
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,storage.background.complete-sealed-recovery
test('legacy selected references reject claim state actor owner chat dispatch and task substitutions', async () => {
  const mutations = [
    rows => { rows.chat_recovery_legacy_batch_claims[0].state = 'PREPARED'; },
    rows => { rows.chat_recovery_legacy_batch_claims[0].state = 'COMPLETED'; },
    rows => { rows.chat_recovery_legacy_batch_claims[0].state = 'INVALIDATED'; },
    rows => { rows.chat_recovery_legacy_batch_claims[0].worker_completed = true; },
    rows => { rows.chat_recovery_legacy_batch_claims[0].actor_user_id = TASK_ID; },
    rows => { rows.chat_recovery_legacy_batch_claims[0].hashed_user_id = 'f'.repeat(64); },
    rows => { rows.chat_recovery_legacy_batch_claims[0].chat_id = TASK_ID; },
    rows => { rows.chat_recovery_legacy_batch_claims[0].first_message_id = 'foreign-message'; },
    rows => { rows.chat_recovery_legacy_batch_claims[0].dispatch_binding = null; },
    rows => { rows.chat_recovery_legacy_batch_claims[0].broker_task_id = null; },
    rows => { rows.chat_recovery_legacy_batch_claims[0].kind = 'FAKE'; },
    rows => { rows.directus_users[0].status = 'suspended'; },
    rows => { rows.chats[0].hashed_user_id = 'f'.repeat(64); },
    rows => { rows.chats[0].storage_state = 'deleting'; },
    rows => { rows.chat_recovery_chat_deletion_fences = [{ id: CHAT_ID }]; },
  ];
  for (const mutate of mutations) {
    const { database, request } = await legacyAssetFixture();
    mutate(database.rows);
    await assert.rejects(executeOperation(database, 'register_legacy_output_asset_references', request));
    assert.equal(database.rows.chat_recovery_legacy_batch_claims[0].output_asset_references, undefined);
  }
  for (const change of [{ task_identity: COMMITMENT }, { actor_user_id: TASK_ID },
    { hashed_user_id: 'f'.repeat(64) }, { primary_message_id: 'foreign-message' }, { s3_file_keys: null }]) {
    const { database, request } = await legacyAssetFixture();
    await assert.rejects(executeOperation(database, 'register_legacy_output_asset_references', { ...request, ...change }));
    assert.equal(database.rows.chat_recovery_legacy_batch_claims[0].output_asset_references, undefined);
  }
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,storage.background.complete-sealed-recovery
test('legacy asset metadata preserves immutable versions and rejects conflicting references or provenance', async () => {
  const { database, request } = await legacyAssetFixture();
  await executeOperation(database, 'register_legacy_output_asset_references', request);
  for (const change of [{ s3_file_keys: [] }, { content_commitment: 'f'.repeat(64) }, { parent_embed_id: TASK_ID },
    { primary_message_id: request.task_identity }]) {
    await assert.rejects(executeOperation(database, 'register_legacy_output_asset_references', { ...request, ...change }),
      /legacy_asset_reference_mismatch/);
  }
  await executeOperation(database, 'register_legacy_output_asset_references', {
    ...request, output_version: 2, content_commitment: 'f'.repeat(64), s3_file_keys: [],
  });
  const entries = JSON.parse(database.rows.chat_recovery_legacy_batch_claims[0].output_asset_references);
  assert.deepEqual(entries.map(row => [row.output_version, row.s3_file_keys]), [[1, selectedImageFiles], [2, []]]);
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,storage.background.complete-sealed-recovery
test('legacy child asset metadata binds the actual orchestration root turn and prompt', async () => {
  const { database, request } = await legacyAssetFixture();
  const child = '018fdddd-dddd-7ddd-8ddd-dddddddddddd';
  database.rows.chats.push({ id: child, hashed_user_id: request.hashed_user_id });
  database.rows.sub_chat_orchestrations = [{ id: TASK_ID, root_chat_id: CHAT_ID,
    root_turn_id: TURN_ID, hashed_user_id: request.hashed_user_id }];
  database.rows.sub_chat_orchestration_children = [{ child_chat_id: child, orchestration_id: TASK_ID, user_message_id: 'child-prompt' }];
  const body = { ...request, target_chat_id: child, root_turn_id: TURN_ID, primary_message_id: 'child-prompt' };
  for (const change of [{ root_turn_id: null }, { root_turn_id: TASK_ID }, { primary_message_id: 'foreign-prompt' }]) {
    await assert.rejects(executeOperation(database, 'register_legacy_output_asset_references', { ...body, ...change }),
      /legacy_child_identity_mismatch/);
  }
  await executeOperation(database, 'register_legacy_output_asset_references', body);
  assert.deepEqual((await executeOperation(database, 'get_legacy_output_asset_binding', legacyAssetLookup(body))).binding,
    { task_identity: request.task_identity, embed_id: JOB_ID, output_version: 1, content_commitment: COMMITMENT });
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,storage.background.complete-sealed-recovery
test('legacy asset lookup rejects wrong identity ambiguous claims and malformed stored manifests', async () => {
  const { database, request } = await legacyAssetFixture();
  const lookup = legacyAssetLookup(request);
  assert.deepEqual(await executeOperation(database, 'get_legacy_output_asset_binding', lookup), { binding: null });
  await executeOperation(database, 'register_legacy_output_asset_references', request);
  for (const change of [{ hashed_user_id: 'f'.repeat(64) }, { target_chat_id: TASK_ID }, { embed_id: TASK_ID },
    { output_version: 2 }, { hashed_message_id: COMMITMENT }, { parent_embed_id: TASK_ID }]) {
    assert.deepEqual(await executeOperation(database, 'get_legacy_output_asset_binding', { ...lookup, ...change }), { binding: null });
  }
  const claim = database.rows.chat_recovery_legacy_batch_claims[0];
  database.rows.chat_recovery_legacy_batch_claims.push({ ...structuredClone(claim), task_identity: 'f'.repeat(64) });
  await assert.rejects(executeOperation(database, 'get_legacy_output_asset_binding', lookup), /legacy_asset_binding_ambiguous/);
  database.rows.chat_recovery_legacy_batch_claims.pop();
  for (const manifest of [{}, 'null', [{ ...JSON.parse(claim.output_asset_references)[0], s3_file_keys: [{ bucket: 'wrong', key: 'x' }] }]]) {
    claim.output_asset_references = typeof manifest === 'string' ? manifest : JSON.stringify(manifest);
    await assert.rejects(executeOperation(database, 'get_legacy_output_asset_binding', lookup));
  }
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,storage.background.complete-sealed-recovery
test('legacy asset ledger bounds entry count and total bytes and rolls back failed writes', async () => {
  const { database, request } = await legacyAssetFixture();
  await executeOperation(database, 'register_legacy_output_asset_references', { ...request, s3_file_keys: [] });
  const claim = database.rows.chat_recovery_legacy_batch_claims[0];
  const entry = JSON.parse(claim.output_asset_references)[0];
  claim.output_asset_references = JSON.stringify(Array.from({ length: 128 }, (_, index) => ({ ...entry, output_version: index + 1 })));
  await assert.rejects(executeOperation(database, 'register_legacy_output_asset_references', {
    ...request, output_version: 129,
  }), /legacy_asset_references_too_large/);
  const bounded = await legacyAssetFixture();
  const refs = Array.from({ length: 64 }, (_, index) => ({ bucket: 'chatfiles', key: `${index}-` + 'x'.repeat(4093) }));
  await executeOperation(bounded.database, 'register_legacy_output_asset_references', { ...bounded.request, s3_file_keys: refs });
  await assert.rejects(executeOperation(bounded.database, 'register_legacy_output_asset_references', {
    ...bounded.request, output_version: 2, s3_file_keys: refs,
  }), /legacy_asset_references_too_large/);
  const failed = await legacyAssetFixture('ORDINARY', {
    operation: 'update', table: 'chat_recovery_legacy_batch_claims', occurrence: 3,
  });
  await assert.rejects(executeOperation(failed.database, 'register_legacy_output_asset_references', failed.request), /injected update/);
  assert.equal(failed.database.rows.chat_recovery_legacy_batch_claims[0].output_asset_references, undefined);
  await executeOperation(failed.database, 'register_legacy_output_asset_references', failed.request);
  assert.equal(JSON.parse(failed.database.rows.chat_recovery_legacy_batch_claims[0].output_asset_references).length, 1);
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,storage.background.complete-sealed-recovery
test('legacy selected references survive durable completion lifecycle expiry and protocol cutover', async () => {
  const { database, request, now } = await legacyAssetFixture();
  await executeOperation(database, 'register_legacy_output_asset_references', request);
  const original = database.rows.chat_recovery_legacy_batch_claims[0].output_asset_references;
  await executeOperation(database, 'mark_legacy_inference_completed', { protocol_version: 1, task_identity: request.task_identity }, now);
  database.rows.messages.push({ client_message_id: request.task_identity, chat_id: CHAT_ID,
    hashed_user_id: request.hashed_user_id, role: 'assistant', encrypted_content: 'encrypted-assistant' });
  await executeOperation(database, 'acknowledge_legacy_persistence', {
    protocol_version: 1, task_identity: request.task_identity, chat_id: CHAT_ID, hashed_user_id: request.hashed_user_id,
    assistant_message_id: request.task_identity, ciphertext_digest: sha256('encrypted-assistant'),
  }, now);
  assert.equal(database.rows.chat_recovery_legacy_batch_claims[0].state, 'COMPLETED');
  await executeOperation(database, 'cleanup_expired', { protocol_version: 1 }, new Date('2040-01-01T00:00:00Z'));
  await executeOperation(database, 'set_sends_paused', { protocol_version: 1, sends_paused: true });
  await executeOperation(database, 'activate_protocol_epoch', { protocol_version: 1, target_epoch: 1 });
  assert.equal(database.rows.chat_recovery_legacy_batch_claims[0].output_asset_references, original);
  assert.ok((await executeOperation(database, 'get_legacy_output_asset_binding', legacyAssetLookup(request))).binding);
  await assert.rejects(executeOperation(database, 'register_legacy_output_asset_references', { ...request, output_version: 2 }),
    /legacy_asset_claim_mismatch/);
});

async function assetDeletionFixture(injectedFailure = null) {
  const { database, request, now } = await legacyAssetFixture('ORDINARY', injectedFailure);
  await executeOperation(database, 'register_legacy_output_asset_references', request);
  await executeOperation(database, 'register_legacy_output_asset_references', {
    ...request, embed_id: TASK_ID, s3_file_keys: [{ bucket: 'chatfiles', key: 'keep-unrelated-object' }],
  });
  const preflight = structuredClone(selectedImageSeed().chat_turn_preflights[0]);
  preflight.hashed_user_id = request.hashed_user_id;
  database.rows.chat_turn_preflights = [preflight];
  database.rows.chat_recovery_outputs = [];
  await executeOperation(database, 'create_sealed_output', selectedImageOutput({
    hashed_user_id: request.hashed_user_id, content_commitment: COMMITMENT,
  }), now);
  return { database, request, now };
}
const inspectAssets = (request, selector = { embed_ids: [JOB_ID] }) => ({
  protocol_version: 1, hashed_user_id: request.hashed_user_id, ...selector,
});
const fenceAssets = (database, request, now, scope = 'chat') => executeOperation(database, 'invalidate_deletion', {
  protocol_version: 1, hashed_user_id: request.hashed_user_id, scope, ...(scope === 'chat' ? { chat_id: CHAT_ID } : {}),
}, now);

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,storage.background.complete-sealed-recovery
test('asset deletion inspection requires exact bounded selectors and personal deletion authority', async () => {
  const { database, request, now } = await assetDeletionFixture();
  assert.deepEqual(await executeOperation(database, 'inspect_output_asset_references', inspectAssets(request)), { slots: [], next_cursor: null });
  for (const selector of [{}, { embed_ids: [], target_chat_ids: [] }, { embed_ids: [] },
    { embed_ids: [JOB_ID, JOB_ID] }, { embed_ids: ['invalid'] }, { target_chat_ids: Array(129).fill(CHAT_ID) }]) {
    await assert.rejects(executeOperation(database, 'inspect_output_asset_references', inspectAssets(request, selector)),
      /invalid_asset_reference_selector/);
  }
  await fenceAssets(database, request, now);
  const slots = (await executeOperation(database, 'inspect_output_asset_references', inspectAssets(request))).slots;
  assert.equal(slots.length, 2);
  assert.deepEqual(new Set(slots.map(slot => slot.source)), new Set(['sealed', 'legacy']));
  assert.ok(slots.every(slot => slot.embed_id === JOB_ID && slot.target_chat_id === CHAT_ID
    && slot.content_commitment === COMMITMENT));
  assert.deepEqual(await executeOperation(database, 'inspect_output_asset_references', {
    ...inspectAssets(request), hashed_user_id: 'f'.repeat(64),
  }), { slots: [], next_cursor: null });
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,storage.background.complete-sealed-recovery
test('asset release removes only exact deleted slots and preserves unrelated claim entries', async () => {
  const { database, request, now } = await assetDeletionFixture();
  await fenceAssets(database, request, now);
  const { slots } = await executeOperation(database, 'inspect_output_asset_references', inspectAssets(request));
  const released = await executeOperation(database, 'release_output_asset_references', {
    protocol_version: 1, hashed_user_id: request.hashed_user_id, slots,
  });
  assert.equal(released.released.length, 2);
  assert.deepEqual(released.retained, []);
  assert.equal(database.rows.chat_recovery_outputs[0].s3_file_keys, null);
  const entries = JSON.parse(database.rows.chat_recovery_legacy_batch_claims[0].output_asset_references);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].embed_id, TASK_ID);
  assert.equal(entries[0].s3_file_keys[0].key, 'keep-unrelated-object');
  assert.deepEqual((await executeOperation(database, 'inspect_output_asset_references', inspectAssets(request))).slots, []);
  const retry = await executeOperation(database, 'release_output_asset_references', {
    protocol_version: 1, hashed_user_id: request.hashed_user_id, slots,
  });
  assert.deepEqual(retry.released, []);
  assert.equal(retry.retained.length, 2, 'a missing record cannot manufacture release authority for a caller-supplied object');
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,storage.background.complete-sealed-recovery
test('asset release retains any surviving head historical version or key wrapper across owners', async () => {
  for (const survivor of ['head', 'history', 'wrapper']) {
    const { database, request, now } = await assetDeletionFixture();
    await fenceAssets(database, request, now);
    const { slots } = await executeOperation(database, 'inspect_output_asset_references', inspectAssets(request));
    if (survivor === 'head') database.rows.embeds = [{ embed_id: JOB_ID, hashed_user_id: 'f'.repeat(64) }];
    if (survivor === 'history') database.rows.embed_diffs = [{ embed_id: JOB_ID, version_number: 99, hashed_user_id: 'f'.repeat(64) }];
    if (survivor === 'wrapper') database.rows.embed_keys = [{ hashed_embed_id: sha256(JOB_ID), hashed_user_id: 'f'.repeat(64) }];
    const before = structuredClone(database.rows);
    const result = await executeOperation(database, 'release_output_asset_references', {
      protocol_version: 1, hashed_user_id: request.hashed_user_id, slots,
    });
    assert.deepEqual(result.released, []);
    assert.equal(result.retained.length, 2);
    assert.deepEqual(database.rows, before);
  }
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,storage.background.complete-sealed-recovery
test('asset release rejects stale snapshots forged provenance and lost deletion authority', async () => {
  for (const change of [
    slot => ({ ...slot, content_commitment: 'f'.repeat(64) }),
    slot => ({ ...slot, target_chat_id: TASK_ID }),
    slot => ({ ...slot, embed_id: TASK_ID }),
    slot => ({ ...slot, output_version: 10 }),
    slot => ({ ...slot, s3_file_keys: [{ bucket: 'chatfiles', key: 'forged-object' }] }),
  ]) {
    const { database, request, now } = await assetDeletionFixture();
    await fenceAssets(database, request, now);
    const { slots } = await executeOperation(database, 'inspect_output_asset_references', inspectAssets(request));
    const before = structuredClone(database.rows);
    const result = await executeOperation(database, 'release_output_asset_references', {
      protocol_version: 1, hashed_user_id: request.hashed_user_id, slots: slots.map(change),
    });
    assert.deepEqual(result.released, []);
    assert.equal(result.retained.length, 2);
    assert.deepEqual(database.rows, before);
  }
  const { database, request, now } = await assetDeletionFixture();
  await fenceAssets(database, request, now);
  const { slots } = await executeOperation(database, 'inspect_output_asset_references', inspectAssets(request));
  database.rows.chat_recovery_chat_deletion_fences = [];
  const result = await executeOperation(database, 'release_output_asset_references', {
    protocol_version: 1, hashed_user_id: request.hashed_user_id, slots,
  });
  assert.deepEqual(result.released, []);
  assert.equal(result.retained.length, 2);
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,storage.background.complete-sealed-recovery
test('account asset inspection preserves live Team targets and unrelated children in the same claim', async () => {
  const { database, request, now } = await assetDeletionFixture();
  const child = '018fdddd-dddd-7ddd-8ddd-dddddddddddd';
  database.rows.chats.push({ id: child, hashed_user_id: request.hashed_user_id });
  database.rows.sub_chat_orchestrations = [{ id: TASK_ID, root_chat_id: CHAT_ID,
    root_turn_id: TURN_ID, hashed_user_id: request.hashed_user_id }];
  database.rows.sub_chat_orchestration_children = [{ child_chat_id: child, orchestration_id: TASK_ID, user_message_id: 'child-prompt' }];
  await executeOperation(database, 'register_legacy_output_asset_references', {
    ...request, embed_id: OUTBOX_ID, target_chat_id: child, root_turn_id: TURN_ID, primary_message_id: 'child-prompt',
  });
  database.rows.chats.find(row => row.id === child).hashed_team_id = TEAM_HASH;
  await fenceAssets(database, request, now, 'account');
  const { slots } = await executeOperation(database, 'inspect_output_asset_references', inspectAssets(request, { target_chat_ids: [CHAT_ID, child] }));
  assert.equal(slots.length, 3);
  assert.ok(slots.every(slot => slot.target_chat_id === CHAT_ID));
  database.rows.chats = database.rows.chats.filter(row => row.id !== CHAT_ID);
  const result = await executeOperation(database, 'release_output_asset_references', {
    protocol_version: 1, hashed_user_id: request.hashed_user_id, slots,
  });
  assert.equal(result.released.length, 3);
  const remaining = JSON.parse(database.rows.chat_recovery_legacy_batch_claims[0].output_asset_references);
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].target_chat_id, child);
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,storage.background.complete-sealed-recovery
test('asset release rollback restores both legacy and sealed references after a partial transaction failure', async () => {
  const { database, request, now } = await assetDeletionFixture({
    operation: 'update', table: 'chat_recovery_outputs', occurrence: 3,
  });
  await fenceAssets(database, request, now);
  const { slots } = await executeOperation(database, 'inspect_output_asset_references', inspectAssets(request));
  const before = structuredClone(database.rows);
  const release = () => executeOperation(database, 'release_output_asset_references', {
    protocol_version: 1, hashed_user_id: request.hashed_user_id, slots,
  });
  await assert.rejects(release(), /injected update/);
  assert.deepEqual(database.rows, before);
  assert.equal((await release()).released.length, 2);
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,storage.background.complete-sealed-recovery
test('asset release validates bounded exact manifests and preserves account claim embed lock order', async () => {
  const { database, request, now } = await assetDeletionFixture();
  await fenceAssets(database, request, now);
  const { slots } = await executeOperation(database, 'inspect_output_asset_references', inspectAssets(request));
  for (const invalid of [[slots[0], slots[0]], Array(129).fill(slots[0]),
    [{ ...slots[0], source: 'unknown' }], [{ ...slots[0], s3_file_keys: null }],
    [{ ...slots[0], unexpected_key: 'not-allowed' }]]) {
    await assert.rejects(executeOperation(database, 'release_output_asset_references', {
      protocol_version: 1, hashed_user_id: request.hashed_user_id, slots: invalid,
    }), /invalid_asset_reference_slots/);
  }
  const before = database.lockEvents.length;
  await executeOperation(database, 'release_output_asset_references', {
    protocol_version: 1, hashed_user_id: request.hashed_user_id, slots,
  });
  const locks = database.lockEvents.slice(before);
  assert.equal(locks[0], `advisory:account-recovery:${request.hashed_user_id}`);
  assert.ok(locks.indexOf('row:chat_recovery_legacy_batch_claims') < locks.indexOf(`advisory:embed:${JOB_ID}`));
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,storage.background.complete-sealed-recovery
test('concurrent fenced registration cannot replace released slots or remove unrelated metadata', async () => {
  for (const registrationFirst of [true, false]) {
    const { database, request, now } = await assetDeletionFixture();
    await fenceAssets(database, request, now);
    const { slots } = await executeOperation(database, 'inspect_output_asset_references', inspectAssets(request));
    const register = () => executeOperation(database, 'register_legacy_output_asset_references', {
      ...request, output_version: 3, s3_file_keys: [{ bucket: 'chatfiles', key: 'racing-object' }],
    });
    const release = () => executeOperation(database, 'release_output_asset_references', {
      protocol_version: 1, hashed_user_id: request.hashed_user_id, slots,
    });
    const results = await Promise.allSettled(registrationFirst ? [register(), release()] : [release(), register()]);
    assert.equal(results[registrationFirst ? 0 : 1].status, 'rejected');
    assert.equal(results[registrationFirst ? 1 : 0].status, 'fulfilled');
    const remaining = JSON.parse(database.rows.chat_recovery_legacy_batch_claims[0].output_asset_references);
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0].embed_id, TASK_ID);
    assert.equal(remaining[0].s3_file_keys[0].key, 'keep-unrelated-object');
  }
});

const assetPageUuid = index => `018f9999-9999-7999-8999-${index.toString(16).padStart(12, '0')}`;
async function inspectAllAssetPages(database, request) {
  const pages = [];
  let after = null;
  do {
    const page = await executeOperation(database, 'inspect_output_asset_references', { ...request, after });
    assert.ok(page.slots.length <= 128);
    assert.ok(Buffer.byteLength(JSON.stringify(page), 'utf8') <= 512 * 1024);
    if (after && page.next_cursor) {
      const before = [after.source, after.record_id, after.embed_id], next = [page.next_cursor.source, page.next_cursor.record_id, page.next_cursor.embed_id];
      const firstDifferent = before.findIndex((value, index) => value !== next[index]);
      assert.ok(firstDifferent >= 0 ? next[firstDifferent] > before[firstDifferent] : page.next_cursor.output_version > after.output_version);
    }
    pages.push(page);
    after = page.next_cursor;
    assert.ok(pages.length <= 10, 'bounded fixture inventory must make cursor progress');
  } while (after);
  return pages;
}

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,storage.background.complete-sealed-recovery
test('asset inspection pages more than 128 cross-claim and sealed slots and releases each bounded batch', async () => {
  const { database, request, now } = await assetDeletionFixture();
  await fenceAssets(database, request, now);
  const originalClaim = database.rows.chat_recovery_legacy_batch_claims[0];
  const entry = JSON.parse(originalClaim.output_asset_references).find(value => value.embed_id === JOB_ID);
  database.rows.chat_recovery_legacy_batch_claims = Array.from({ length: 140 }, (_, index) => ({
    ...structuredClone(originalClaim), id: assetPageUuid(index), output_asset_references: JSON.stringify([entry]),
  }));
  const output = database.rows.chat_recovery_outputs[0];
  database.rows.chat_recovery_outputs = Array.from({ length: 150 }, (_, index) => ({
    ...structuredClone(output), id: assetPageUuid(index), output_version: index + 1,
  }));
  const inspect = inspectAssets(request, { target_chat_ids: [CHAT_ID] });
  const pages = await inspectAllAssetPages(database, inspect);
  const slots = pages.flatMap(page => page.slots);
  assert.equal(slots.length, 290);
  assert.equal(new Set(slots.map(slot => `${slot.source}:${slot.record_id}:${slot.embed_id}:${slot.output_version}`)).size, 290);
  assert.ok(slots.slice(0, 140).every(slot => slot.source === 'legacy'));
  assert.ok(slots.slice(140).every(slot => slot.source === 'sealed'));
  for (const page of pages) {
    const result = await executeOperation(database, 'release_output_asset_references', {
      protocol_version: 1, hashed_user_id: request.hashed_user_id, slots: page.slots,
    });
    assert.equal(result.released.length, page.slots.length);
    assert.deepEqual(result.retained, []);
  }
  assert.deepEqual(await executeOperation(database, 'inspect_output_asset_references', inspect), { slots: [], next_cursor: null });
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,storage.background.complete-sealed-recovery
test('asset cursor resumes within a claim when the entry count fills the previous page', async () => {
  const { database, request, now } = await assetDeletionFixture();
  await fenceAssets(database, request, now);
  database.rows.chat_recovery_outputs = [];
  const claim = database.rows.chat_recovery_legacy_batch_claims[0];
  const entry = JSON.parse(claim.output_asset_references)[0];
  database.rows.chat_recovery_legacy_batch_claims = [
    { ...structuredClone(claim), id: assetPageUuid(1), output_asset_references: JSON.stringify([entry, { ...entry, output_version: 2 }]) },
    { ...structuredClone(claim), id: assetPageUuid(2), output_asset_references: JSON.stringify(Array.from({ length: 128 }, (_, index) => ({ ...entry, output_version: index + 1 }))) },
  ];
  const pages = await inspectAllAssetPages(database, inspectAssets(request));
  assert.equal(pages[0].slots.length, 128);
  assert.deepEqual(pages[0].next_cursor, { source: 'legacy', record_id: assetPageUuid(2), embed_id: JOB_ID, output_version: 126 });
  assert.deepEqual(pages[1].slots.map(slot => slot.output_version), [127, 128]);
  assert.equal(pages[1].next_cursor, null);
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,storage.background.complete-sealed-recovery
test('asset cursor resumes an exact claim entry when the byte budget fills before 128 slots', async () => {
  const { database, request, now } = await assetDeletionFixture();
  await fenceAssets(database, request, now);
  database.rows.chat_recovery_outputs = [];
  const claim = database.rows.chat_recovery_legacy_batch_claims[0];
  const entry = JSON.parse(claim.output_asset_references)[0];
  const refs = length => Array.from({ length: 64 }, (_, index) => ({ bucket: 'chatfiles', key: `${index}-` + 'x'.repeat(length) }));
  database.rows.chat_recovery_legacy_batch_claims = [
    { ...structuredClone(claim), id: assetPageUuid(1), output_asset_references: JSON.stringify([{ ...entry, s3_file_keys: refs(4093) }]) },
    { ...structuredClone(claim), id: assetPageUuid(2), output_asset_references: JSON.stringify([
      { ...entry, output_version: 1, s3_file_keys: refs(2200) },
      { ...entry, output_version: 2, s3_file_keys: refs(2200) },
    ]) },
  ];
  const pages = await inspectAllAssetPages(database, inspectAssets(request));
  assert.equal(pages.length, 2);
  assert.equal(pages[0].slots.length, 2);
  assert.deepEqual(pages[0].next_cursor, { source: 'legacy', record_id: assetPageUuid(2), embed_id: JOB_ID, output_version: 1 });
  assert.equal(pages[1].slots.length, 1);
  assert.equal(pages[1].slots[0].output_version, 2);
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,storage.background.complete-sealed-recovery
test('asset pagination advances through retained candidates and rejects malformed cursor shapes', async () => {
  const { database, request } = await assetDeletionFixture();
  const claim = database.rows.chat_recovery_legacy_batch_claims[0];
  const entry = JSON.parse(claim.output_asset_references)[0];
  database.rows.chat_recovery_legacy_batch_claims = Array.from({ length: 140 }, (_, index) => ({
    ...structuredClone(claim), id: assetPageUuid(index), output_asset_references: JSON.stringify([entry]),
  }));
  const pages = await inspectAllAssetPages(database, inspectAssets(request));
  assert.equal(pages[0].slots.length, 0, 'lack of a deletion fence cannot become release authority');
  assert.ok(pages[0].next_cursor);
  assert.equal(pages.flatMap(page => page.slots).length, 0);
  assert.equal(pages.at(-1).next_cursor, null);
  for (const after of [{}, { source: 'unknown', record_id: JOB_ID, embed_id: JOB_ID, output_version: 1 },
    { source: 'legacy', record_id: JOB_ID, embed_id: JOB_ID, output_version: 0 },
    { source: 'legacy', record_id: JOB_ID, embed_id: JOB_ID, output_version: 1, unexpected: true }]) {
    await assert.rejects(executeOperation(database, 'inspect_output_asset_references', { ...inspectAssets(request), after }), /invalid_asset_reference_cursor/);
  }
});

async function messageAssetFixture() {
  const setup = await assetDeletionFixture();
  const { database, request, now } = setup;
  const secondMessage = request.task_identity;
  database.rows.messages = [
    { client_message_id: 'user-message-1', chat_id: CHAT_ID, hashed_user_id: request.hashed_user_id, role: 'user' },
    { client_message_id: secondMessage, chat_id: CHAT_ID, hashed_user_id: request.hashed_user_id, role: 'assistant' },
  ];
  await executeOperation(database, 'register_legacy_output_asset_references', {
    ...request, embed_id: OUTBOX_ID, primary_message_id: secondMessage,
  });
  await executeOperation(database, 'create_sealed_output', selectedImageOutput({ record_id: OUTBOX_ID,
    subject_id: OUTBOX_ID, hashed_user_id: request.hashed_user_id, content_commitment: COMMITMENT,
    hashed_message_id: sha256(secondMessage),
  }), now);
  const fence = () => executeOperation(database, 'invalidate_deletion', { protocol_version: 1,
    hashed_user_id: request.hashed_user_id, scope: 'message', chat_id: CHAT_ID, message_id: 'user-message-1' }, now);
  return { ...setup, secondMessage, fence };
}

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,storage.background.complete-sealed-recovery
test('exact message deletion releases only its assets in a live chat and retries after the row is gone', async () => {
  const { database, request, secondMessage, fence } = await messageAssetFixture();
  const expected = { message_deletion_fenced: true, chat_id: CHAT_ID, hashed_message_id: sha256('user-message-1') };
  assert.deepEqual(await fence(), expected);
  const row = database.rows.chat_recovery_chat_deletion_fences[0];
  assert.equal(row.scope, 'message');
  assert.equal(row.id, '3a34ef76-e550-5527-b2c1-a306a4b0fafa', 'matches the independent Python uuid.uuid5 NIL vector');
  assert.notEqual(row.id, CHAT_ID);
  assert.equal(row.hashed_user_id, request.hashed_user_id);
  assert.equal(row.hashed_message_id, expected.hashed_message_id);
  assert.deepEqual((await executeOperation(database, 'lookup_chat_deletion_fences', {
    protocol_version: 1, hashed_user_id: request.hashed_user_id, chat_ids: [CHAT_ID, row.id],
  })).fenced_chat_ids, []);
  assert.equal(database.rows.chat_recovery_legacy_batch_claims[0].state, 'CLAIMED');
  assert.equal(database.rows.chat_recovery_outputs.find(value => value.hashed_message_id === sha256(secondMessage)).state, 'PENDING');
  database.rows.messages = database.rows.messages.filter(value => value.client_message_id !== 'user-message-1');
  assert.deepEqual(await fence(), expected);
  const inspect = inspectAssets(request, { target_chat_ids: [CHAT_ID], hashed_message_id: expected.hashed_message_id });
  const { slots } = await executeOperation(database, 'inspect_output_asset_references', inspect);
  assert.equal(slots.length, 3);
  assert.ok(slots.every(slot => slot.embed_id !== OUTBOX_ID));
  const released = await executeOperation(database, 'release_output_asset_references', {
    protocol_version: 1, hashed_user_id: request.hashed_user_id, slots,
  });
  assert.equal(released.released.length, 3);
  assert.deepEqual(released.retained, []);
  assert.equal(database.rows.chats.length, 1, 'the live chat is never fenced or deleted');
  const remaining = JSON.parse(database.rows.chat_recovery_legacy_batch_claims[0].output_asset_references);
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].hashed_message_id, sha256(secondMessage));
  assert.ok(database.rows.chat_recovery_outputs.find(value => value.subject_id === OUTBOX_ID).s3_file_keys);
  assert.deepEqual((await executeOperation(database, 'inspect_output_asset_references', {
    ...inspect, hashed_message_id: sha256(secondMessage),
  })).slots, [], 'another message cannot borrow the first message fence');
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,storage.background.complete-sealed-recovery
test('message fences reject stale legacy new and replayed sealed references while another message remains writable', async () => {
  const { database, request, secondMessage, fence } = await messageAssetFixture();
  await fence();
  await assert.rejects(executeOperation(database, 'register_legacy_output_asset_references', {
    ...request, embed_id: BILLING_ID,
  }), /message_output_deleted/);
  const output = selectedImageOutput({ hashed_user_id: request.hashed_user_id, content_commitment: COMMITMENT });
  for (const recordId of [output.record_id, TASK_ID]) {
    await assert.rejects(executeOperation(database, 'create_sealed_output', { ...output, record_id: recordId }), /message_output_deleted/);
  }
  const replay = Object.fromEntries(['protocol_version', 'record_id', 'hashed_user_id', 'preflight_id', 'root_chat_id',
    'target_chat_id', 'subject_id', 'output_kind', 'output_version', 'content_commitment', 'hashed_message_id']
    .map(field => [field, output[field]]));
  await assert.rejects(executeOperation(database, 'get_replay_output', replay), /message_output_deleted/);
  await assert.rejects(executeOperation(database, 'acknowledge_output_embed', selectedImageAck({
    hashed_user_id: request.hashed_user_id,
  })), /recovery_output_not_found/);
  await executeOperation(database, 'register_legacy_output_asset_references', {
    ...request, embed_id: BILLING_ID, primary_message_id: secondMessage,
  });
  await executeOperation(database, 'create_sealed_output', {
    ...output, record_id: BILLING_ID, subject_id: BILLING_ID, hashed_message_id: sha256(secondMessage),
  });
  assert.equal(database.rows.chat_recovery_legacy_batch_claims[0].state, 'CLAIMED');
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,storage.background.complete-sealed-recovery
test('message deletion fences reject foreign owner chat and Team target substitutions', async () => {
  for (const change of [{ hashed_user_id: 'f'.repeat(64) }, { chat_id: TASK_ID }]) {
    const { database, request } = await messageAssetFixture();
    await assert.rejects(executeOperation(database, 'invalidate_deletion', { protocol_version: 1,
      hashed_user_id: request.hashed_user_id, scope: 'message', chat_id: CHAT_ID, message_id: 'user-message-1', ...change }));
    assert.deepEqual(database.rows.chat_recovery_chat_deletion_fences ?? [], []);
  }
  const { database, fence } = await messageAssetFixture();
  database.rows.chats[0].hashed_team_id = TEAM_HASH;
  await assert.rejects(fence(), /chat_not_found/);
  assert.deepEqual(database.rows.chat_recovery_chat_deletion_fences ?? [], []);
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,storage.background.complete-sealed-recovery
test('owned message deletion can fence pending references without a hot message and cannot revive them', async () => {
  const { database, request, fence } = await messageAssetFixture();
  database.rows.messages = [];
  assert.deepEqual(await fence(), { message_deletion_fenced: true, chat_id: CHAT_ID, hashed_message_id: sha256('user-message-1') });
  assert.deepEqual(await fence(), { message_deletion_fenced: true, chat_id: CHAT_ID, hashed_message_id: sha256('user-message-1') });
  await assert.rejects(executeOperation(database, 'register_legacy_output_asset_references', {
    ...request, embed_id: BILLING_ID,
  }), /message_output_deleted/);
  assert.equal(database.rows.chat_recovery_chat_deletion_fences.length, 1);
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,storage.background.complete-sealed-recovery
test('message fencing preserves PREPARING writer leases and exact release waits for the existing settle grace', async () => {
  const { database, request, now, fence } = await messageAssetFixture();
  const output = database.rows.chat_recovery_outputs.find(row => row.subject_id === JOB_ID);
  output.state = 'PREPARING';
  output.payload_storage = 's3';
  output.sealed_payload = null;
  output.payload_s3_key = `chat-recovery/v2/bb/${output.id}/${COMMITMENT}.json`;
  output.payload_size_bytes = 300000;
  output.payload_verified_regions = null;
  output.writer_lease_until = new Date(now.getTime() + 90_000);
  await fence();
  const protectedRow = database.rows.chat_recovery_outputs.find(row => row.subject_id === JOB_ID);
  assert.equal(protectedRow.state, 'PREPARING');
  assert.equal(protectedRow.deleted_at, undefined);
  assert.equal(new Date(protectedRow.writer_lease_until).getTime(), now.getTime() + 90_000);
  const { slots } = await executeOperation(database, 'inspect_output_asset_references', inspectAssets(request, {
    target_chat_ids: [CHAT_ID], hashed_message_id: sha256('user-message-1'),
  }));
  const selected = slots.filter(slot => slot.source === 'sealed');
  assert.equal(selected.length, 1);
  const release = when => executeOperation(database, 'release_output_asset_references', {
    protocol_version: 1, hashed_user_id: request.hashed_user_id, slots: selected,
  }, when);
  assert.equal((await release(now)).retained.length, 1);
  assert.equal((await release(new Date(now.getTime() + 179_999))).retained.length, 1);
  assert.equal((await release(new Date(now.getTime() + 180_001))).released.length, 1);
  assert.equal(database.rows.chat_recovery_outputs.find(row => row.subject_id === JOB_ID).s3_file_keys, null);
  await assert.rejects(executeOperation(database, 'create_sealed_output', selectedImageOutput({
    hashed_user_id: request.hashed_user_id,
  })), /message_output_deleted/);
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,storage.background.complete-sealed-recovery
test('selected storage message identity is required and immutable for save and replay probes', async () => {
  const database = fakeDatabase(selectedImageSeed());
  const output = selectedImageOutput({ content_commitment: COMMITMENT });
  await assert.rejects(executeOperation(database, 'create_sealed_output', { ...output, hashed_message_id: null }), /invalid_message_id/);
  await executeOperation(database, 'create_sealed_output', output);
  const replay = Object.fromEntries(['protocol_version', 'record_id', 'hashed_user_id', 'preflight_id', 'root_chat_id',
    'target_chat_id', 'subject_id', 'output_kind', 'output_version', 'content_commitment', 'hashed_message_id']
    .map(field => [field, output[field]]));
  for (const state of ['PENDING', 'ACKNOWLEDGED']) {
    database.rows.chat_recovery_outputs[0].state = state;
    assert.equal((await executeOperation(database, 'get_replay_output', replay)).status, state);
    for (const hashed_message_id of [null, sha256('other-message')]) {
      await assert.rejects(executeOperation(database, 'get_replay_output', { ...replay, hashed_message_id }), /replay_output_mismatch/);
      await assert.rejects(executeOperation(database, 'create_sealed_output', { ...output, hashed_message_id }),
        hashed_message_id === null ? /invalid_message_id/ : /sealed_output_mismatch/);
    }
  }
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,storage.background.complete-sealed-recovery
test('registered producer replay cannot borrow selected assets from another message header', async () => {
  const database = fakeDatabase(producerSeed());
  const producer = producerBody();
  await executeOperation(database, 'register_output_producer', producer);
  const output = selectedImageOutput({ record_id: PRODUCER_RECORD, subject_id: PRODUCER_EMBED, output_version: 1,
    producer_intent_id: PRODUCER_TASK, producer_ordinal: 0, producer_task_name: producer.task_name,
    producer_kwargs_binding: producer.kwargs_binding, content_commitment: COMMITMENT });
  await executeOperation(database, 'create_sealed_output', output);
  const probe = { protocol_version: 1, producer_intent_id: PRODUCER_TASK, task_name: producer.task_name,
    kwargs_binding: producer.kwargs_binding, ordinal: 0, content_commitment: COMMITMENT,
    hashed_message_id: output.hashed_message_id };
  assert.equal((await executeOperation(database, 'get_producer_output', probe)).status, 'PENDING');
  await assert.rejects(executeOperation(database, 'get_producer_output', { ...probe, hashed_message_id: sha256('other-message') }),
    /producer_content_mismatch/);
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,storage.background.complete-sealed-recovery
test('message asset inventory requires one exact target and does not let malformed filters widen scope', async () => {
  const { database, request, fence } = await messageAssetFixture();
  await fence();
  for (const selector of [{ embed_ids: [JOB_ID], hashed_message_id: sha256('user-message-1') },
    { target_chat_ids: [CHAT_ID, TASK_ID], hashed_message_id: sha256('user-message-1') },
    { target_chat_ids: [CHAT_ID], hashed_message_id: 'invalid' }]) {
    await assert.rejects(executeOperation(database, 'inspect_output_asset_references', inspectAssets(request, selector)));
  }
});

test('epoch-zero queued batch freezes ordered scope and claims provider execution once', async () => {
  // contract-test: storage.recovery.durable-outputs
  const actorId = '018f1212-1212-7121-8121-121212121212';
  const ownerHash = sha256(actorId);
  const taskIdentity = sha256(`${actorId}:${CHAT_ID}:queued-1`);
  const now = new Date('2029-01-01T00:00:00Z');
  const database = fakeDatabase({
    ...protocolSeed(),
    directus_users: [{ id: actorId, status: 'active' }],
    chats: [{ id: CHAT_ID, hashed_user_id: ownerHash }],
    messages: [], // queued encrypted messages may not yet be canonical
  });
  const body = {
    protocol_version: 1, actor_user_id: actorId, hashed_user_id: ownerHash,
    chat_id: CHAT_ID, first_message_id: 'queued-1', hashed_team_id: null,
    task_identity: taskIdentity, celery_task_id: PRODUCER_TASK,
    members: [
      { message_id: 'queued-1', chat_id: CHAT_ID, hashed_user_id: ownerHash,
        payload_commitment: 'a'.repeat(64) },
      { message_id: 'queued-2', chat_id: CHAT_ID, hashed_user_id: ownerHash,
        payload_commitment: 'b'.repeat(64) },
    ],
    batch_commitment: 'c'.repeat(64),
  };
  assert.deepEqual(await executeOperation(database, 'prepare_legacy_batch', body, now), {
    task_identity: taskIdentity, status: 'PREPARED', execution_claimed: false, idempotent: false,
  });
  assert.equal((await executeOperation(database, 'prepare_legacy_batch', body, now)).idempotent, true);
  await assert.rejects(executeOperation(database, 'prepare_legacy_batch', {
    ...body, batch_commitment: 'd'.repeat(64),
  }, now), (error) => error.code === 'legacy_batch_mismatch');
  await assert.rejects(executeOperation(database, 'prepare_legacy_batch', {
    ...body, members: [body.members[0], { ...body.members[1],
      hashed_user_id: 'f'.repeat(64) }],
  }, now), (error) => error.code === 'legacy_batch_scope_mismatch');
  database.rows.messages.push({
    id: OUTBOX_ID, client_message_id: PRODUCER_TASK,
    chat_id: CHAT_ID, hashed_user_id: ownerHash, role: 'assistant',
    encrypted_content: 'prior-client-ciphertext',
  });
  assert.equal((await executeOperation(database, 'claim_legacy_batch', body, now)).claimed, false);
  database.rows.messages = [];
  assert.equal((await executeOperation(database, 'claim_legacy_batch', body, now)).claimed, true);
  assert.equal((await executeOperation(database, 'claim_legacy_batch', body, now)).claimed, false);
  assert.equal((await executeOperation(database, 'prepare_legacy_batch', body, now))
    .execution_claimed, true);
  const release = await executeOperation(database, 'release_legacy_inference', {
    protocol_version: 1, task_identity: taskIdentity,
  }, now);
  assert.equal(release.held, true);
  assert.equal(database.rows.chat_recovery_protocol_state[0].legacy_in_flight, 1);
  assert.equal(database.rows.chat_recovery_protocol_state[0]
    .legacy_task_lifecycle[0].admission.batch_commitment, body.batch_commitment);
  const deleted = await executeOperation(database, 'invalidate_deletion', {
    protocol_version: 1, hashed_user_id: ownerHash, scope: 'chat', chat_id: CHAT_ID,
  }, now);
  assert.equal(deleted.invalidated_legacy_batches, 1);
  assert.equal(database.rows.chat_recovery_legacy_batch_claims[0].state, 'INVALIDATED');
  await assert.rejects(executeOperation(database, 'claim_legacy_batch', body, now),
    (error) => error.code === 'producer_chat_deleted');
});

test('epoch-zero batch claim rejects deletion, plain admission upgrade, and cutover', async () => {
  // contract-test: storage.recovery.durable-outputs
  const actorId = '018f1212-1212-7121-8121-121212121212';
  const ownerHash = sha256(actorId);
  const taskIdentity = sha256(`${actorId}:${CHAT_ID}:queued-1`);
  const now = new Date('2029-01-01T00:00:00Z');
  const seed = {
    ...protocolSeed(),
    directus_users: [{ id: actorId, status: 'active' }],
    chats: [{ id: CHAT_ID, hashed_user_id: ownerHash }],
  };
  const body = {
    protocol_version: 1, actor_user_id: actorId, hashed_user_id: ownerHash,
    chat_id: CHAT_ID, first_message_id: 'queued-1', hashed_team_id: null,
    task_identity: taskIdentity, celery_task_id: PRODUCER_TASK,
    members: [{ message_id: 'queued-1', chat_id: CHAT_ID, hashed_user_id: ownerHash,
      payload_commitment: 'a'.repeat(64) }],
    batch_commitment: 'c'.repeat(64),
  };
  const plain = fakeDatabase(seed);
  await executeOperation(plain, 'admit_legacy_inference', {
    protocol_version: 1, task_identity: taskIdentity,
  }, now);
  await assert.rejects(executeOperation(plain, 'prepare_legacy_batch', body, now),
    (error) => error.code === 'legacy_batch_mismatch');
  const deleting = fakeDatabase(seed);
  deleting.rows.chat_recovery_chat_deletion_fences = [{
    id: CHAT_ID, chat_id: CHAT_ID, hashed_user_id: ownerHash,
  }];
  await assert.rejects(executeOperation(deleting, 'prepare_legacy_batch', body, now),
    (error) => error.code === 'producer_chat_deleted');
  const cutover = fakeDatabase(protocolSeed({ epoch: 1, paused: true }));
  cutover.rows.directus_users = seed.directus_users;
  cutover.rows.chats = seed.chats;
  await assert.rejects(executeOperation(cutover, 'prepare_legacy_batch', body, now),
    (error) => error.code === 'client_update_required');
});

test('authenticated ordinary legacy admission authorizes delayed canonical user message', async () => {
  // contract-test: storage.recovery.durable-outputs
  const actorId = '018f1212-1212-7121-8121-121212121212';
  const ownerHash = sha256(actorId);
  const taskIdentity = sha256(`${actorId}:${CHAT_ID}:user-message-1`);
  const now = new Date('2029-01-01T00:00:00Z');
  const database = fakeDatabase({
    ...protocolSeed(), directus_users: [{ id: actorId, status: 'active' }],
    chats: [{ id: CHAT_ID, hashed_user_id: ownerHash }], messages: [],
  });
  const admission = {
    protocol_version: 1, task_identity: taskIdentity, actor_user_id: actorId,
    hashed_user_id: ownerHash, chat_id: CHAT_ID,
    first_message_id: 'user-message-1', hashed_team_id: null,
  };
  assert.equal((await executeOperation(database, 'admit_legacy_inference', admission, now))
    .admission_recorded, true);
  const invocation = { ...admission, broker_task_id: taskIdentity,
    dispatch_binding: 'f'.repeat(64) };
  assert.equal((await executeOperation(database, 'bind_ordinary_legacy_dispatch',
    invocation, now)).enqueue_allowed, true);
  assert.equal((await executeOperation(database, 'bind_ordinary_legacy_dispatch',
    invocation, now)).idempotent, true);
  await assert.rejects(executeOperation(database, 'bind_ordinary_legacy_dispatch', {
    ...invocation, dispatch_binding: 'e'.repeat(64),
  }, now), (error) => error.code === 'legacy_dispatch_mismatch');
  await assert.rejects(executeOperation(database, 'claim_legacy_inference_start', {
    ...invocation, broker_task_id: 'other-task',
  }, now), (error) => error.code === 'legacy_dispatch_mismatch');
  database.rows.messages.push({
    id: OUTBOX_ID, client_message_id: taskIdentity,
    chat_id: CHAT_ID, hashed_user_id: ownerHash, role: 'assistant',
    encrypted_content: 'prior-client-ciphertext',
  });
  assert.equal((await executeOperation(database, 'bind_ordinary_legacy_dispatch',
    invocation, now)).enqueue_allowed, false);
  assert.equal((await executeOperation(database, 'claim_legacy_inference_start',
    invocation, now)).claimed, false);
  database.rows.messages = [];
  assert.deepEqual(await executeOperation(database, 'claim_legacy_inference_start',
    invocation, now), { authorized: true, claimed: true,
    task_identity: taskIdentity, status: 'RUNNING' });
  assert.deepEqual(await executeOperation(database, 'claim_legacy_inference_start',
    invocation, now), { authorized: false, claimed: false,
    task_identity: taskIdentity, status: 'CLAIMED' });
  assert.equal((await executeOperation(database, 'bind_ordinary_legacy_dispatch',
    invocation, now)).enqueue_allowed, false);
  await assert.rejects(executeOperation(database, 'admit_legacy_inference', {
    ...admission, first_message_id: 'other',
  }, now), (error) => error.code === 'legacy_admission_identity_mismatch');
  assert.equal((await executeOperation(database, 'register_legacy_output_producer', {
    protocol_version: 1, task_uuid: PRODUCER_TASK,
    task_name: 'apps.images.tasks.generate_image', kwargs_binding: 'd'.repeat(64),
    actor_user_id: actorId, hashed_user_id: ownerHash, legacy_task_identity: taskIdentity,
    root_chat_id: CHAT_ID, target_chat_id: CHAT_ID, root_turn_id: null,
    root_user_message_id: 'user-message-1', primary_message_id: 'user-message-1',
    primary_embed_id: PRODUCER_EMBED,
  }, now)).status, 'LEGACY_AUTHORIZED');
  database.rows.chat_recovery_protocol_state[0].legacy_task_lifecycle[0].expires_at =
    '2028-01-01T00:00:00Z';
  const later = new Date('2029-01-02T00:00:00Z');
  assert.equal((await executeOperation(database, 'admit_legacy_inference', admission, later))
    .admitted, false);
  assert.equal((await executeOperation(database, 'claim_legacy_inference_start',
    invocation, later)).claimed, false);
  assert.equal(database.rows.chat_recovery_legacy_batch_claims[0].state, 'CLAIMED');
});

test('durable batch claim survives lifecycle pruning and never repeats provider execution', async () => {
  // contract-test: storage.recovery.durable-outputs
  const actorId = '018f1212-1212-7121-8121-121212121212';
  const ownerHash = sha256(actorId);
  const taskIdentity = sha256(`${actorId}:${CHAT_ID}:queued-1`);
  const now = new Date('2029-01-01T00:00:00Z');
  const database = fakeDatabase({
    ...protocolSeed(), directus_users: [{ id: actorId, status: 'active' }],
    chats: [{ id: CHAT_ID, hashed_user_id: ownerHash }],
  });
  const body = {
    protocol_version: 1, actor_user_id: actorId, hashed_user_id: ownerHash,
    chat_id: CHAT_ID, first_message_id: 'queued-1', hashed_team_id: null,
    task_identity: taskIdentity, celery_task_id: PRODUCER_TASK,
    members: [{ message_id: 'queued-1', chat_id: CHAT_ID, hashed_user_id: ownerHash,
      payload_commitment: 'a'.repeat(64) }], batch_commitment: 'c'.repeat(64),
  };
  await executeOperation(database, 'prepare_legacy_batch', body, now);
  assert.equal((await executeOperation(database, 'claim_legacy_batch', body, now)).claimed, true);
  database.rows.chat_recovery_protocol_state[0].legacy_task_lifecycle[0].expires_at =
    '2028-01-01T00:00:00Z';
  const later = new Date('2029-01-02T00:00:00Z');
  assert.equal((await executeOperation(database, 'prepare_legacy_batch', body, later))
    .execution_claimed, true);
  assert.equal(database.rows.chat_recovery_protocol_state[0].legacy_in_flight, 0);
  assert.equal((await executeOperation(database, 'claim_legacy_batch', body, later)).claimed, false);
  await assert.rejects(executeOperation(database, 'admit_legacy_inference', {
    protocol_version: 1, task_identity: taskIdentity, actor_user_id: actorId,
    hashed_user_id: ownerHash, chat_id: CHAT_ID,
    first_message_id: 'queued-1', hashed_team_id: null,
  }, later), (error) => error.code === 'legacy_task_identity_reserved');
  await assert.rejects(executeOperation(database, 'prepare_legacy_batch', {
    ...body, batch_commitment: 'd'.repeat(64),
  }, later), (error) => error.code === 'legacy_batch_mismatch');
  database.rows.chat_recovery_protocol_state[0].sends_paused = true;
  await assert.rejects(executeOperation(database, 'activate_protocol_epoch', {
    protocol_version: 1, target_epoch: 1,
  }, later), (error) => error.code === 'legacy_batches_pending');
  assert.equal(database.rows.chat_recovery_legacy_batch_claims[0].state, 'CLAIMED');
});

test('batch cutover requires worker completion and canonical persistence together', async () => {
  // contract-test: storage.recovery.durable-outputs
  const actorId = '018f1212-1212-7121-8121-121212121212';
  const ownerHash = sha256(actorId);
  const taskIdentity = sha256(`${actorId}:${CHAT_ID}:queued-1`);
  const now = new Date('2029-01-01T00:00:00Z');
  const database = fakeDatabase({
    ...protocolSeed(), directus_users: [{ id: actorId, status: 'active' }],
    chats: [{ id: CHAT_ID, hashed_user_id: ownerHash }],
  });
  const body = {
    protocol_version: 1, actor_user_id: actorId, hashed_user_id: ownerHash,
    chat_id: CHAT_ID, first_message_id: 'queued-1', hashed_team_id: null,
    task_identity: taskIdentity, celery_task_id: PRODUCER_TASK,
    members: [{ message_id: 'queued-1', chat_id: CHAT_ID, hashed_user_id: ownerHash,
      payload_commitment: 'a'.repeat(64) }], batch_commitment: 'c'.repeat(64),
  };
  await executeOperation(database, 'prepare_legacy_batch', body, now);
  await executeOperation(database, 'claim_legacy_batch', body, now);
  await executeOperation(database, 'mark_legacy_inference_completed', {
    protocol_version: 1, task_identity: taskIdentity,
  }, now);
  assert.equal(database.rows.chat_recovery_legacy_batch_claims[0].state, 'CLAIMED');
  assert.equal((await executeOperation(database, 'acknowledge_legacy_persistence', {
    protocol_version: 1, task_identity: PRODUCER_TASK,
  }, now)).output_receipt_required, true);
  database.rows.messages = [{
    id: OUTBOX_ID, client_message_id: PRODUCER_TASK,
    chat_id: CHAT_ID, hashed_user_id: ownerHash,
    role: 'assistant', encrypted_content: 'sealed-client-ciphertext',
  }];
  assert.notEqual(database.rows.messages[0].id, database.rows.messages[0].client_message_id);
  await assert.rejects(executeOperation(database, 'acknowledge_legacy_persistence', {
    protocol_version: 1, task_identity: PRODUCER_TASK,
    assistant_message_id: PRODUCER_TASK, chat_id: CHAT_ID,
    hashed_user_id: ownerHash, ciphertext_digest: sha256('other-ciphertext'),
  }, now), (error) => error.code === 'legacy_output_receipt_mismatch');
  await executeOperation(database, 'acknowledge_legacy_persistence', {
    protocol_version: 1, task_identity: PRODUCER_TASK,
    assistant_message_id: PRODUCER_TASK, chat_id: CHAT_ID,
    hashed_user_id: ownerHash, ciphertext_digest: sha256('sealed-client-ciphertext'),
  }, now);
  const duplicateReceipt = await executeOperation(database, 'acknowledge_legacy_persistence', {
    protocol_version: 1, task_identity: PRODUCER_TASK,
    assistant_message_id: PRODUCER_TASK, chat_id: CHAT_ID,
    hashed_user_id: ownerHash, ciphertext_digest: sha256('sealed-client-ciphertext'),
  }, now);
  assert.equal(duplicateReceipt.acknowledged, true);
  assert.equal(duplicateReceipt.output_receipt_verified, true);
  assert.equal(database.rows.chat_recovery_legacy_batch_claims[0].state, 'COMPLETED');
  database.rows.chat_recovery_protocol_state[0].sends_paused = true;
  assert.equal((await executeOperation(database, 'activate_protocol_epoch', {
    protocol_version: 1, target_epoch: 1,
  }, now)).activated, true);
});

const routingBody = () => ({ protocol_version: 1, preflight_id: PREFLIGHT_ID,
  inference_task_id: TASK_ID, hashed_user_id: OWNER, hashed_team_id: null,
  chat_id: CHAT_ID, message_id: 'user-message-1', turn_id: TURN_ID });
const routingSeed = () => {
  const seed = preparedSeed();
  seed.chat_recovery_protocol_state = [{ id: 'chat-recovery', protocol_epoch: 1, sends_paused: false }];
  Object.assign(seed.chat_turn_preflights[0], { state: 'ENQUEUED', inference_task_id: TASK_ID, outbox_id: OUTBOX_ID });
  seed.chat_inference_outbox = [{ id: OUTBOX_ID, preflight_id: PREFLIGHT_ID, inference_task_id: TASK_ID,
    hashed_user_id: OWNER, chat_id: CHAT_ID, turn_id: TURN_ID, state: 'PENDING' }];
  return seed;
};
test('routing admission validates without claiming or changing the original main task', async () => {
  const database = fakeDatabase(routingSeed());
  const before = structuredClone(database.rows);
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await executeOperation(database, 'verify_routing_admission', routingBody()), { authorized: true });
  }
  assert.deepEqual(database.rows, before);
});
test('routing admission rejects changed versions, held or running turns, expired sources and human-only chats', async () => {
  for (const change of [
    seed => { seed.chats[0].messages_v = 2; },
    seed => { seed.chat_turn_preflights[0].state = 'RUNNING'; },
    seed => { seed.chat_turn_preflights[0].expires_at = new Date('2000-01-01'); },
    seed => { seed.chat_turn_preflights[0].deletion_invalidated_at = new Date(); },
    seed => { seed.chat_inference_outbox[0].state = 'HELD'; },
    seed => { seed.messages[0].queue_pending_revision = 2; },
    seed => { seed.chat_recovery_protocol_state[0].sends_paused = true; },
    seed => { seed.chats[0].chat_visibility = 'direct'; },
  ]) {
    const seed = routingSeed(); change(seed);
    assert.deepEqual(await executeOperation(fakeDatabase(seed), 'verify_routing_admission', routingBody()), { authorized: false });
  }
});
test('routing admission rechecks current Team membership', async () => {
  const seed = routingSeed();
  seed.chats[0].hashed_team_id = TEAM_HASH;
  seed.teams = [{ hashed_team_id: TEAM_HASH, status: 'active' }];
  seed.team_memberships = [{ hashed_team_id: TEAM_HASH, hashed_user_id: OWNER, status: 'active', role: 'member' }];
  const database = fakeDatabase(seed);
  const body = { ...routingBody(), hashed_team_id: TEAM_HASH };
  assert.deepEqual(await executeOperation(database, 'verify_routing_admission', body), { authorized: true });
  database.rows.team_memberships[0].status = 'revoked';
  await assert.rejects(executeOperation(database, 'verify_routing_admission', body), /chat_not_found/);
});


const routingProofSeed = () => {
  const seed = routingSeed();
  const messageDigest = testing.routingMessageDigest(seed.messages[0]);
  seed.chat_turn_preflights[0].routing_message_digest = messageDigest;
  seed.chat_routing_proofs = [{ chat_id: CHAT_ID, hashed_user_id: OWNER,
    preflight_id: PREFLIGHT_ID, inference_task_id: TASK_ID,
    messages_v: 1, message_digest: messageDigest }];
  return seed;
};
const followerTurnId = '018f9999-9999-7999-8999-999999999999';
const followerTaskId = '018faaaa-aaaa-7aaa-8aaa-aaaaaaaaaaaa';
const followerOutboxId = '018fbbbb-bbbb-7bbb-8bbb-bbbbbbbbbbbb';
const followerBillingId = '018fcccc-cccc-7ccc-8ccc-cccccccccccc';
const followerBody = (queuedAfterTaskId = undefined) => prepareBody({
  turn_id: followerTurnId, user_message_id: 'user-message-2',
  expected_messages_v: 1, encrypted_chat_metadata: undefined,
  encrypted_user_message: { ...userMessage('user-message-2'), encrypted_content: 'follower-ciphertext' },
  ...(queuedAfterTaskId ? { queued_after_task_id: queuedAfterTaskId } : {}),
});
const enqueueFollower = async (database, preflightId) => executeOperation(database, 'enqueue_inference', {
  protocol_version: 1, preflight_id: preflightId, hashed_user_id: OWNER,
  device_hash: 'device-a', inference_commitment: COMMITMENT,
  inference_task_id: followerTaskId, billing_identity: followerBillingId,
  outbox_id: followerOutboxId,
}, new Date('2029-01-01T00:00:01Z'));
const markFollowerPending = async (database, preflightId) => executeOperation(database,
  'mark_queued_message_pending', { protocol_version: 1, chat_id: CHAT_ID,
    message_id: 'user-message-2', hashed_user_id: OWNER, hashed_team_id: null,
    queue_revision: 1, queue_mode: 'follow_up', recovery_preflight_id: preflightId,
    recovery_task_id: followerTaskId }, new Date('2029-01-01T00:00:02Z'));

// contract-test: supporting surface=rest_api assertions=chat-queued-followups.admission.synced
 test('routing proof advances across server-bound follower prepare and durable queue marker', async () => {
  const database = fakeDatabase(routingProofSeed(), null, true);
  const prepared = await executeOperation(database, 'prepare_preflight', followerBody(TASK_ID),
    new Date('2029-01-01T00:00:00Z'));
  assert.equal(database.rows.chat_routing_proofs[0].messages_v, 2);
  assert.deepEqual(await executeOperation(database, 'verify_routing_admission', routingBody()), { authorized: true });
  await enqueueFollower(database, prepared.preflight_id);
  assert.equal(database.rows.chat_routing_proofs[0].preflight_id, PREFLIGHT_ID);
  assert.equal((await markFollowerPending(database, prepared.preflight_id)).status, 'queued');
  assert.equal(database.rows.chat_routing_proofs[0].messages_v, 3);
  assert.deepEqual(await executeOperation(database, 'verify_routing_admission', routingBody()), { authorized: true });
  database.rows.messages[0].encrypted_content = 'tampered-active-ciphertext';
  assert.deepEqual(await executeOperation(database, 'verify_routing_admission', routingBody()), { authorized: false });
 });

// contract-test: supporting surface=rest_api assertions=chat-queued-followups.admission.synced
 test('routing proof catches up after unhinted follower marker but never credits unrelated version change', async () => {
  const database = fakeDatabase(routingProofSeed(), null, true);
  const prepared = await executeOperation(database, 'prepare_preflight', followerBody(),
    new Date('2029-01-01T00:00:00Z'));
  assert.equal(database.rows.chat_routing_proofs[0].messages_v, 1);
  assert.deepEqual(await executeOperation(database, 'verify_routing_admission', routingBody()), { authorized: false });
  await enqueueFollower(database, prepared.preflight_id);
  assert.equal((await markFollowerPending(database, prepared.preflight_id)).status, 'queued');
  assert.equal(database.rows.chat_routing_proofs[0].messages_v, 3);
  assert.deepEqual(await executeOperation(database, 'verify_routing_admission', routingBody()), { authorized: true });
  database.rows.chats[0].messages_v += 1;
  assert.deepEqual(await executeOperation(database, 'verify_routing_admission', routingBody()), { authorized: false });
  database.rows.chat_recovery_protocol_state[0].sends_paused = true;
  assert.deepEqual(await executeOperation(database, 'verify_routing_admission', routingBody()), { authorized: false });
 });

 test('routing proof is optional on old schema and old rows keep exact-version guard', async () => {
  const seed = routingProofSeed();
  seed.chats[0].messages_v = 2;
  assert.deepEqual(await executeOperation(fakeDatabase(seed), 'verify_routing_admission', routingBody()),
    { authorized: false });
  seed.chats[0].messages_v = 1;
  assert.deepEqual(await executeOperation(fakeDatabase(seed), 'verify_routing_admission', routingBody()),
    { authorized: true });
 });


// contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted
 test('atomic admission initializes proof from canonical ciphertext only on new schema', async () => {
  const seed = { ...atomicFirstPersonalSeed(), chat_routing_proofs: [] };
  const database = fakeDatabase(seed, null, true);
  const admitted = await executeOperation(database, 'admit_first_personal', prepareBody(),
    new Date('2029-01-01T00:00:00Z'));
  assert.equal(admitted.state, 'ENQUEUED');
  assert.equal(database.rows.chat_routing_proofs.length, 1);
  assert.equal(database.rows.chat_routing_proofs[0].preflight_id, admitted.preflight_id);
  assert.equal(database.rows.chat_routing_proofs[0].messages_v, 1);
  assert.equal(database.rows.chat_routing_proofs[0].message_digest,
    testing.routingMessageDigest(database.rows.messages[0]));
  const replay = await executeOperation(database, 'admit_first_personal', prepareBody(),
    new Date('2029-01-01T00:00:01Z'));
  assert.equal(replay.preflight_id, admitted.preflight_id);
  assert.equal(database.rows.chat_routing_proofs.length, 1);
 });

 test('routing proof refuses deletion, account fence and ownership change', async () => {
  for (const change of [
    seed => { seed.chat_recovery_chat_deletion_fences = [{ id: CHAT_ID }]; },
    seed => { seed.chat_recovery_account_fences = [{ id: OWNER }]; },
    seed => { seed.chats[0].hashed_user_id = 'f'.repeat(64); },
    seed => { seed.messages[0].encrypted_content = 'tampered'; },
  ]) {
    const seed = routingProofSeed();
    seed.chats[0].messages_v = 2;
    seed.chat_routing_proofs[0].messages_v = 2;
    change(seed);
    const database = fakeDatabase(seed, null, true);
    try {
      const result = await executeOperation(database, 'verify_routing_admission', routingBody());
      assert.deepEqual(result, { authorized: false });
    } catch (error) {
      assert.ok(['account_recovery_fenced', 'chat_not_found'].includes(error.code));
    }
  }
 });


// contract-test: supporting surface=rest_api assertions=chat-queued-followups.editing.stable-revision
 test('queued revision advances only an unchanged active routing proof', async () => {
  const database = fakeDatabase(routingProofSeed(), null, true);
  const prepared = await executeOperation(database, 'prepare_preflight', followerBody(TASK_ID),
    new Date('2029-01-01T00:00:00Z'));
  await enqueueFollower(database, prepared.preflight_id);
  await markFollowerPending(database, prepared.preflight_id);
  const stage = { protocol_version: 1, chat_id: CHAT_ID, message_id: 'user-message-2',
    hashed_user_id: OWNER, hashed_team_id: null, encrypted_content: clientCiphertext(2),
    encrypted_pii_mappings: null, expected_revision: 1, queue_mode: 'follow_up',
    stage_token: '3'.repeat(32), recovery_preflight_id: prepared.preflight_id,
    recovery_task_id: followerTaskId, expected_inference_commitment: COMMITMENT,
    next_inference_commitment: 'd'.repeat(64) };
  assert.equal((await executeOperation(database, 'revise_queued_message_ciphertext', stage)).status, 'staged');
  assert.equal((await executeOperation(database, 'commit_queued_message_revision', {
    protocol_version: 1, chat_id: CHAT_ID, message_id: 'user-message-2',
    hashed_user_id: OWNER, hashed_team_id: null, expected_revision: 1,
    stage_token: stage.stage_token,
  })).status, 'updated');
  assert.equal(database.rows.chat_routing_proofs[0].messages_v, 4);
  assert.deepEqual(await executeOperation(database, 'verify_routing_admission', routingBody()), { authorized: true });
  database.rows.messages[0].updated_at += 1;
  assert.deepEqual(await executeOperation(database, 'verify_routing_admission', routingBody()), { authorized: false });
 });

const batchOutput = (index, overrides = {}) => ({
  protocol_version: 1,
  record_id: `018fcccc-cccc-7ccc-8ccc-${index.toString(16).padStart(12, '0')}`,
  hashed_user_id: OWNER, root_chat_id: CHAT_ID, target_chat_id: CHAT_ID,
  turn_id: TURN_ID, preflight_id: PREFLIGHT_ID, inference_task_id: TASK_ID,
  subject_id: `batch-subject-${index}`, output_kind: 'embed', output_version: 1,
  chat_key_version: 1, sealed_payload: SEALED_OUTPUT, content_commitment: 'e'.repeat(64),
  ...overrides,
});
const replayBatchOutput = (output) => Object.fromEntries([
  'protocol_version', 'record_id', 'hashed_user_id', 'root_chat_id', 'target_chat_id',
  'preflight_id', 'subject_id', 'output_kind', 'output_version', 'content_commitment',
].map((field) => [field, output[field]]));
const batchBody = (outputs) => ({ protocol_version: 1, outputs });

// contract-test: supporting surface=rest_api assertions=storage.background.complete-sealed-recovery
test('sealed output batches commit and probe in requested order with one transaction each', async () => {
  const database = fakeDatabase(producerSeed());
  const outputs = [batchOutput(2), batchOutput(1)];
  const result = await executeOperation(database, 'create_sealed_outputs', batchBody(outputs));
  assert.deepEqual(result.outputs, outputs.map((output) => ({
    record_id: output.record_id, state: 'PENDING', idempotent: false,
  })));
  assert.equal(database.transactions, 1);
  assert.deepEqual(database.rows.chat_recovery_outputs.map((row) => row.id), outputs.map((row) => row.record_id));
  const probes = [outputs[1], batchOutput(3), outputs[0]].map(replayBatchOutput);
  const replay = await executeOperation(database, 'get_replay_outputs', batchBody(probes));
  assert.equal(database.transactions, 2);
  assert.deepEqual(replay.outputs.map((receipt) => [receipt.record_id, receipt.status]), [
    [outputs[1].record_id, 'PENDING'], [batchOutput(3).record_id, 'ABSENT'], [outputs[0].record_id, 'PENDING'],
  ]);
  assert.equal(replay.outputs[0].sealed_payload, SEALED_OUTPUT);
});

// contract-test: supporting surface=rest_api assertions=storage.background.complete-sealed-recovery
test('sealed output batch retries retain first randomized seal and reject changed content atomically', async () => {
  const database = fakeDatabase(producerSeed());
  const outputs = [batchOutput(1), batchOutput(2)];
  await executeOperation(database, 'create_sealed_outputs', batchBody(outputs));
  const exact = await executeOperation(database, 'create_sealed_outputs', batchBody(outputs));
  assert.ok(exact.outputs.every((receipt) => receipt.idempotent));
  const changedSeal = JSON.stringify({ v: 2, epk: b64(32, 8), nonce: b64(12, 9), ciphertext: b64(17, 10) });
  const retry = await executeOperation(database, 'create_sealed_outputs', batchBody(outputs.map((output) => ({
    ...output, sealed_payload: changedSeal,
  }))));
  assert.deepEqual(retry.outputs.map((receipt) => receipt.sealed_payload), [SEALED_OUTPUT, SEALED_OUTPUT]);
  const before = structuredClone(database.rows);
  await assert.rejects(executeOperation(database, 'create_sealed_outputs', batchBody([
    batchOutput(3), { ...outputs[1], content_commitment: 'f'.repeat(64) },
  ])), (error) => error.code === 'replay_output_mismatch');
  assert.deepEqual(database.rows, before);
});

// contract-test: supporting surface=rest_api assertions=storage.background.complete-sealed-recovery
test('second sealed output failure rolls back the complete batch', async () => {
  const database = fakeDatabase(producerSeed(), {
    operation: 'insert', table: 'chat_recovery_outputs', occurrence: 2,
  });
  const before = structuredClone(database.rows);
  await assert.rejects(executeOperation(database, 'create_sealed_outputs', batchBody([
    batchOutput(1), batchOutput(2),
  ])), /injected insert:chat_recovery_outputs failure/);
  assert.deepEqual(database.rows, before);
  assert.equal(database.transactions, 1);
  const invalidSecond = fakeDatabase(producerSeed());
  await assert.rejects(executeOperation(invalidSecond, 'create_sealed_outputs', batchBody([
    batchOutput(1), batchOutput(2, { sealed_payload: 'invalid' }),
  ])), (error) => error.code === 'invalid_sealed_payload');
  assert.deepEqual(invalidSecond.rows.chat_recovery_outputs, []);
});

// contract-test: supporting surface=rest_api assertions=storage.background.complete-sealed-recovery
test('output batches reject mixed identity, duplicate records and malformed protocol before transactions', async () => {
  const changedFields = {
    hashed_user_id: 'f'.repeat(64), root_chat_id: JOB_ID, target_chat_id: JOB_ID,
    preflight_id: JOB_ID, turn_id: JOB_ID, inference_task_id: JOB_ID, chat_key_version: 2,
    producer_intent_id: PRODUCER_TASK, producer_task_name: 'apps.images.tasks.generate_image',
    producer_kwargs_binding: 'd'.repeat(64),
  };
  for (const [operation, convert] of [
    ['create_sealed_outputs', (output) => output], ['get_replay_outputs', replayBatchOutput],
  ]) {
    for (const [field, value] of Object.entries(changedFields)) {
      if (operation === 'get_replay_outputs' && !Object.hasOwn(replayBatchOutput(batchOutput(1)), field)) continue;
      const database = fakeDatabase(producerSeed());
      await assert.rejects(executeOperation(database, operation, batchBody([
        convert(batchOutput(1)), convert(batchOutput(2, { [field]: value })),
      ])), (error) => error.code === 'mixed_output_batch_identity');
      assert.equal(database.transactions, 0);
    }
    for (const outputs of [[], [convert(batchOutput(1)), convert(batchOutput(1))],
      Array.from({ length: 33 }, (_, index) => convert(batchOutput(index)))]) {
      const database = fakeDatabase(producerSeed());
      await assert.rejects(executeOperation(database, operation, batchBody(outputs)), ProtocolError);
      assert.equal(database.transactions, 0);
    }
    await assert.rejects(executeOperation(fakeDatabase(producerSeed()), operation, batchBody([
      { ...convert(batchOutput(1)), protocol_version: 2 },
    ])), (error) => error.code === 'client_update_required');
  }
});

// contract-test: supporting surface=rest_api assertions=storage.background.complete-sealed-recovery
test('output batches enforce total UTF8 bytes and inline storage while accepting 32 entries', async () => {
  const database = fakeDatabase(producerSeed());
  const outputs = Array.from({ length: 32 }, (_, index) => batchOutput(index));
  assert.equal((await executeOperation(database, 'create_sealed_outputs', batchBody(outputs))).outputs.length, 32);
  for (const operation of ['create_sealed_outputs', 'get_replay_outputs']) {
    const oversized = operation === 'create_sealed_outputs'
      ? outputs.map((output) => ({ ...output, sealed_payload: 'é'.repeat(9000) }))
      : outputs.map((output) => ({ ...replayBatchOutput(output), subject_id: 'é'.repeat(9000) }));
    const body = batchBody(oversized);
    assert.ok(JSON.stringify(body).length < 512 * 1024);
    assert.ok(Buffer.byteLength(JSON.stringify(body)) > 512 * 1024);
    await assert.rejects(executeOperation(fakeDatabase(producerSeed()), operation, body),
      (error) => error.code === 'output_batch_too_large' && error.status === 413);
  }
  await assert.rejects(executeOperation(fakeDatabase(producerSeed()), 'create_sealed_outputs', batchBody([
    batchOutput(1, { payload_s3_key: 'external-key' }),
  ])), (error) => error.code === 'invalid_output_storage');
  const external = batchOutput(1, { payload_s3_key: 'external-key' });
  delete external.sealed_payload;
  await assert.rejects(executeOperation(fakeDatabase(producerSeed()), 'create_sealed_outputs', batchBody([external])),
    (error) => error.code === 'invalid_output_storage');
});

// contract-test: supporting surface=rest_api assertions=storage.background.complete-sealed-recovery
test('output batches retain account, deletion, preflight and current chat authority fences', async () => {
  const fences = [
    [(seed) => { seed.chat_recovery_account_fences = [{ id: OWNER }]; }, 'account_recovery_fenced'],
    [(seed) => { seed.chat_turn_preflights[0].deletion_invalidated_at = new Date(); }, 'inference_not_running'],
    [(seed) => { seed.chat_turn_preflights[0].state = 'TERMINAL'; }, 'inference_not_running'],
    [(seed) => { seed.chats[0].storage_state = 'deleting'; }, 'chat_not_found'],
    [(seed) => { seed.chats[0].hashed_user_id = 'f'.repeat(64); }, 'chat_not_found'],
    [(seed) => {
      seed.chats[0].hashed_team_id = TEAM_HASH;
      seed.teams = [{ hashed_team_id: TEAM_HASH, status: 'active' }];
      seed.team_memberships = [{ hashed_team_id: TEAM_HASH, hashed_user_id: OWNER, status: 'revoked', role: 'member' }];
    }, 'chat_not_found'],
  ];
  for (const [mutate, code] of fences) {
    for (const [operation, convert] of [
      ['create_sealed_outputs', (output) => output], ['get_replay_outputs', replayBatchOutput],
    ]) {
      const seed = producerSeed();
      mutate(seed);
      const database = fakeDatabase(seed);
      await assert.rejects(executeOperation(database, operation, batchBody([
        convert(batchOutput(1)), convert(batchOutput(2)),
      ])), (error) => error.code === code);
      assert.deepEqual(database.rows.chat_recovery_outputs, []);
    }
  }
});

// contract-test: supporting surface=rest_api assertions=storage.background.complete-sealed-recovery
test('producer batch preserves child identity, first seal and permanent deletion fence on retries', async () => {
  const database = fakeDatabase(producerSeed());
  const producer = producerBody();
  await executeOperation(database, 'register_output_producer', producer);
  const childId = '018fdddd-dddd-7ddd-8ddd-dddddddddddd';
  await executeOperation(database, 'register_output_producer_child', {
    protocol_version: 1, producer_intent_id: PRODUCER_TASK, task_name: producer.task_name,
    kwargs_binding: producer.kwargs_binding, ordinal: 1,
    subject_id: childId, output_kind: 'embed', output_version: 1,
  });
  const outputs = [PRODUCER_EMBED, childId].map((subject_id, index) => batchOutput(index, {
    subject_id, producer_intent_id: PRODUCER_TASK, producer_ordinal: index,
    producer_task_name: producer.task_name, producer_kwargs_binding: producer.kwargs_binding,
  }));
  const beforeTransactions = database.transactions;
  await executeOperation(database, 'create_sealed_outputs', batchBody(outputs));
  assert.equal(database.transactions, beforeTransactions + 1);
  const changedSeal = JSON.stringify({ v: 2, epk: b64(32, 8), nonce: b64(12, 9), ciphertext: b64(17, 10) });
  const retry = await executeOperation(database, 'create_sealed_outputs', batchBody(outputs.map((output) => ({
    ...output, sealed_payload: changedSeal,
  }))));
  assert.deepEqual(retry.outputs.map((receipt) => receipt.sealed_payload), [SEALED_OUTPUT, SEALED_OUTPUT]);
  await assert.rejects(executeOperation(database, 'create_sealed_outputs', batchBody([
    outputs[0], { ...outputs[1], subject_id: PRODUCER_EMBED },
  ])), (error) => error.code === 'producer_output_identity_mismatch');
  await assert.rejects(executeOperation(database, 'create_sealed_outputs', batchBody([
    outputs[0], { ...outputs[1], content_commitment: 'f'.repeat(64) },
  ])), (error) => error.code === 'producer_content_mismatch');
  database.rows.chat_recovery_chat_deletion_fences = [{ id: CHAT_ID }];
  const before = structuredClone(database.rows);
  await assert.rejects(executeOperation(database, 'create_sealed_outputs', batchBody(outputs)),
    (error) => error.code === 'producer_chat_deleted');
  assert.deepEqual(database.rows, before);
});

// contract-test: supporting surface=rest_api assertions=storage.background.complete-sealed-recovery
test('randomized sealed retries recheck existing root and target authority before returning first seal', async () => {
  const childId = '018fdddd-dddd-7ddd-8ddd-dddddddddddd';
  const changedSeal = JSON.stringify({ v: 2, epk: b64(32, 8), nonce: b64(12, 9), ciphertext: b64(17, 10) });
  const cases = [
    ['root removed', (rows) => { rows.chats = rows.chats.filter((row) => row.id !== CHAT_ID); }, 'chat_not_found'],
    ['target removed', (rows) => { rows.chats = rows.chats.filter((row) => row.id !== childId); }, 'chat_not_found'],
    ['root revoked', (rows) => { rows.chats[0].hashed_user_id = 'f'.repeat(64); }, 'chat_not_found'],
    ['target revoked', (rows) => { rows.chats[1].hashed_user_id = 'f'.repeat(64); }, 'chat_not_found'],
    ['root deleting', (rows) => { rows.chats[0].storage_state = 'deleting'; }, 'chat_not_found'],
    ['target deleting', (rows) => { rows.chats[1].storage_state = 'deleting'; }, 'chat_not_found'],
    ['output deleted', (rows) => { rows.chat_recovery_outputs[0].deleted_at = new Date(); }, 'sealed_output_invalidated'],
    ['output tombstoned', (rows) => { rows.chat_recovery_outputs[0].state = 'DELETED'; }, 'sealed_output_invalidated'],
    ['target Team scope changed', (rows) => {
      rows.chats[1].hashed_team_id = TEAM_HASH;
      rows.teams = [{ hashed_team_id: TEAM_HASH, status: 'active' }];
      rows.team_memberships = [{ hashed_team_id: TEAM_HASH, hashed_user_id: OWNER, status: 'active', role: 'member' }];
    }, 'sealed_output_invalidated'],
  ];
  for (const [label, mutate, code] of cases) {
    for (const batch of [false, true]) {
      const seed = producerSeed();
      seed.chats.push({ id: childId, hashed_user_id: OWNER });
      seed.sub_chat_orchestration_children = [{ child_chat_id: childId, orchestration_id: JOB_ID, inference_task_id: TASK_ID }];
      seed.sub_chat_orchestrations = [{ id: JOB_ID, root_chat_id: CHAT_ID, hashed_user_id: OWNER }];
      const database = fakeDatabase(seed);
      const output = batchOutput(1, { target_chat_id: childId });
      await executeOperation(database, 'create_sealed_output', output);
      mutate(database.rows);
      const before = structuredClone(database.rows);
      const retry = { ...output, sealed_payload: changedSeal };
      await assert.rejects(executeOperation(database, batch ? 'create_sealed_outputs' : 'create_sealed_output',
        batch ? batchBody([retry]) : retry), (error) => error.code === code, `${label}, batch=${batch}`);
      assert.deepEqual(database.rows, before);
    }
  }
});

// contract-test: supporting surface=rest_api assertions=storage.background.complete-sealed-recovery
test('randomized sealed retries reject revoked Team membership before returning stored ciphertext', async () => {
  for (const batch of [false, true]) {
    const seed = producerSeed();
    seed.chats[0].hashed_team_id = TEAM_HASH;
    seed.teams = [{ hashed_team_id: TEAM_HASH, status: 'active' }];
    seed.team_memberships = [{ hashed_team_id: TEAM_HASH, hashed_user_id: OWNER, status: 'active', role: 'member' }];
    const database = fakeDatabase(seed);
    const output = batchOutput(1);
    await executeOperation(database, 'create_sealed_output', output);
    database.rows.team_memberships[0].status = 'revoked';
    const retry = { ...output, sealed_payload: JSON.stringify({
      v: 2, epk: b64(32, 8), nonce: b64(12, 9), ciphertext: b64(17, 10),
    }) };
    const before = structuredClone(database.rows);
    await assert.rejects(executeOperation(database, batch ? 'create_sealed_outputs' : 'create_sealed_output',
      batch ? batchBody([retry]) : retry), (error) => error.code === 'chat_not_found');
    assert.deepEqual(database.rows, before);
  }
});


const METADATA_CHILD = '018faaaa-aaaa-7aaa-8aaa-aaaaaaaaaaaa';
const METADATA_CHILD_TASK = '018feeee-eeee-7eee-8eee-eeeeeeeeeeee';
const METADATA_RECORD = '018fdddd-dddd-7ddd-8ddd-dddddddddddd';
function childMetadataSeed() {
  const seed = preparedSeed();
  seed.chat_turn_preflights[0].state = 'TERMINAL';
  seed.chat_turn_preflights[0].inference_task_id = TASK_ID;
  seed.chat_turn_preflights[0].prepared_at = new Date('2026-01-01T00:00:00Z');
  seed.chats.push({ id: METADATA_CHILD, parent_id: CHAT_ID, is_sub_chat: true, hashed_user_id: OWNER,
    metadata_v: 0, title_v: 0, encrypted_chat_key: 'child-wrapped-root-key', encrypted_title: 'spawn-title' });
  seed.sub_chat_orchestrations = [{ id: JOB_ID, root_chat_id: CHAT_ID, hashed_user_id: OWNER }];
  seed.sub_chat_orchestration_children = [{ child_chat_id: METADATA_CHILD, parent_chat_id: CHAT_ID,
    orchestration_id: JOB_ID, inference_task_id: METADATA_CHILD_TASK }];
  seed.chat_recovery_outputs = [];
  return seed;
}
const childMetadataOutput = () => ({ protocol_version: 1, record_id: METADATA_RECORD, hashed_user_id: OWNER,
  root_chat_id: CHAT_ID, target_chat_id: METADATA_CHILD, turn_id: TURN_ID, preflight_id: PREFLIGHT_ID,
  inference_task_id: METADATA_CHILD_TASK, subject_id: `${METADATA_CHILD_TASK}:generated-metadata`,
  output_kind: 'summary', output_version: 1, chat_key_version: 1, sealed_payload: SEALED_OUTPUT });
const childMetadataCommit = () => ({ protocol_version: 1, record_id: METADATA_RECORD, hashed_user_id: OWNER,
  device_hash: 'device-a', expected_metadata_v: 0, source_metadata_v: 0,
  encrypted_summary: 'generated-concise-summary', encrypted_title: 'generated-title',
  encrypted_category: 'generated-category', encrypted_icon: 'generated-icon' });

// contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted,chats.sync.key-gated-recovery
test('generated child metadata uses the root recovery key after completion and commits bounded metadata once', async () => {
  const database = fakeDatabase(childMetadataSeed());
  await executeOperation(database, 'create_sealed_output', childMetadataOutput());
  const { source_metadata_v: _source, encrypted_title: _title, encrypted_icon: _icon,
    encrypted_category: _category, ...legacyClientCommit } = childMetadataCommit();
  await assert.rejects(executeOperation(database, 'persist_output_summary', legacyClientCommit), /metadata_source_version_required/);
  const result = await executeOperation(database, 'persist_output_summary', childMetadataCommit());
  assert.equal(result.committed_metadata_v, 1);
  assert.equal(result.committed_title_v, 1);
  assert.equal(database.rows.chats[1].encrypted_chat_summary, 'generated-concise-summary');
  assert.equal(database.rows.chats[1].encrypted_title, 'generated-title');
  assert.notEqual(database.rows.chats[0].encrypted_title, 'generated-title');
  const replay = await executeOperation(database, 'persist_output_summary', childMetadataCommit());
  assert.equal(replay.idempotent, true);
  assert.equal(database.rows.chats[1].metadata_v, 1);
  assert.equal(database.rows.chat_recovery_outputs[0].sealed_payload, null);
});

// contract-test: supporting surface=rest_api assertions=chats.local-state.precedence,chats.sync.key-gated-recovery
test('delayed child metadata cannot replace an owner edit or a later accepted child turn', async () => {
  for (const laterTurn of [false, true]) {
    const database = fakeDatabase(childMetadataSeed());
    await executeOperation(database, 'create_sealed_output', childMetadataOutput());
    if (laterTurn) database.rows.chat_turn_preflights.push({ id: JOB_ID, chat_id: METADATA_CHILD,
      hashed_user_id: OWNER, prepared_at: new Date('2026-01-02T00:00:00Z'), deletion_invalidated_at: null });
    else Object.assign(database.rows.chats[1], { encrypted_title: 'owner-title', encrypted_chat_summary: 'owner-summary',
      encrypted_category: 'owner-category', encrypted_icon: 'owner-icon', metadata_v: 1, title_v: 1 });
    const result = await executeOperation(database, 'persist_output_summary', {
      ...childMetadataCommit(), expected_metadata_v: laterTurn ? 0 : 1,
    });
    assert.equal(result.superseded, true);
    assert.equal(database.rows.chats[1].encrypted_title, laterTurn ? 'spawn-title' : 'owner-title');
    assert.equal(database.rows.chats[1].encrypted_chat_summary, laterTurn ? undefined : 'owner-summary');
    assert.equal(database.rows.chat_recovery_outputs[0].state, 'ACKNOWLEDGED');
  }
});

// contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted,chats.sync.key-gated-recovery
test('child metadata cannot borrow another owner root parent task or key identity', async () => {
  for (const change of ['owner', 'root', 'parent', 'task', 'key']) {
    const seed = childMetadataSeed();
    if (change === 'owner') seed.chats[1].hashed_user_id = 'b'.repeat(64);
    if (change === 'root') seed.sub_chat_orchestrations[0].root_chat_id = JOB_ID;
    if (change === 'parent') seed.chats[1].parent_id = JOB_ID;
    if (change === 'task') seed.sub_chat_orchestration_children[0].inference_task_id = TASK_ID;
    if (change === 'key') seed.chats[0].encrypted_chat_key = 'changed-key';
    const database = fakeDatabase(seed);
    await assert.rejects(executeOperation(database, 'create_sealed_output', childMetadataOutput()));
    assert.equal(database.rows.chat_recovery_outputs.length, 0);
  }
  const database = fakeDatabase(childMetadataSeed());
  await executeOperation(database, 'create_sealed_output', childMetadataOutput());
  database.rows.sub_chat_orchestration_children[0].inference_task_id = TASK_ID;
  await assert.rejects(executeOperation(database, 'persist_output_summary', childMetadataCommit()), /child_recovery_identity_mismatch/);
  assert.equal(database.rows.chats[1].metadata_v, 0);
});


// contract-test: supporting surface=rest_api assertions=chats.local-state.precedence,chats.sync.key-gated-recovery
test('child bootstrap and missed-typing rename at allocated v1 retain existing fields while recovering missing summary', async () => {
  for (const title of ['proper-spawn-title', 'owner-renamed-title']) {
    const seed = childMetadataSeed();
    // encrypted_chat_metadata_handler allocates these versions for the
    // bootstrap title, or for a rename when the initial typing frame was lost.
    Object.assign(seed.chats[1], { encrypted_title: title, encrypted_category: 'spawn-category',
      encrypted_icon: 'spawn-icon', metadata_v: 1, title_v: 1 });
    const database = fakeDatabase(seed);
    await executeOperation(database, 'create_sealed_output', childMetadataOutput());
    const result = await executeOperation(database, 'persist_output_summary', {
      ...childMetadataCommit(), expected_metadata_v: 1, source_metadata_v: 0,
    });
    assert.deepEqual(result.applied_fields, ['encrypted_chat_summary']);
    assert.equal(result.committed_metadata_v, 2);
    assert.equal(result.committed_title_v, 1);
    assert.equal(database.rows.chats[1].encrypted_title, title);
    assert.equal(database.rows.chats[1].encrypted_chat_summary, 'generated-concise-summary');
    assert.equal(database.rows.chats[1].encrypted_category, 'spawn-category');
    const replay = await executeOperation(database, 'persist_output_summary', {
      ...childMetadataCommit(), expected_metadata_v: 1, source_metadata_v: 0,
    });
    assert.deepEqual(replay.applied_fields, ['encrypted_chat_summary']);
    assert.equal(database.rows.chats[1].metadata_v, 2);
  }
});

// contract-test: supporting surface=rest_api assertions=chats.local-state.precedence,chats.sync.key-gated-recovery
test('genuine next-turn authoritative base permits replacing an existing AI summary', async () => {
  const seed = childMetadataSeed();
  Object.assign(seed.chats[1], { encrypted_title: 'prior-ai-title', encrypted_chat_summary: 'prior-ai-summary',
    encrypted_category: 'prior-category', encrypted_icon: 'prior-icon', metadata_v: 1, title_v: 1 });
  const database = fakeDatabase(seed);
  await executeOperation(database, 'create_sealed_output', childMetadataOutput());
  const result = await executeOperation(database, 'persist_output_summary', {
    ...childMetadataCommit(), expected_metadata_v: 1, source_metadata_v: 1,
  });
  assert.equal(result.committed_metadata_v, 2);
  assert.equal(database.rows.chats[1].encrypted_chat_summary, 'generated-concise-summary');
  assert.equal(database.rows.chats[1].encrypted_title, 'generated-title');
  assert.equal(result.applied_fields.length, 4);
});

const draftRegistration = (overrides = {}) => ({ protocol_version: 1, hashed_user_id: OWNER,
  chat_id: CHAT_ID, encrypted_chat_key: 'immutable-wrapped-key', created_at: 100, ...overrides });

// contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted,chats.message.identity-idempotent
test('personal draft registration creates only a key shell and concurrent retries preserve established metadata', async () => {
  const database = fakeDatabase({});
  const results = await Promise.all([1, 2].map(() => executeOperation(database,
    'register_personal_chat_draft', draftRegistration())));
  assert.deepEqual(results.map((r) => r.created), [true, false]);
  assert.equal(database.rows.chats.length, 1);
  const chat = database.rows.chats[0];
  assert.equal(chat.encrypted_chat_key, 'immutable-wrapped-key');
  assert.equal(chat.hashed_user_id, OWNER);
  assert.equal(chat.hashed_team_id, null);
  assert.equal(chat.messages_v, 0);
  assert.equal(chat.title_v, 0);
  assert.equal(chat.metadata_v, 0);
  assert.equal(chat.last_message_timestamp, null);
  assert.deepEqual(Object.keys(database.rows), ['chats']);
  assert.deepEqual(database.lockEvents.slice(0, 2), [
    `advisory:account-recovery:${OWNER}`, `advisory:chat-recovery-delete:${CHAT_ID}`,
  ]);
  Object.assign(chat, { encrypted_title: 'established-title', messages_v: 4, title_v: 2, metadata_v: 3 });
  const before = structuredClone(chat);
  await executeOperation(database, 'register_personal_chat_draft', draftRegistration({ created_at: 200 }));
  assert.deepEqual(database.rows.chats[0], before);
});

// contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted
test('personal draft registration rejects foreign scope, key substitution and malformed requests without mutation', async () => {
  for (const fields of [{ hashed_user_id: 'b'.repeat(64) }, { hashed_team_id: TEAM_HASH },
    { chat_visibility: 'direct' }, { participant_user_hashes: [] }, { participant_key_envelopes: {} },
    { storage_state: 'deleting' }, { encrypted_chat_key: 'other-key' }, { encrypted_chat_key: null }]) {
    const database = fakeDatabase({ chats: [{ id: CHAT_ID, hashed_user_id: OWNER,
      encrypted_chat_key: 'immutable-wrapped-key', ...fields }] });
    const before = structuredClone(database.rows);
    await assert.rejects(executeOperation(database, 'register_personal_chat_draft', draftRegistration()), ProtocolError);
    assert.deepEqual(database.rows, before);
  }
  for (const fields of [{ versions: {} }, { encrypted_title: 'forbidden' }, { hashed_team_id: null },
    { created_at: -1 }, { created_at: true }, { encrypted_chat_key: '' }, { chat_id: 'invalid' }]) {
    const database = fakeDatabase({});
    await assert.rejects(executeOperation(database, 'register_personal_chat_draft', draftRegistration(fields)), ProtocolError);
    assert.deepEqual(database.rows, {});
  }
});

// contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted
test('personal draft registration respects durable account and chat deletion fences, including missing rows', async () => {
  for (const seed of [{ chat_recovery_account_fences: [{ id: OWNER }] },
    { chat_recovery_chat_deletion_fences: [{ id: CHAT_ID, hashed_user_id: OWNER }] }]) {
    const database = fakeDatabase(seed);
    const before = structuredClone(database.rows);
    await assert.rejects(executeOperation(database, 'register_personal_chat_draft', draftRegistration()), ProtocolError);
    assert.deepEqual(database.rows, before);
  }
});

// contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted
test('personal draft registration insertion crash rolls back and retry succeeds', async () => {
  const database = fakeDatabase({}, { operation: 'insert', table: 'chats' });
  await assert.rejects(executeOperation(database, 'register_personal_chat_draft', draftRegistration()), /injected/);
  assert.deepEqual(database.rows, {});
  assert.equal((await executeOperation(database, 'register_personal_chat_draft', draftRegistration())).created, true);
});

// contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted
test('personal draft registration and deletion serialize without resurrecting the chat', async () => {
  for (const deleteFirst of [true, false]) {
    const database = fakeDatabase({ chats: [{ id: CHAT_ID, hashed_user_id: OWNER,
      encrypted_chat_key: 'immutable-wrapped-key' }] });
    const remove = () => executeOperation(database, 'invalidate_deletion', {
      protocol_version: 1, hashed_user_id: OWNER, scope: 'chat', chat_id: CHAT_ID,
    });
    const register = () => executeOperation(database, 'register_personal_chat_draft', draftRegistration());
    const results = await Promise.allSettled(deleteFirst ? [remove(), register()] : [register(), remove()]);
    assert.equal(results[deleteFirst ? 0 : 1].status, 'fulfilled');
    assert.equal(results[deleteFirst ? 1 : 0].status, deleteFirst ? 'rejected' : 'fulfilled');
    assert.equal(database.rows.chat_recovery_chat_deletion_fences[0].chat_id, CHAT_ID);
    await assert.rejects(register(), (error) => error.code === 'chat_not_found');
  }
});

// contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted
test('personal draft registration and account deletion serialize on the account fence', async () => {
  for (const deleteFirst of [true, false]) {
    const database = fakeDatabase({});
    const remove = () => executeOperation(database, 'invalidate_deletion', {
      protocol_version: 1, hashed_user_id: OWNER, scope: 'account',
    });
    const register = () => executeOperation(database, 'register_personal_chat_draft', draftRegistration());
    const results = await Promise.allSettled(deleteFirst ? [remove(), register()] : [register(), remove()]);
    assert.equal(results[deleteFirst ? 0 : 1].status, 'fulfilled');
    assert.equal(results[deleteFirst ? 1 : 0].status, deleteFirst ? 'rejected' : 'fulfilled');
    assert.equal(database.rows.chat_recovery_account_fences[0].id, OWNER);
    await assert.rejects(register(), (error) => error.code === 'account_recovery_fenced');
  }
});

// contract-test: supporting surface=rest_api assertions=chats.completion.lease-fenced,chats.completion.recovery-takeover
test('discovery exposes an owner live lease as pending without making it claimable or leaking its secrets', async () => {
  const seed = leasedSeed();
  const start = new Date('2029-01-01T00:00:00Z');
  seed.chat_completion_recovery_jobs[0].created_at = new Date(start.getTime() - 5_000);
  const database = fakeDatabase(seed);
  await executeOperation(database, 'lease_job', {
    protocol_version: 1, job_id: JOB_ID, hashed_user_id: OWNER, device_hash: 'old-connection',
  }, start);
  const pending = await executeOperation(database, 'list_available_jobs', {
    protocol_version: 1, hashed_user_id: OWNER, device_hash: 'reloaded-connection',
  }, new Date(start.getTime() + 1_000));
  assert.equal(pending.jobs.length, 0);
  assert.equal(pending.pending_jobs.length, 1);
  assert.equal(pending.pending_jobs[0].job_id, JOB_ID);
  assert.equal(pending.pending_jobs[0].created_at, Math.floor(start.getTime() / 1000) - 5);
  for (const key of ['sealed_payload', 'lease_token', 'lease_token_digest', 'lease_holder_hash']) {
    assert.equal(key in pending.pending_jobs[0], false);
  }
  const foreign = await executeOperation(database, 'list_available_jobs', {
    protocol_version: 1, hashed_user_id: 'e'.repeat(64), device_hash: 'foreign',
  }, start);
  assert.deepEqual(foreign, { jobs: [], pending_jobs: [] });
  const expired = await executeOperation(database, 'list_available_jobs', {
    protocol_version: 1, hashed_user_id: OWNER, device_hash: 'reloaded-connection',
  }, new Date(start.getTime() + 60_001));
  assert.equal(expired.jobs[0].job_id, JOB_ID);
  assert.equal(expired.pending_jobs.length, 0);
});

// contract-test: supporting surface=rest_api assertions=chats.completion.recovery-takeover
test('discovery names the device that started each turn so the API can keep it the persister', async () => {
  const seed = leasedSeed();
  seed.chat_turn_preflights[0].device_hash = 'cli-origin';
  const database = fakeDatabase(seed);
  const listed = await executeOperation(database, 'list_available_jobs', {
    protocol_version: 1, hashed_user_id: OWNER, device_hash: 'watching-tab',
  }, new Date('2029-01-01T00:00:01Z'));
  assert.equal(listed.jobs[0].job_id, JOB_ID);
  assert.equal(listed.jobs[0].origin_device_hash, 'cli-origin');
  assert.equal('preflight_id' in listed.jobs[0], false);
  seed.chat_turn_preflights[0].hashed_user_id = 'e'.repeat(64);
  const foreignPreflight = await executeOperation(fakeDatabase(seed), 'list_available_jobs', {
    protocol_version: 1, hashed_user_id: OWNER, device_hash: 'watching-tab',
  }, new Date('2029-01-01T00:00:01Z'));
  assert.equal(foreignPreflight.jobs[0].origin_device_hash, null);
});

const CLEANUP_ATTEMPT = '018fabcd-abcd-7abc-8abc-abcdefabcdef';
const CLEANUP_CALL = 'f'.repeat(32);
const cleanupCandidate = (mode, overrides = {}) => ({ protocol_version: 1,
  hashed_user_id: OWNER, chat_id: CHAT_ID, mode, ...overrides });
const cleanupDeletion = (overrides = {}) => ({ protocol_version: 1,
  hashed_user_id: OWNER, scope: 'chat', chat_id: CHAT_ID, empty_call_cleanup: {
    cleanup_attempt_id: CLEANUP_ATTEMPT, call_id: null,
    lifecycle_message_ids: [], expected_messages_v: 0, ...overrides,
  } });
async function newCleanupChat(database) {
  return executeOperation(database, 'register_personal_chat_draft',
    draftRegistration({ cleanup_attempt_id: CLEANUP_ATTEMPT }));
}

// contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted
test('only genuinely new voice shells arm cleanup; pre-bootstrap draft touches permanently exclude them', async () => {
  const fresh = fakeDatabase({});
  assert.equal((await newCleanupChat(fresh)).cleanup_attempt_id, CLEANUP_ATTEMPT);
  assert.equal((await newCleanupChat(fresh)).cleanup_attempt_id, CLEANUP_ATTEMPT);
  const existing = fakeDatabase({ chats: [{ id: CHAT_ID, hashed_user_id: OWNER,
    encrypted_chat_key: 'immutable-wrapped-key' }] });
  assert.equal((await newCleanupChat(existing)).cleanup_attempt_id, undefined);
  for (const timing of ['before', 'after']) {
    const database = fakeDatabase({});
    if (timing === 'after') await newCleanupChat(database);
    await executeOperation(database, 'update_call_cleanup_candidate', cleanupCandidate('disqualify'));
    assert.equal((await newCleanupChat(database)).cleanup_attempt_id, undefined);
    assert.equal(database.rows.chat_call_cleanup_candidates[0].state, 'DISQUALIFIED');
    await assert.rejects(executeOperation(database, 'invalidate_deletion', cleanupDeletion()),
      /empty_call_cleanup_not_eligible/);
    assert.equal(database.rows.chat_recovery_chat_deletion_fences, undefined);
  }
});

// contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted
test('call admission and finalization are durable; live calls and any issued turn cannot be cleaned', async () => {
  const database = fakeDatabase({});
  await newCleanupChat(database);
  const binding = { cleanup_attempt_id: CLEANUP_ATTEMPT, call_id: CLEANUP_CALL };
  await executeOperation(database, 'update_call_cleanup_candidate', cleanupCandidate('start', binding));
  await assert.rejects(executeOperation(database, 'invalidate_deletion', cleanupDeletion({ call_id: CLEANUP_CALL })),
    /empty_call_cleanup_not_eligible/);
  await executeOperation(database, 'update_call_cleanup_candidate', cleanupCandidate('finish', binding));
  assert.equal(database.rows.chat_call_cleanup_candidates[0].state, 'FINISHED');
  await executeOperation(database, 'update_call_cleanup_candidate', cleanupCandidate('disqualify'));
  await assert.rejects(executeOperation(database, 'invalidate_deletion', cleanupDeletion({ call_id: CLEANUP_CALL })),
    /empty_call_cleanup_not_eligible/);
});

// contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted
test('conditional cleanup fences only exact lifecycle rows at the unchanged version and is retryable', async () => {
  const database = fakeDatabase({});
  await newCleanupChat(database);
  const binding = { cleanup_attempt_id: CLEANUP_ATTEMPT, call_id: CLEANUP_CALL };
  for (const mode of ['start', 'finish']) {
    await executeOperation(database, 'update_call_cleanup_candidate', cleanupCandidate(mode, binding));
  }
  const ids = [`00000000-voice-call-${CLEANUP_CALL}-started`, `ffffffff-voice-call-${CLEANUP_CALL}-ended`];
  database.rows.messages = ids.map(id => ({ client_message_id: id, chat_id: CHAT_ID,
    role: 'system', hashed_user_id: OWNER, encrypted_content: 'opaque' }));
  database.rows.chats[0].messages_v = 2;
  const body = cleanupDeletion({ call_id: CLEANUP_CALL, lifecycle_message_ids: ids, expected_messages_v: 2 });
  const accepted = await executeOperation(database, 'invalidate_deletion', body);
  assert.equal(accepted.chat_deletion_fenced, true);
  assert.deepEqual(accepted.empty_call_cleanup, { cleanup_attempt_id: CLEANUP_ATTEMPT,
    call_id: CLEANUP_CALL, expected_messages_v: 2, lifecycle_message_ids: ids });
  assert.equal(database.rows.chat_call_cleanup_candidates[0].state, 'FENCED');
  database.rows.chats = [];
  assert.deepEqual((await executeOperation(database, 'invalidate_deletion', body)).empty_call_cleanup,
    accepted.empty_call_cleanup);
  await assert.rejects(executeOperation(database, 'invalidate_deletion', { ...body,
    hashed_user_id: 'b'.repeat(64) }), /empty_call_cleanup_not_eligible/);
});

// contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted
test('conditional cleanup retains unknown messages, drafts, embeds, recovery work and authored metadata', async () => {
  const mutations = [
    db => { db.rows.messages = [userMessage()]; },
    db => { db.rows.messages = [{ ...userMessage(), role: 'system' }]; },
    db => { db.rows.chats[0].messages_v = 1; },
    db => { db.rows.chats[0].encrypted_title = 'owner-title'; },
    db => { db.rows.chats[0].hashed_team_id = TEAM_HASH; },
    db => { db.rows.chats[0].title_is_manual = true; },
    db => { db.rows.chats[0].pinned = true; },
    db => { db.rows.drafts = [{ chat_id: CHAT_ID, encrypted_content: null }]; },
    db => { db.rows.embeds = [{ hashed_chat_id: sha256(CHAT_ID) }]; },
    db => { db.rows.chat_turn_preflights = [{ chat_id: CHAT_ID, state: 'PREPARED' }]; },
    db => { db.rows.chat_message_archive_pages = [{ chat_id: CHAT_ID }]; },
    db => { db.rows.chat_recovery_outputs = [{ target_chat_id: CHAT_ID }]; },
    db => { db.rows.project_items = [{ item_type: 'chat', target_id_hash: sha256(CHAT_ID) }]; },
    db => { db.rows.project_key_wrappers = [{ hashed_chat_id: sha256(CHAT_ID) }]; },
    db => { db.rows.user_chat_preferences = [{ chat_id: CHAT_ID }]; },
    db => { db.rows.message_highlights = [{ chat_id: CHAT_ID }]; },
  ];
  for (const mutate of mutations) {
    const database = fakeDatabase({});
    await newCleanupChat(database);
    mutate(database);
    await assert.rejects(executeOperation(database, 'invalidate_deletion', cleanupDeletion()),
      /empty_call_cleanup_not_eligible/);
    assert.equal(database.rows.chat_recovery_chat_deletion_fences, undefined);
    assert.equal(database.rows.chat_call_cleanup_candidates[0].state, 'CANDIDATE');
  }
});

// contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted
test('draft admission and cleanup choose one outcome under the shared durable deletion lock', async () => {
  for (const draftFirst of [true, false]) {
    const database = fakeDatabase({});
    await newCleanupChat(database);
    const draft = () => executeOperation(database, 'update_call_cleanup_candidate', cleanupCandidate('disqualify'));
    const cleanup = () => executeOperation(database, 'invalidate_deletion', cleanupDeletion());
    const results = await Promise.allSettled(draftFirst ? [draft(), cleanup()] : [cleanup(), draft()]);
    assert.equal(results[0].status, 'fulfilled');
    assert.equal(results[1].status, 'rejected');
    assert.equal(database.rows.chat_call_cleanup_candidates[0].state, draftFirst ? 'DISQUALIFIED' : 'FENCED');
    assert.equal(database.lockEvents.filter(event => event === `advisory:chat-recovery-delete:${CHAT_ID}`).length, 3);
  }
});

// contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted
test('first ordinary-message admission and cleanup serialize without deleting an admitted turn', async () => {
  for (const messageFirst of [true, false]) {
    const database = fakeDatabase({});
    await newCleanupChat(database);
    const admit = () => executeOperation(database, 'prepare_preflight', prepareBody({
      wrapped_chat_key: 'immutable-wrapped-key', encrypted_chat_metadata: undefined,
    }));
    const cleanup = () => executeOperation(database, 'invalidate_deletion', cleanupDeletion());
    const results = await Promise.allSettled(messageFirst ? [admit(), cleanup()] : [cleanup(), admit()]);
    assert.equal(results[0].status, 'fulfilled');
    assert.equal(results[1].status, 'rejected');
    if (messageFirst) assert.equal(database.rows.chat_turn_preflights.length, 1);
    else assert.equal(database.rows.chat_recovery_chat_deletion_fences.length, 1);
  }
});

// contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted
test('a subsequent tokenless call permanently disqualifies an earlier finished-call candidate', async () => {
  const database = fakeDatabase({});
  await newCleanupChat(database);
  const binding = { cleanup_attempt_id: CLEANUP_ATTEMPT, call_id: CLEANUP_CALL };
  for (const mode of ['start', 'finish']) {
    await executeOperation(database, 'update_call_cleanup_candidate', cleanupCandidate(mode, binding));
  }
  await executeOperation(database, 'update_call_cleanup_candidate', cleanupCandidate('start', {
    call_id: 'e'.repeat(32),
  }));
  assert.equal(database.rows.chat_call_cleanup_candidates[0].state, 'DISQUALIFIED');
  await assert.rejects(executeOperation(database, 'invalidate_deletion', cleanupDeletion({ call_id: CLEANUP_CALL,
    lifecycle_message_ids: [`00000000-voice-call-${CLEANUP_CALL}-started`, `ffffffff-voice-call-${CLEANUP_CALL}-ended`],
  })), /empty_call_cleanup_not_eligible/);
});

// contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted
test('hash-only Project admissions exclude pre-bootstrap shells and cannot write after conditional fencing', async () => {
  const projectTouch = { protocol_version: 1, hashed_user_id: OWNER,
    hashed_chat_id: sha256(CHAT_ID), mode: 'disqualify' };
  const early = fakeDatabase({});
  await executeOperation(early, 'update_call_cleanup_candidate', projectTouch);
  assert.equal(early.rows.chat_call_cleanup_candidates[0].id, sha256(CHAT_ID));
  assert.equal((await newCleanupChat(early)).cleanup_attempt_id, undefined);
  const late = fakeDatabase({});
  await newCleanupChat(late);
  await executeOperation(late, 'invalidate_deletion', cleanupDeletion());
  await assert.rejects(executeOperation(late, 'update_call_cleanup_candidate', projectTouch), /chat_not_found/);
});

// contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted
test('a known legacy connection permanently excludes current candidates before initial sync', async () => {
  const database = fakeDatabase({});
  await newCleanupChat(database);
  const otherOwner = 'b'.repeat(64);
  database.rows.chat_call_cleanup_candidates.push({ id: 'c'.repeat(64), hashed_user_id: otherOwner, state: 'CANDIDATE' });
  const result = await executeOperation(database, 'disqualify_call_cleanup_owner', {
    protocol_version: 1, hashed_user_id: OWNER,
  });
  assert.equal(result.disqualified_candidates, 1);
  assert.equal(database.rows.chat_call_cleanup_candidates[0].state, 'DISQUALIFIED');
  assert.equal(database.rows.chat_call_cleanup_candidates[1].state, 'CANDIDATE');
  await assert.rejects(executeOperation(database, 'invalidate_deletion', cleanupDeletion()), /empty_call_cleanup_not_eligible/);
});

// contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted
test('lifecycle commits are durable and idempotent; late duplicate persistence cannot recreate a fenced chat', async () => {
  const database = fakeDatabase({});
  await newCleanupChat(database);
  const binding = { cleanup_attempt_id: CLEANUP_ATTEMPT, call_id: CLEANUP_CALL };
  for (const mode of ['start', 'finish']) {
    await executeOperation(database, 'update_call_cleanup_candidate', cleanupCandidate(mode, binding));
  }
  const ids = [`00000000-voice-call-${CLEANUP_CALL}-started`, `ffffffff-voice-call-${CLEANUP_CALL}-ended`];
  const event = id => ({ protocol_version: 1, hashed_user_id: OWNER, chat_id: CHAT_ID,
    message_id: id, encrypted_content: clientCiphertext(3), created_at: 101 });
  assert.deepEqual(await executeOperation(database, 'persist_call_lifecycle', event(ids[0])), { messages_v: 1, created: true });
  assert.deepEqual(await executeOperation(database, 'persist_call_lifecycle', event(ids[0])), { messages_v: 1, created: false });
  assert.deepEqual(await executeOperation(database, 'persist_call_lifecycle', event(ids[1])), { messages_v: 2, created: true });
  await executeOperation(database, 'invalidate_deletion', cleanupDeletion({ call_id: CLEANUP_CALL,
    expected_messages_v: 2, lifecycle_message_ids: ids }));
  database.rows.chats = []; database.rows.messages = [];
  await assert.rejects(executeOperation(database, 'persist_call_lifecycle', event(ids[0])), /chat_not_found/);
  assert.equal(database.rows.chats.length, 0);
  assert.equal(database.rows.messages.length, 0);
});

// contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted
test('server-proven failure before Ready permits null-ID cleanup and remains subject to content and legacy exclusions', async () => {
  for (const retain of [null, 'draft', 'legacy', 'lifecycle']) {
    const database = fakeDatabase({});
    await newCleanupChat(database);
    const binding = { cleanup_attempt_id: CLEANUP_ATTEMPT, call_id: CLEANUP_CALL };
    await executeOperation(database, 'update_call_cleanup_candidate', cleanupCandidate('start', binding));
    if (retain === 'draft') await executeOperation(database, 'update_call_cleanup_candidate', cleanupCandidate('disqualify'));
    await executeOperation(database, 'update_call_cleanup_candidate', cleanupCandidate('finish', {
      ...binding, ready_exposed: false,
    }));
    if (retain === 'legacy') await executeOperation(database, 'disqualify_call_cleanup_owner', {
      protocol_version: 1, hashed_user_id: OWNER,
    });
    if (retain === 'lifecycle') {
      database.rows.chats[0].messages_v = 1;
      database.rows.messages = [{ client_message_id: `00000000-voice-call-${CLEANUP_CALL}-started`,
        chat_id: CHAT_ID, role: 'system', hashed_user_id: OWNER }];
    }
    if (retain !== null) {
      await assert.rejects(executeOperation(database, 'invalidate_deletion', cleanupDeletion()), /empty_call_cleanup_not_eligible/);
      continue;
    }
    assert.equal(database.rows.chat_call_cleanup_candidates[0].state, 'FINISHED_UNREADY');
    assert.equal(database.rows.chat_call_cleanup_candidates[0].call_id, null);
    assert.deepEqual((await executeOperation(database, 'invalidate_deletion', cleanupDeletion())).empty_call_cleanup,
      { cleanup_attempt_id: CLEANUP_ATTEMPT, call_id: null, expected_messages_v: 0, lifecycle_message_ids: [] });
  }
});

// contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted
test('possibly exposed Ready or absent exposure proof always retains the bound call identity', async () => {
  for (const proof of [true, undefined]) {
    const database = fakeDatabase({});
    await newCleanupChat(database);
    const binding = { cleanup_attempt_id: CLEANUP_ATTEMPT, call_id: CLEANUP_CALL };
    await executeOperation(database, 'update_call_cleanup_candidate', cleanupCandidate('start', binding));
    await executeOperation(database, 'update_call_cleanup_candidate', cleanupCandidate('finish', {
      ...binding, ...(proof === undefined ? {} : { ready_exposed: proof }),
    }));
    assert.equal(database.rows.chat_call_cleanup_candidates[0].call_id, CLEANUP_CALL);
    assert.equal(database.rows.chat_call_cleanup_candidates[0].state, 'FINISHED');
    await assert.rejects(executeOperation(database, 'invalidate_deletion', cleanupDeletion()), /empty_call_cleanup_not_eligible/);
  }
});

// contract-test: supporting surface=rest_api assertions=chats.message.identity-idempotent
test('get_finished_turn reports only finished, owned, undeleted turns and never writes', async () => {
  const FINISHED_MESSAGE = 'user-message-finished';
  const request = (extra = {}) => ({
    protocol_version: 1, hashed_user_id: OWNER, chat_id: CHAT_ID, user_message_id: FINISHED_MESSAGE, ...extra,
  });
  const seedWith = (state, mutate = () => {}) => {
    const seed = leasedSeed();
    Object.assign(seed.chat_turn_preflights[0], {
      state, user_message_id: FINISHED_MESSAGE, inference_task_id: TASK_ID,
      prepared_at: new Date('2029-01-01T00:00:00Z'), deletion_invalidated_at: null,
    });
    seed.chats[0].messages_v = 4;
    seed.chat_completion_recovery_jobs[0].state = 'TERMINAL';
    mutate(seed);
    return seed;
  };
  const terminal = await executeOperation(fakeDatabase(seedWith('TERMINAL')), 'get_finished_turn', request());
  assert.deepEqual(terminal, {
    finished: true, state: 'TERMINAL', preflight_id: PREFLIGHT_ID, turn_id: TURN_ID, inference_task_id: TASK_ID,
    assistant_message_id: 'assistant-message-1', committed_messages_v: 4,
    recovery_job: { job_id: JOB_ID, state: 'TERMINAL' },
  });
  const consumed = await executeOperation(fakeDatabase(seedWith('CONSUMED')), 'get_finished_turn', request());
  assert.equal(consumed.finished, true);
  assert.equal(consumed.state, 'CONSUMED');
  for (const state of ['PREPARED', 'ENQUEUED', 'RUNNING', 'FAILED']) {
    assert.deepEqual(await executeOperation(fakeDatabase(seedWith(state)), 'get_finished_turn', request()), { finished: false });
  }
  const foreign = await executeOperation(fakeDatabase(seedWith('TERMINAL')), 'get_finished_turn',
    request({ hashed_user_id: 'e'.repeat(64) }));
  assert.deepEqual(foreign, { finished: false });
  const fenced = seedWith('TERMINAL', (seed) => { seed.chat_recovery_chat_deletion_fences = [{ id: CHAT_ID }]; });
  assert.deepEqual(await executeOperation(fakeDatabase(fenced), 'get_finished_turn', request()), { finished: false });
  const invalidated = seedWith('TERMINAL', (seed) => { seed.chat_turn_preflights[0].deletion_invalidated_at = new Date(); });
  assert.deepEqual(await executeOperation(fakeDatabase(invalidated), 'get_finished_turn', request()), { finished: false });
  const noJob = seedWith('TERMINAL', (seed) => { seed.chat_completion_recovery_jobs = []; });
  const withoutJob = await executeOperation(fakeDatabase(noJob), 'get_finished_turn', request());
  assert.equal(withoutJob.finished, true);
  assert.equal(withoutJob.recovery_job, null);
  assert.equal(withoutJob.assistant_message_id, null);
  const otherChatOwner = seedWith('TERMINAL', (seed) => { seed.chats[0].hashed_user_id = 'e'.repeat(64); });
  assert.equal((await executeOperation(fakeDatabase(otherChatOwner), 'get_finished_turn', request())).committed_messages_v, null);
  await assert.rejects(executeOperation(fakeDatabase(seedWith('TERMINAL')), 'get_finished_turn', request({ extra: 1 })),
    (error) => error instanceof ProtocolError && error.status === 400);
});
