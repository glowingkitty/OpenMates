import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { isAuthorized } from '../src/index.js';
import { activateEmbedArchiveReader, commitChatDiagramRevision, commitEmbedRevision, stageClock, finalizeEmbedArchiveCopy,
  prepareEmbedArchiveCopy, retireEmbedArchiveCopy, pruneEmbedArchivePayload,
  publishEmbedSnapshot, writeLegacyEmbed, writeLegacyEmbedKey, writeLegacyEmbedDiff, ProtocolError, testing } from '../src/operations.js';

const ACTOR = 'a'.repeat(64);
const PROJECT_ID = 'project-1';
const PROJECT_HASH = createHash('sha256').update(PROJECT_ID).digest('hex');
const EMBED_ID = '11111111-1111-5111-8111-111111111111';
const PROJECT_ITEM_ID = '22222222-2222-5222-8222-222222222222';

function fakeDatabase(initial) {
  const rows = structuredClone(initial);
  let tail = Promise.resolve();

  const client = (store) => {
    const knex = (table) => {
      const filters = [];
      let countRequested = false;
      let limitRequested = null;
      let rowLockMode = null;
      const matching = () => (store[table] ?? []).filter((row) => filters.every((filter) => filter(row)));
      const query = {
        where(field, operator, value) {
          if (typeof field === 'object') {
            for (const [key, expected] of Object.entries(field)) {
              filters.push((row) => row[key] === expected);
            }
          } else if (operator === '<=') {
            filters.push((row) => row[field] <= value);
          } else {
            filters.push((row) => row[field] === operator);
          }
          return query;
        },
        whereIn(field, values) {
          filters.push((row) => values.includes(row[field]));
          return query;
        },
        whereNull(field) {
          filters.push((row) => row[field] == null);
          return query;
        },
        whereRaw(sql, bindings) {
          if (table === 'chats' && sql.includes("encode(digest(id::text")) {
            filters.push((row) => createHash('sha256').update(row.id).digest('hex') === bindings[0]);
          } else throw new Error(`Unexpected raw filter: ${sql}`);
          return query;
        },
        forUpdate() { rowLockMode = 'update'; return query; },
        forShare() { rowLockMode = 'share'; return query; },
        limit(value) { limitRequested = value; return query; },
        count() { countRequested = true; return query; },
        async first() {
          if (rowLockMode && database.onRowLock) {
            await database.onRowLock({ table, mode: rowLockMode, rows: matching() });
          }
          if (countRequested) return { count: matching().length };
          return matching()[0];
        },
        async insert(value) {
          store[table] ??= [];
          store[table].push(structuredClone(value));
          return 1;
        },
        async update(value) {
          const found = matching();
          for (const row of found) Object.assign(row, structuredClone(value));
          return found.length;
        },
        async increment(field, amount) {
          const found = matching();
          for (const row of found) row[field] = Number(row[field] ?? 0) + amount;
          return found.length;
        },
        then(resolve, reject) {
          const matches = matching();
          return Promise.resolve(structuredClone(limitRequested == null
            ? matches : matches.slice(0, limitRequested))).then(resolve, reject);
        },
      };
      return query;
    };
    knex.raw = async (sql, bindings) => {
      if (String(sql).includes('pg_advisory_xact_lock')) {
        database.locks.push(bindings[0]);
        if (database.onAdvisoryLock) await database.onAdvisoryLock(bindings[0]);
      }
      return String(sql).includes('AS pending')
        ? { rows: [{ pending: database.pendingRecovery ?? false }] } : undefined;
    };
    return knex;
  };

  const database = client(rows);
  database.rows = rows;
  database.locks = [];
  database.pendingRecovery = false;
  database.transaction = async (callback) => {
    const transaction = tail.then(async () => {
      const working = structuredClone(rows);
      const result = await callback(client(working));
      for (const key of new Set([...Object.keys(rows), ...Object.keys(working)])) {
        rows[key] = working[key] ?? [];
      }
      return result;
    });
    tail = transaction.catch(() => undefined);
    return transaction;
  };
  return database;
}

function existingSeed() {
  return {
    projects: [{
      id: 'project-row', project_id: PROJECT_ID, hashed_user_id: ACTOR,
      hashed_team_id: null, item_count: 1,
    }],
    project_items: [{
      id: 'item-row', project_item_id: PROJECT_ITEM_ID, hashed_project_id: PROJECT_HASH,
      hashed_user_id: ACTOR, hashed_team_id: null, item_type: 'embed',
      target_id_hash: createHash('sha256').update(EMBED_ID).digest('hex'),
    }],
    embeds: [{
      id: 'embed-row', embed_id: EMBED_ID, hashed_user_id: ACTOR,
      hashed_chat_id: createHash('sha256').update('chat-a').digest('hex'),
      encrypted_content: 'cipher-head-v1', version_number: 1,
    }],
    chats: [{ id: 'chat-a', storage_state: 'hot', hashed_user_id: ACTOR, hashed_team_id: null }],
    embed_diffs: [{
      id: 'history-v1', embed_id: EMBED_ID, hashed_user_id: ACTOR,
      version_number: 1, encrypted_snapshot: 'cipher-snapshot-v1',
      encrypted_patch: null, created_at: 10,
    }],
    embed_version_commits: [], embed_keys: [], team_memberships: [], teams: [],
    embed_version_archive_rollout: [{
      id: 'agentic-storage-v2', read_enabled: false, pruning_enabled: false,
      initial_cohort: true, compatibility_verified: false,
      reader_receipt: null, validation_receipt: null, failure_code: null,
    }],
  };
}

function updateBody(overrides = {}) {
  return {
    operation_id: 'operation-1', embed_id: EMBED_ID, project_id: PROJECT_ID,
    chat_id: 'chat-a', proposal_digest: 'b'.repeat(64), expected_revision: 1,
    head: { encrypted_content: 'cipher-head-v2', encrypted_diff: 'cipher-head-diff-v2', updated_at: 20 },
    history_rows: [{
      version_number: 2, encrypted_snapshot: null,
      encrypted_patch: 'cipher-patch-v2', created_at: 20,
    }],
    actor_user_hash: ACTOR,
    ...overrides,
  };
}

function createBody(overrides = {}) {
  return {
    operation_id: 'create-1', embed_id: EMBED_ID, project_id: PROJECT_ID,
    chat_id: 'chat-a', proposal_digest: 'c'.repeat(64), expected_revision: 0,
    head: { encrypted_content: 'cipher-head-v1', updated_at: 10 },
    history_rows: [{
      version_number: 1, encrypted_snapshot: 'cipher-snapshot-v1',
      encrypted_patch: null, created_at: 10,
    }],
    create: {
      project_item_id: PROJECT_ITEM_ID,
      encrypted_type: 'cipher-type',
      target_id_encrypted: 'cipher-target-id',
      encrypted_display_name: 'cipher-display-name',
      encrypted_metadata: 'cipher-private-path-metadata',
      key_wrappers: [
        { key_type: 'project', encrypted_embed_key: 'project-wrapped-key', created_at: 10 },
        { key_type: 'chat', encrypted_embed_key: 'chat-wrapped-key', created_at: 10 },
      ],
    },
    actor_user_hash: ACTOR,
    ...overrides,
  };
}

// contract-test: supporting surface=rest_api assertions=projects.files.hosted-ciphertext-commit
test('internal endpoint authentication fails closed', () => {
  assert.equal(isAuthorized({}, ''), false);
  assert.equal(isAuthorized({ 'x-internal-service-token': 'wrong' }, 'expected'), false);
  assert.equal(isAuthorized({ 'x-internal-service-token': 'expected' }, 'expected'), true);
});

// contract-test: direct surface=rest_api assertions=projects.files.concurrent-chat-safety
test('legacy embed write checks current Project link inside the serialized write transaction', async () => {
  const seed = existingSeed();
  const legacyId = 'legacy-embed-1';
  seed.embeds.push({
    id: 'legacy-row', embed_id: legacyId, hashed_user_id: ACTOR,
    encrypted_content: 'original', version_number: 1,
  });
  const database = fakeDatabase(seed);
  const body = {
    embed_id: legacyId, actor_user_hash: ACTOR,
    payload: { embed_id: legacyId, hashed_user_id: ACTOR, encrypted_content: 'legacy-update' },
  };
  const first = await writeLegacyEmbed(database, body);
  assert.equal(first.status, 'updated');
  assert.equal(database.rows.embeds[1].encrypted_content, 'legacy-update');

  database.rows.project_items.push({
    id: 'new-link', item_type: 'embed', target_id_hash: createHash('sha256').update(legacyId).digest('hex'),
  });
  await assert.rejects(writeLegacyEmbed(database, {
    ...body, payload: { ...body.payload, encrypted_content: 'stale-write' },
  }), (error) => error instanceof ProtocolError && error.code === 'project_context_required');
  assert.equal(database.rows.embeds[1].encrypted_content, 'legacy-update');
});

function registeredChildFixture({ team = false } = {}) {
  const seed = existingSeed();
  const childId = '33333333-3333-5333-8333-333333333333';
  const parentId = 'parent-embed';
  const chatId = 'registered-chat';
  const messageId = 'registered-message';
  const teamHash = team ? 'c'.repeat(64) : null;
  const producerId = '44444444-4444-4444-8444-444444444444';
  seed.project_items = [];
  seed.chats.push({ id: chatId, hashed_user_id: ACTOR,
    hashed_team_id: teamHash, storage_state: 'hot' });
  seed.chat_recovery_output_producers = [{
    id: producerId, hashed_user_id: ACTOR, hashed_team_id: teamHash,
    primary_embed_id: parentId, primary_message_id: messageId,
    target_chat_id: chatId, root_chat_id: chatId, state: 'PENDING', invalidated_at: null,
  }];
  seed.chat_recovery_output_producer_children = [{
    producer_intent_id: producerId, ordinal: 1, subject_id: childId,
    output_kind: 'embed', output_version: 1,
  }];
  seed.chat_recovery_outputs = [{
    id: 'recovery-child-output',
    subject_id: childId, hashed_user_id: ACTOR, output_kind: 'embed', output_version: 1,
    producer_intent_id: producerId, producer_ordinal: 1,
    target_chat_id: chatId, root_chat_id: chatId, state: 'PENDING', deleted_at: null,
  }];
  if (team) {
    seed.team_memberships.push({ hashed_team_id: teamHash, hashed_user_id: ACTOR,
      status: 'active', role: 'member' });
    seed.teams.push({ hashed_team_id: teamHash, status: 'active' });
  }
  const body = { embed_id: childId, actor_user_hash: ACTOR, payload: {
    embed_id: childId, hashed_user_id: ACTOR,
    hashed_chat_id: createHash('sha256').update(chatId).digest('hex'),
    hashed_message_id: createHash('sha256').update(messageId).digest('hex'),
    hashed_team_id: teamHash, parent_embed_id: parentId,
    app_id: 'web', skill_id: 'search', root_embed_id: parentId,
    encrypted_content: 'cipher-child', version_number: 1,
  } };
  return { seed, body, childId };
}

// contract-test: direct surface=rest_api assertions=storage.background.complete-sealed-recovery,projects.files.concurrent-chat-safety
test('legacy transaction admits only durable registered AI child heads in the UUIDv5 namespace', async () => {
  const { seed, body, childId } = registeredChildFixture();
  const database = fakeDatabase(seed);
  assert.equal((await writeLegacyEmbed(database, body)).status, 'created');
  assert.equal(database.rows.embeds.at(-1).embed_id, childId);
  assert.equal((await writeLegacyEmbed(database, { ...body,
    payload: { ...body.payload, encrypted_content: 'cipher-updated' },
  })).status, 'updated');
  assert.equal(database.rows.embeds.at(-1).encrypted_content, 'cipher-updated');

  const ordinary = registeredChildFixture();
  ordinary.seed.chat_recovery_outputs = [];
  await assert.rejects(writeLegacyEmbed(fakeDatabase(ordinary.seed), ordinary.body),
    (error) => error instanceof ProtocolError && error.code === 'project_context_required');
  for (const mutation of [
    (fixture) => { fixture.body.payload.parent_embed_id = 'forged-parent';
      fixture.body.payload.root_embed_id = 'forged-parent'; },
    (fixture) => { fixture.body.payload.hashed_chat_id = 'b'.repeat(64); },
    (fixture) => { fixture.body.actor_user_hash = 'b'.repeat(64); fixture.body.payload.hashed_user_id = 'b'.repeat(64); },
    (fixture) => { fixture.seed.chat_recovery_outputs[0].deleted_at = 1; },
    (fixture) => { fixture.seed.chat_recovery_output_producer_children = []; },
    (fixture) => { fixture.seed.project_items.push({ item_type: 'embed',
      target_id_hash: createHash('sha256').update(childId).digest('hex') }); },
  ]) {
    const fixture = registeredChildFixture();
    mutation(fixture);
    await assert.rejects(writeLegacyEmbed(fakeDatabase(fixture.seed), fixture.body),
      (error) => error instanceof ProtocolError && error.code === 'project_context_required');
  }
});

// contract-test: direct surface=rest_api assertions=storage.background.complete-sealed-recovery
test('acknowledged recovery child keeps its canonical ciphertext across legacy same-version replays', async () => {
  const { seed, body, childId } = registeredChildFixture();
  const database = fakeDatabase(seed);
  assert.equal((await writeLegacyEmbed(database, body)).status, 'created');
  const beforeAck = { ...body, payload: {
    ...body.payload, encrypted_content: 'cipher-before-ack',
  } };
  assert.equal((await writeLegacyEmbed(database, beforeAck)).status, 'updated');
  const output = database.rows.chat_recovery_outputs[0];
  output.state = 'ACKNOWLEDGED';
  output.canonical_digest = createHash('sha256').update('cipher-before-ack').digest('hex');

  assert.equal((await writeLegacyEmbed(database, beforeAck)).status, 'updated');
  await assert.rejects(writeLegacyEmbed(database, { ...body, payload: {
    ...body.payload, encrypted_content: 'reciphered-same-version',
  } }), (error) => error instanceof ProtocolError
    && error.code === 'acknowledged_embed_revision_immutable');
  assert.equal(database.rows.embeds.find((embed) => embed.embed_id === childId).encrypted_content,
    'cipher-before-ack');

});

// contract-test: direct surface=rest_api assertions=storage.background.complete-sealed-recovery
test('legacy ACK protection only applies to the same owner, chat and revision', async () => {
  const seed = existingSeed();
  const embedId = 'ordinary-ack-scope';
  const chatId = 'owner-chat';
  seed.project_items = [];
  seed.embeds = [{ id: 'ordinary-row', embed_id: embedId, hashed_user_id: ACTOR,
    hashed_chat_id: createHash('sha256').update(chatId).digest('hex'),
    encrypted_content: 'original', version_number: 1 }];
  seed.chat_recovery_outputs = [{ id: 'other-owner', subject_id: embedId,
    hashed_user_id: 'b'.repeat(64), target_chat_id: chatId, output_kind: 'embed',
    output_version: 1, state: 'ACKNOWLEDGED', canonical_digest: '0'.repeat(64) },
  { id: 'other-chat', subject_id: embedId, hashed_user_id: ACTOR,
    target_chat_id: 'different-chat', output_kind: 'embed', output_version: 1,
    state: 'ACKNOWLEDGED', canonical_digest: '0'.repeat(64) },
  { id: 'other-version', subject_id: embedId, hashed_user_id: ACTOR,
    target_chat_id: chatId, output_kind: 'embed', output_version: 2,
    state: 'ACKNOWLEDGED', canonical_digest: '0'.repeat(64) }];
  const database = fakeDatabase(seed);
  const body = { embed_id: embedId, actor_user_hash: ACTOR, payload: {
    embed_id: embedId, hashed_user_id: ACTOR, version_number: 1,
    encrypted_content: 'owner-update',
  } };
  assert.equal((await writeLegacyEmbed(database, body)).status, 'updated');
  assert.equal(database.rows.embeds[0].encrypted_content, 'owner-update');
});

function metadataEnrichmentFixture() {
  const chatId = 'metadata-chat';
  const embedId = 'metadata-embed';
  const hash = (value) => createHash('sha256').update(value).digest('hex');
  const embed = { id: 'metadata-row', embed_id: embedId, hashed_user_id: ACTOR,
    hashed_chat_id: hash(chatId), hashed_message_id: hash('metadata-message'),
    hashed_task_id: null, file_path: null, content_hash: null,
    encrypted_type: 'sealed-type', encrypted_content: 'canonical-cipher',
    encrypted_text_preview: 'sealed-preview', encrypted_diff: 'sealed-diff',
    version_number: 1, status: 'finished', parent_embed_id: null, root_embed_id: embedId,
    embed_ids: '["child-1"]', app_id: 'web', skill_id: 'search',
    workspace_origin: 'chat', hashed_team_id: null, created_at: 11, updated_at: 12 };
  const seed = { embeds: [embed], project_items: [],
    chats: [{ id: chatId, hashed_user_id: ACTOR, hashed_team_id: null }],
    embed_keys: [{ id: 'preserved-wrapper', encrypted_embed_key: 'original-wrapped-key' }],
    chat_recovery_outputs: [{ id: 'metadata-ack', subject_id: embedId,
      hashed_user_id: ACTOR, target_chat_id: chatId, output_kind: 'embed',
      output_version: 1, state: 'ACKNOWLEDGED', canonical_digest: hash(embed.encrypted_content) }] };
  const body = { embed_id: embedId, actor_user_hash: ACTOR,
    canonical_metadata_enrichment: { expected_version: 1,
      expected_ciphertext_sha256: hash(embed.encrypted_content) },
    payload: { embed_id: embedId, hashed_user_id: ACTOR, hashed_task_id: hash('producer-task'),
      file_path: 'result.json', content_hash: hash('producer-content') } };
  return { seed, body, hash };
}

// contract-test: direct surface=rest_api assertions=storage.background.complete-sealed-recovery,projects.files.concurrent-chat-safety
test('canonical metadata enrichment fills only missing provenance and preserves ACK, catalog and wrappers', async () => {
  const { seed, body } = metadataEnrichmentFixture();
  const database = fakeDatabase(seed);
  assert.equal((await writeLegacyEmbed(database, body)).status, 'enriched');
  const expected = structuredClone(seed);
  for (const field of ['hashed_task_id', 'file_path', 'content_hash']) {
    expected.embeds[0][field] = body.payload[field];
  }
  assert.deepEqual(database.rows, expected);
  assert.equal((await writeLegacyEmbed(database, body)).status, 'idempotent');
  assert.deepEqual(database.rows, expected);
});

// contract-test: direct surface=rest_api assertions=storage.background.complete-sealed-recovery,projects.files.concurrent-chat-safety
test('canonical metadata enrichment rejects conflicts and immutable field changes without writes', async () => {
  for (const patch of [{ encrypted_content: 'changed-cipher' }, { version_number: 2 },
    { hashed_user_id: 'b'.repeat(64) }, { hashed_chat_id: 'b'.repeat(64) },
    { hashed_message_id: 'b'.repeat(64) }, { hashed_team_id: 'b'.repeat(64) },
    { app_id: 'other' }, { skill_id: 'other' }, { workspace_origin: 'web_apps' },
    { parent_embed_id: 'other' }, { root_embed_id: 'other' }, { embed_ids: ['other'] },
    { status: 'processing' }, { encrypted_type: 'changed' }, { updated_at: 13 },
    { created_at: 13 }, { encrypted_text_preview: 'changed' }, { encrypted_diff: 'changed' },
    { key_wrappers: [] }]) {
    const { seed, body } = metadataEnrichmentFixture();
    const database = fakeDatabase(seed);
    await assert.rejects(writeLegacyEmbed(database, { ...body, payload: { ...body.payload, ...patch } }),
      (error) => error instanceof ProtocolError);
    assert.deepEqual(database.rows, seed);
  }
  for (const field of ['hashed_task_id', 'file_path', 'content_hash']) {
    const { seed, body } = metadataEnrichmentFixture();
    seed.embeds[0][field] = field === 'file_path' ? 'other.json' : 'b'.repeat(64);
    const database = fakeDatabase(seed);
    await assert.rejects(writeLegacyEmbed(database, body),
      (error) => error.code === 'canonical_metadata_mismatch');
    assert.deepEqual(database.rows, seed);
  }
});

// contract-test: direct surface=rest_api assertions=storage.background.complete-sealed-recovery,projects.files.concurrent-chat-safety
test('metadata enrichment compares the locked head and denies stale version, digest, missing head and Team access', async () => {
  for (const mutation of ['version', 'cipher', 'missing', 'team', 'owner']) {
    const { seed, body } = metadataEnrichmentFixture();
    if (mutation === 'version') seed.embeds[0].version_number = 2;
    if (mutation === 'cipher') seed.embeds[0].encrypted_content = 'new-cipher';
    if (mutation === 'missing') seed.embeds = [];
    if (mutation === 'team') {
      seed.embeds[0].hashed_team_id = 'b'.repeat(64);
      seed.chats[0].hashed_team_id = 'b'.repeat(64);
      seed.teams = [{ hashed_team_id: 'b'.repeat(64), status: 'active' }];
      seed.team_memberships = [{ hashed_team_id: 'b'.repeat(64), hashed_user_id: ACTOR, status: 'inactive' }];
    }
    if (mutation === 'owner') seed.embeds[0].hashed_user_id = 'b'.repeat(64);
    const database = fakeDatabase(seed);
    await assert.rejects(writeLegacyEmbed(database, body), (error) => error instanceof ProtocolError);
    assert.deepEqual(database.rows, seed);
  }
});

// contract-test: direct surface=rest_api assertions=storage.background.complete-sealed-recovery,projects.files.concurrent-chat-safety
test('ordinary legacy write cannot downgrade a newer head or bypass the current ACK using another version', async () => {
  for (const version of [0, 2]) {
    const { seed, body } = metadataEnrichmentFixture();
    const database = fakeDatabase(seed);
    await assert.rejects(writeLegacyEmbed(database, { embed_id: body.embed_id, actor_user_hash: ACTOR,
      payload: { embed_id: body.embed_id, hashed_user_id: ACTOR,
        version_number: version, encrypted_content: 'rewritten-cipher' } }),
    (error) => error.code === (version === 0 ? 'invalid_canonical_embed_version'
      : 'acknowledged_embed_revision_immutable'));
    assert.deepEqual(database.rows, seed);
  }
  const { seed, body } = metadataEnrichmentFixture();
  seed.embeds[0].version_number = 2;
  const database = fakeDatabase(seed);
  await assert.rejects(writeLegacyEmbed(database, { embed_id: body.embed_id, actor_user_hash: ACTOR,
    payload: { embed_id: body.embed_id, hashed_user_id: ACTOR, version_number: 1,
      encrypted_content: 'stale-v1' } }),
  (error) => error.code === 'legacy_embed_revision_conflict');
  assert.deepEqual(database.rows, seed);
});

function sealedNextRootFixture() {
  const { seed, body, hash } = metadataEnrichmentFixture();
  seed.chat_recovery_outputs.push({
    id: 'sealed-v2', subject_id: body.embed_id, hashed_user_id: ACTOR,
    root_chat_id: 'metadata-chat', target_chat_id: 'metadata-chat',
    root_hashed_team_id: null, output_kind: 'embed', output_version: 2,
    state: 'PENDING', deleted_at: null, sealed_payload_digest: 'd'.repeat(64),
  });
  seed.embed_diffs = [{ id: 'history-v1', embed_id: body.embed_id,
    hashed_user_id: ACTOR, version_number: 1, encrypted_snapshot: 'original-v1-snapshot',
    encrypted_patch: null }];
  seed.embed_keys = [
    { id: 'master', hashed_embed_id: hash(body.embed_id), hashed_user_id: ACTOR,
      key_type: 'master', hashed_chat_id: null, encrypted_embed_key: 'old-master-wrap' },
    { id: 'chat', hashed_embed_id: hash(body.embed_id), hashed_user_id: ACTOR,
      key_type: 'chat', hashed_chat_id: hash('metadata-chat'), encrypted_embed_key: 'old-chat-wrap' },
  ];
  const advance = { embed_id: body.embed_id, actor_user_hash: ACTOR, payload: {
    embed_id: body.embed_id, hashed_user_id: ACTOR, hashed_chat_id: hash('metadata-chat'),
    hashed_team_id: null, app_id: 'web', skill_id: 'search',
    root_embed_id: body.embed_id, encrypted_type: 'sealed-type',
    encrypted_content: 'sealed-v2-cipher', version_number: 2,
  } };
  return { seed, advance };
}

// contract-test: direct surface=rest_api assertions=storage.background.complete-sealed-recovery,chats.persistence.client-encrypted
test('sealed next root revision advances an ACKed head while retaining old history and key wrappers', async () => {
  const { seed, advance } = sealedNextRootFixture();
  const database = fakeDatabase(seed);
  const oldHistory = structuredClone(seed.embed_diffs);
  const oldKeys = structuredClone(seed.embed_keys);
  assert.equal((await writeLegacyEmbed(database, advance)).status, 'updated');
  assert.equal(database.rows.embeds[0].version_number, 2);
  assert.equal(database.rows.embeds[0].encrypted_content, 'sealed-v2-cipher');
  assert.deepEqual(database.rows.embed_diffs, oldHistory);
  assert.deepEqual(database.rows.embed_keys, oldKeys);
  await assert.rejects(writeLegacyEmbed(database, { ...advance,
    payload: { ...advance.payload, version_number: 1, encrypted_content: 'stale-v1' },
  }), (error) => error.code === 'legacy_embed_revision_conflict');
});

// contract-test: direct surface=rest_api assertions=storage.background.complete-sealed-recovery,chats.persistence.client-encrypted
test('sealed v3 advances only an ACKed v2 with intact v2 patch and exact next output', async () => {
  const { seed, advance } = sealedNextRootFixture();
  const hash = (value) => createHash('sha256').update(value).digest('hex');
  seed.embeds[0].version_number = 2;
  seed.embeds[0].encrypted_content = 'sealed-v2-cipher';
  seed.chat_recovery_outputs[0].output_version = 2;
  seed.chat_recovery_outputs[0].canonical_digest = hash('sealed-v2-cipher');
  seed.chat_recovery_outputs[1].output_version = 3;
  seed.embed_diffs.push({ id: 'history-v2', embed_id: advance.embed_id,
    hashed_user_id: ACTOR, version_number: 2, encrypted_snapshot: null,
    encrypted_patch: 'sealed-v2-patch' });
  advance.payload.version_number = 3;
  advance.payload.encrypted_content = 'sealed-v3-cipher';
  const database = fakeDatabase(seed);
  const oldHistory = structuredClone(seed.embed_diffs);
  const oldKeys = structuredClone(seed.embed_keys);
  assert.equal((await writeLegacyEmbed(database, advance)).status, 'updated');
  assert.equal(database.rows.embeds[0].version_number, 3);
  assert.deepEqual(database.rows.embed_diffs, oldHistory);
  assert.deepEqual(database.rows.embed_keys, oldKeys);
  for (const mutation of [
    ({ seed }) => { seed.embed_diffs[1].encrypted_patch = null; },
    ({ seed }) => { seed.embed_diffs.pop(); },
    ({ advance }) => { advance.payload.version_number = 4; },
    ({ seed }) => { seed.chat_recovery_outputs[1].output_version = 4; },
  ]) {
    const fixture = sealedNextRootFixture();
    fixture.seed.embeds[0].version_number = 2;
    fixture.seed.embeds[0].encrypted_content = 'sealed-v2-cipher';
    fixture.seed.chat_recovery_outputs[0].output_version = 2;
    fixture.seed.chat_recovery_outputs[0].canonical_digest = hash('sealed-v2-cipher');
    fixture.seed.chat_recovery_outputs[1].output_version = 3;
    fixture.seed.embed_diffs.push({ id: 'history-v2', embed_id: fixture.advance.embed_id,
      hashed_user_id: ACTOR, version_number: 2, encrypted_snapshot: null,
      encrypted_patch: 'sealed-v2-patch' });
    fixture.advance.payload.version_number = 3;
    fixture.advance.payload.encrypted_content = 'sealed-v3-cipher';
    mutation(fixture);
    const denied = fakeDatabase(fixture.seed);
    await assert.rejects(writeLegacyEmbed(denied, fixture.advance),
      (error) => error instanceof ProtocolError);
    assert.deepEqual(denied.rows, fixture.seed);
  }
});

function sealedNextApplicationParentFixture() {
  const fixture = sealedNextRootFixture();
  Object.assign(fixture.seed.embeds[0], { app_id: 'code', skill_id: 'application' });
  Object.assign(fixture.advance.payload, { app_id: 'code', skill_id: 'application' });
  // An application parent has no history kind: its v1 never has a history row.
  fixture.seed.embed_diffs = [];
  return fixture;
}

// contract-test: direct surface=rest_api assertions=storage.background.complete-sealed-recovery
test('an ACKed application parent advances to its sealed next manifest without a history row', async () => {
  const { seed, advance } = sealedNextApplicationParentFixture();
  const database = fakeDatabase(seed);
  assert.equal((await writeLegacyEmbed(database, advance)).status, 'updated');
  assert.equal(database.rows.embeds[0].version_number, 2);
  assert.equal(database.rows.embeds[0].encrypted_content, 'sealed-v2-cipher');
  assert.deepEqual(database.rows.embed_diffs, []);
  assert.deepEqual(database.rows.embed_keys, seed.embed_keys);
  for (const mutation of [
    ({ seed }) => { seed.chat_recovery_outputs.pop(); },
    ({ seed }) => { seed.chat_recovery_outputs[1].state = 'PREPARING'; },
    ({ seed }) => { seed.embed_keys.pop(); },
    ({ advance }) => { advance.payload.version_number = 3; },
    ({ advance }) => { advance.payload.encrypted_type = 'changed-type'; },
    ({ seed, advance }) => { seed.embeds[0].skill_id = 'search'; advance.payload.skill_id = 'search'; },
  ]) {
    const fixture = sealedNextApplicationParentFixture();
    mutation(fixture);
    const denied = fakeDatabase(fixture.seed);
    await assert.rejects(writeLegacyEmbed(denied, fixture.advance),
      (error) => error instanceof ProtocolError
        && ['acknowledged_embed_revision_immutable', 'invalid_catalog_context'].includes(error.code));
    assert.deepEqual(denied.rows, fixture.seed);
  }
});

// contract-test: direct surface=rest_api assertions=storage.background.complete-sealed-recovery
test('sealed next root revision denies unregistered, foreign, stale, or unarchived advances', async () => {
  for (const mutation of [
    ({ seed }) => { seed.chat_recovery_outputs.pop(); },
    ({ seed }) => { seed.chat_recovery_outputs[1].hashed_user_id = 'b'.repeat(64); },
    ({ seed }) => { seed.chat_recovery_outputs[1].target_chat_id = 'foreign-chat'; },
    ({ seed }) => { seed.chat_recovery_outputs[1].output_version = 3; },
    ({ seed }) => { seed.chat_recovery_outputs[1].state = 'PREPARING'; },
    ({ seed }) => { seed.chat_recovery_outputs[1].deleted_at = 1; },
    ({ seed }) => { seed.embed_diffs = []; },
    ({ seed }) => { seed.embed_keys.pop(); },
    ({ advance }) => { advance.payload.version_number = 3; },
    ({ advance }) => { advance.payload.encrypted_type = 'changed-type'; },
    ({ advance }) => { advance.payload.parent_embed_id = 'foreign-parent';
      advance.payload.root_embed_id = 'foreign-parent'; },
    ({ advance }) => { advance.payload.root_embed_id = 'foreign-root'; },
  ]) {
    const fixture = sealedNextRootFixture();
    mutation(fixture);
    const database = fakeDatabase(fixture.seed);
    await assert.rejects(writeLegacyEmbed(database, fixture.advance),
      (error) => error instanceof ProtocolError
        && ['acknowledged_embed_revision_immutable', 'invalid_catalog_context'].includes(error.code));
    assert.deepEqual(database.rows, fixture.seed);
  }
});

// contract-test: direct surface=rest_api assertions=storage.background.complete-sealed-recovery,projects.files.concurrent-chat-safety
test('a concurrent unacknowledged legacy advance wins without letting enrichment overwrite its newer head', async () => {
  const { seed, body } = metadataEnrichmentFixture();
  seed.chat_recovery_outputs = [];
  const database = fakeDatabase(seed);
  const advance = { embed_id: body.embed_id, actor_user_hash: ACTOR, payload: {
    embed_id: body.embed_id, hashed_user_id: ACTOR, version_number: 2,
    encrypted_content: 'newer-cipher', app_id: 'web', skill_id: 'search',
    workspace_origin: 'chat', root_embed_id: body.embed_id,
  } };
  const outcomes = await Promise.allSettled([
    writeLegacyEmbed(database, advance), writeLegacyEmbed(database, body),
  ]);
  assert.equal(outcomes[0].value.status, 'updated');
  assert.equal(outcomes[1].reason.code, 'canonical_metadata_version_conflict');
  assert.equal(database.rows.embeds[0].version_number, 2);
  assert.equal(database.rows.embeds[0].encrypted_content, 'newer-cipher');
  assert.equal(database.rows.embeds[0].hashed_task_id, null);
  assert.deepEqual(database.rows.embed_keys, seed.embed_keys);
});

// contract-test: direct surface=rest_api assertions=storage.background.complete-sealed-recovery
test('registered UUIDv5 recovery children also support metadata-only provenance enrichment', async () => {
  const { seed, body, childId } = registeredChildFixture();
  const database = fakeDatabase(seed);
  await writeLegacyEmbed(database, body);
  const original = structuredClone(database.rows);
  const taskHash = createHash('sha256').update('registered-task').digest('hex');
  const enrichment = { embed_id: childId, actor_user_hash: ACTOR,
    canonical_metadata_enrichment: { expected_version: 1,
      expected_ciphertext_sha256: createHash('sha256').update(body.payload.encrypted_content).digest('hex') },
    payload: { embed_id: childId, hashed_user_id: ACTOR, hashed_task_id: taskHash,
      parent_embed_id: body.payload.parent_embed_id, hashed_chat_id: body.payload.hashed_chat_id,
      hashed_message_id: body.payload.hashed_message_id } };
  assert.equal((await writeLegacyEmbed(database, enrichment)).status, 'enriched');
  original.embeds.find((embed) => embed.embed_id === childId).hashed_task_id = taskHash;
  assert.deepEqual(database.rows, original);
});

// contract-test: direct surface=rest_api assertions=teams.chat.encrypted-until-invoked,projects.files.concurrent-chat-safety
test('registered child write rechecks current Team access and chat scope', async () => {
  const { seed, body } = registeredChildFixture({ team: true });
  const database = fakeDatabase(seed);
  assert.equal((await writeLegacyEmbed(database, body)).status, 'created');
  database.rows.team_memberships[0].status = 'inactive';
  await assert.rejects(writeLegacyEmbed(database, body),
    (error) => error instanceof ProtocolError && error.code === 'project_context_required');
  database.rows.team_memberships[0].status = 'active';
  database.rows.chats.at(-1).hashed_team_id = 'd'.repeat(64);
  await assert.rejects(writeLegacyEmbed(database, body),
    (error) => error instanceof ProtocolError && error.code === 'project_context_required');
});

// contract-test: direct surface=rest_api assertions=storage.background.complete-sealed-recovery,teams.chat.encrypted-until-invoked
test('registered Team child without CLI catalog fields receives verified chat Team scope', async () => {
  const { seed, body } = registeredChildFixture({ team: true });
  delete body.payload.app_id;
  delete body.payload.skill_id;
  delete body.payload.root_embed_id;
  delete body.payload.hashed_team_id;
  const database = fakeDatabase(seed);
  assert.equal((await writeLegacyEmbed(database, body)).status, 'created');
  assert.equal(database.rows.embeds.at(-1).hashed_team_id, 'c'.repeat(64));
  assert.equal((await writeLegacyEmbed(database, { ...body,
    payload: { ...body.payload, encrypted_content: 'cipher-cli-replay' },
  })).status, 'updated');
  assert.equal(database.rows.embeds.at(-1).encrypted_content, 'cipher-cli-replay');
});

// contract-test: direct surface=rest_api assertions=storage.background.complete-sealed-recovery,teams.chat.encrypted-until-invoked
test('registered child write rejects changed root scope and account deletion fence', async () => {
  const { seed, body } = registeredChildFixture({ team: true });
  const rootId = 'registered-root';
  seed.chats.push({ id: rootId, hashed_user_id: ACTOR,
    hashed_team_id: 'c'.repeat(64), storage_state: 'hot' });
  seed.chat_recovery_output_producers[0].root_chat_id = rootId;
  seed.chat_recovery_outputs[0].root_chat_id = rootId;
  const database = fakeDatabase(seed);
  assert.equal((await writeLegacyEmbed(database, body)).status, 'created');
  database.rows.chats.at(-1).hashed_team_id = 'd'.repeat(64);
  await assert.rejects(writeLegacyEmbed(database, body),
    (error) => error instanceof ProtocolError && error.code === 'project_context_required');
  database.rows.chats.at(-1).hashed_team_id = 'c'.repeat(64);
  database.rows.chat_recovery_account_fences = [{ id: ACTOR }];
  await assert.rejects(writeLegacyEmbed(database, body),
    (error) => error instanceof ProtocolError && error.code === 'project_context_required');
});

// contract-test: direct surface=rest_api assertions=projects.files.concurrent-chat-safety
test('legacy write cannot overwrite a committed Project revision head', async () => {
  const database = fakeDatabase(existingSeed());
  await commitEmbedRevision(database, updateBody());
  await assert.rejects(writeLegacyEmbed(database, {
    embed_id: EMBED_ID, actor_user_hash: ACTOR,
    payload: { embed_id: EMBED_ID, hashed_user_id: ACTOR, encrypted_content: 'stale-head' },
  }), (error) => error instanceof ProtocolError && error.code === 'project_context_required');
  assert.equal(database.rows.embeds[0].encrypted_content, 'cipher-head-v2');
  assert.equal(database.rows.embeds[0].version_number, 2);
});

// contract-test: direct surface=rest_api assertions=projects.files.concurrent-chat-safety
test('legacy composite embed JSON values are bound as JSON on create and update', async () => {
  const database = fakeDatabase(existingSeed());
  const embedId = 'legacy-composite-1';
  const body = {
    embed_id: embedId, actor_user_hash: ACTOR,
    payload: {
      embed_id: embedId, hashed_user_id: ACTOR, encrypted_content: 'cipher-composite',
      embed_ids: ['child-1', 'child-2'], shared_with_users: [ACTOR],
      s3_file_keys: [{ bucket: 'chatfiles', key: 'encrypted-object' }],
    },
  };
  assert.equal((await writeLegacyEmbed(database, body)).status, 'created');
  const row = database.rows.embeds.at(-1);
  assert.equal(row.embed_ids, '["child-1","child-2"]');
  assert.equal(row.shared_with_users, JSON.stringify([ACTOR]));
  assert.equal(row.s3_file_keys, '[{"bucket":"chatfiles","key":"encrypted-object"}]');

  assert.equal((await writeLegacyEmbed(database, {
    ...body, payload: { ...body.payload, embed_ids: ['child-3'], s3_file_keys: null },
  })).status, 'updated');
  assert.equal(database.rows.embeds.at(-1).embed_ids, '["child-3"]');
  assert.equal(database.rows.embeds.at(-1).s3_file_keys, null);
});

// contract-test: direct surface=rest_api assertions=projects.files.concurrent-chat-safety
test('legacy chat catalog projection survives atomic create and same-scope update', async () => {
  const database = fakeDatabase(existingSeed());
  const embedId = 'legacy-catalog-1';
  const payload = {
    embed_id: embedId, hashed_user_id: ACTOR, encrypted_content: 'cipher-first',
    app_id: 'web', skill_id: 'search', root_embed_id: embedId,
    workspace_origin: 'chat', hashed_team_id: 'c'.repeat(64),
  };
  const body = { embed_id: embedId, actor_user_hash: ACTOR, payload };
  assert.equal((await writeLegacyEmbed(database, body)).status, 'created');
  assert.equal(database.rows.embeds.at(-1).app_id, 'web');
  assert.equal(database.rows.embeds.at(-1).workspace_origin, 'chat');
  assert.equal((await writeLegacyEmbed(database, {
    ...body, payload: { ...payload, encrypted_content: 'cipher-second' },
  })).status, 'updated');
  assert.equal(database.rows.embeds.at(-1).encrypted_content, 'cipher-second');
});

// contract-test: direct surface=rest_api assertions=projects.files.concurrent-chat-safety
test('legacy atomic update rejects catalog, Team, and root scope rewrites', async () => {
  const seed = existingSeed();
  const embedId = 'legacy-catalog-2';
  seed.embeds.push({
    id: 'catalog-row', embed_id: embedId, hashed_user_id: ACTOR,
    encrypted_content: 'unchanged', app_id: 'web', skill_id: 'search',
    hashed_team_id: 'c'.repeat(64), workspace_origin: 'chat',
    root_embed_id: embedId,
  });
  const database = fakeDatabase(seed);
  const base = {
    embed_id: embedId, hashed_user_id: ACTOR, encrypted_content: 'stale-update',
    app_id: 'web', skill_id: 'search', hashed_team_id: 'c'.repeat(64),
    workspace_origin: 'chat', root_embed_id: embedId,
  };
  for (const change of [
    { app_id: 'mail' }, { skill_id: 'write' }, { hashed_team_id: 'd'.repeat(64) },
    { root_embed_id: 'different-root' }, { app_id: undefined, skill_id: undefined,
      hashed_team_id: undefined, root_embed_id: undefined, workspace_origin: undefined },
  ]) {
    await assert.rejects(writeLegacyEmbed(database, {
      embed_id: embedId, actor_user_hash: ACTOR, payload: { ...base, ...change },
    }), (error) => error instanceof ProtocolError
      && ['embed_catalog_context_mismatch', 'invalid_catalog_context'].includes(error.code));
  }
  assert.equal(database.rows.embeds.at(-1).encrypted_content, 'unchanged');
  database.rows.embeds.at(-1).workspace_origin = 'web_apps';
  await assert.rejects(writeLegacyEmbed(database, {
    embed_id: embedId, actor_user_hash: ACTOR, payload: base,
  }), (error) => error instanceof ProtocolError && error.code === 'embed_catalog_context_mismatch');
});

const bundleHash = (value) => createHash('sha256').update(value).digest('hex');
function bundleWrite({ chatId = 'new-personal-chat', messageId = 'message-1',
  teamHash = null, preflightId = null, allowNew = true } = {}) {
  const embedId = 'bundle-embed-1';
  return {
    embed_id: embedId, actor_user_hash: ACTOR,
    payload: {
      embed_id: embedId, hashed_user_id: ACTOR,
      hashed_chat_id: bundleHash(chatId), hashed_message_id: bundleHash(messageId),
      encrypted_type: 'cipher-type', encrypted_content: 'cipher-content',
      status: 'finished', created_at: 10, updated_at: 10,
    },
    bundle_context: {
      chat_id: chatId, message_id: messageId, hashed_team_id: teamHash,
      allow_new_personal_chat: allowNew, preflight_id: preflightId,
      key_wrappers: [
        { hashed_embed_id: bundleHash(embedId), hashed_user_id: ACTOR,
          hashed_chat_id: null, key_type: 'master',
          encrypted_embed_key: 'master-cipher', created_at: 10 },
        { hashed_embed_id: bundleHash(embedId), hashed_user_id: ACTOR,
          hashed_chat_id: bundleHash(chatId), key_type: 'chat',
          encrypted_embed_key: 'chat-cipher', created_at: 10 },
      ],
    },
  };
}

// contract-test: direct surface=rest_api assertions=projects.files.concurrent-chat-safety
test('bundle write permits scoped personal create and exact retry but rejects changed head', async () => {
  const database = fakeDatabase(existingSeed());
  const body = bundleWrite();
  assert.equal((await writeLegacyEmbed(database, body)).status, 'created');
  assert.equal(database.rows.embed_keys.length, 2);
  assert.equal((await writeLegacyEmbed(database, body)).status, 'idempotent');
  assert.equal(database.rows.embed_keys.length, 2);
  assert.equal(database.rows.embeds.at(-1).encrypted_content, 'cipher-content');
  await assert.rejects(writeLegacyEmbed(database, {
    ...body, bundle_context: { ...body.bundle_context, key_wrappers: [
      { ...body.bundle_context.key_wrappers[0], encrypted_embed_key: 'wrong-key' },
      body.bundle_context.key_wrappers[1],
    ] },
  }), (error) => error instanceof ProtocolError && error.code === 'bundle_wrapper_mismatch');
  assert.equal(database.rows.embed_keys[0].encrypted_embed_key, 'master-cipher');
  await assert.rejects(writeLegacyEmbed(database, {
    ...body, payload: { ...body.payload, encrypted_content: 'fresh-nonce' },
  }), (error) => error instanceof ProtocolError && error.code === 'bundle_head_mismatch');
  database.rows.embeds.at(-1).version_number = 2;
  await assert.rejects(writeLegacyEmbed(database, body),
    (error) => error instanceof ProtocolError && error.code === 'bundle_head_advanced');
  assert.equal(database.rows.embeds.at(-1).encrypted_content, 'cipher-content');
});

// contract-test: direct surface=rest_api assertions=projects.files.concurrent-chat-safety
test('bundle exact retry accepts parsed JSON projection and rejects changed child IDs', async () => {
  const database = fakeDatabase(existingSeed());
  const body = bundleWrite();
  body.payload.embed_ids = ['child-1', 'child-2'];
  assert.equal((await writeLegacyEmbed(database, body)).status, 'created');
  database.rows.embeds.at(-1).embed_ids = ['child-1', 'child-2'];
  assert.equal((await writeLegacyEmbed(database, body)).status, 'idempotent');
  await assert.rejects(writeLegacyEmbed(database, {
    ...body, payload: { ...body.payload, embed_ids: ['child-3'] },
  }), (error) => error instanceof ProtocolError && error.code === 'bundle_head_mismatch');
});

// contract-test: direct surface=rest_api assertions=projects.files.concurrent-chat-safety
test('bundle transaction rolls back head and first wrapper when second wrapper conflicts', async () => {
  const seed = existingSeed();
  const body = bundleWrite();
  seed.embed_keys.push({ id: 'conflicting-chat-wrapper', hashed_embed_id: bundleHash(body.embed_id),
    hashed_user_id: ACTOR, key_type: 'chat', hashed_chat_id: bundleHash('new-personal-chat'),
    encrypted_embed_key: 'other-key', created_at: 10 });
  const database = fakeDatabase(seed);
  await assert.rejects(writeLegacyEmbed(database, body),
    (error) => error instanceof ProtocolError && error.code === 'bundle_wrapper_mismatch');
  assert.equal(database.rows.embeds.some((row) => row.embed_id === body.embed_id), false);
  assert.equal(database.rows.embed_keys.length, 1);
});

// contract-test: direct surface=rest_api assertions=teams.chat.encrypted-until-invoked
test('bundle write checks current Team membership and chat scope under transaction locks', async () => {
  const seed = existingSeed();
  const teamHash = 'c'.repeat(64);
  seed.chats.push({ id: 'team-chat', hashed_team_id: teamHash, storage_state: 'hot' });
  seed.team_memberships.push({ hashed_team_id: teamHash, hashed_user_id: ACTOR,
    status: 'active', role: 'member' });
  seed.teams.push({ hashed_team_id: teamHash, status: 'active' });
  const database = fakeDatabase(seed);
  const body = bundleWrite({ chatId: 'team-chat', teamHash, allowNew: false });
  assert.equal((await writeLegacyEmbed(database, body)).status, 'created');
  database.rows.team_memberships[0].status = 'inactive';
  await assert.rejects(writeLegacyEmbed(database, body),
    (error) => error instanceof ProtocolError && error.code === 'bundle_team_write_denied');
  database.rows.team_memberships[0].status = 'active';
  database.rows.chats[1].hashed_team_id = 'd'.repeat(64);
  await assert.rejects(writeLegacyEmbed(database, body),
    (error) => error instanceof ProtocolError && error.code === 'bundle_chat_scope_mismatch');
});

// contract-test: direct surface=rest_api assertions=projects.files.concurrent-chat-safety
test('bundle write binds a committed preflight and rejects missing chat after deletion', async () => {
  const seed = existingSeed();
  seed.chats.push({ id: 'preflight-chat', hashed_user_id: ACTOR, hashed_team_id: null,
    storage_state: 'hot' });
  seed.chat_turn_preflights = [{ id: 'preflight-1', hashed_user_id: ACTOR,
    chat_id: 'preflight-chat', user_message_id: 'message-1', state: 'PREPARED' }];
  const database = fakeDatabase(seed);
  const body = bundleWrite({ chatId: 'preflight-chat', preflightId: 'preflight-1', allowNew: false });
  assert.equal((await writeLegacyEmbed(database, body)).status, 'created');
  database.rows.chat_turn_preflights[0].state = 'ABANDONED';
  await assert.rejects(writeLegacyEmbed(database, body),
    (error) => error instanceof ProtocolError && error.code === 'bundle_preflight_mismatch');
  database.rows.chat_turn_preflights[0].state = 'PREPARED';
  database.rows.chat_turn_preflights[0].state = 'TERMINAL';
  assert.equal((await writeLegacyEmbed(database, body)).status, 'idempotent');
  database.rows.embeds = database.rows.embeds.filter((row) => row.embed_id !== body.embed_id);
  await assert.rejects(writeLegacyEmbed(database, body),
    (error) => error instanceof ProtocolError && error.code === 'bundle_preflight_finished');
  database.rows.chat_turn_preflights[0].state = 'PREPARED';
  database.rows.chats.pop();
  await assert.rejects(writeLegacyEmbed(database, { ...body,
    bundle_context: { ...body.bundle_context, allow_new_personal_chat: true },
  }), (error) => error instanceof ProtocolError && error.code === 'bundle_chat_scope_mismatch');
});

// contract-test: supporting surface=rest_api assertions=projects.files.hosted-ciphertext-commit,projects.files.no-server-decryption-authority
test('strict request validation admits ciphertext fields and rejects plaintext storage metadata', () => {
  assert.equal(testing.validateRequest(updateBody()).head.encrypted_content, 'cipher-head-v2');
  for (const forbidden of [
    { path: 'README.md' }, { plaintext: 'private file' }, { content_hash: 'd'.repeat(64) },
  ]) {
    assert.throws(
      () => testing.validateRequest({ ...updateBody(), ...forbidden }),
      (error) => error instanceof ProtocolError && error.code === 'invalid_request',
    );
  }
});

// contract-test: supporting surface=rest_api assertions=projects.files.hosted-ciphertext-commit,projects.files.no-server-decryption-authority
test('hosted create atomically stores encrypted head, v1 history, link, wrappers, and receipt', async () => {
  const seed = existingSeed();
  seed.project_items = [];
  seed.embeds = [];
  seed.embed_diffs = [];
  seed.projects[0].item_count = 0;
  const database = fakeDatabase(seed);

  const result = await commitEmbedRevision(database, createBody());

  assert.deepEqual(result, {
    status: 'committed', operation_id: 'create-1', embed_id: EMBED_ID,
    current_revision: 1, idempotent: false,
  });
  assert.equal(database.rows.embeds[0].encrypted_content, 'cipher-head-v1');
  assert.equal(database.rows.embeds[0].version_number, 1);
  assert.equal(database.rows.project_items[0].target_id_encrypted, 'cipher-target-id');
  assert.equal(database.rows.embed_diffs[0].encrypted_snapshot, 'cipher-snapshot-v1');
  assert.deepEqual(database.rows.embed_keys.map((row) => row.key_type).sort(), ['chat', 'project']);
  assert.equal(database.rows.embed_version_commits.length, 1);
  assert.equal(database.rows.projects[0].item_count, 1);
  for (const row of [
    database.rows.embeds[0], database.rows.project_items[0],
    ...database.rows.embed_diffs, ...database.rows.embed_version_commits,
  ]) {
    assert.equal('path' in row, false);
    assert.equal('content_hash' in row, false);
    assert.equal('plaintext' in row, false);
  }
});

// contract-test: supporting surface=rest_api assertions=projects.sandbox.write-back,projects.keys.sandbox-sealed-handover
test('sandbox-origin create stores only the Project key wrapper; ordinary creates still need both', async () => {
  const freshSeed = () => {
    const seed = existingSeed();
    seed.project_items = [];
    seed.embeds = [];
    seed.embed_diffs = [];
    seed.projects[0].item_count = 0;
    return seed;
  };
  const projectOnly = (overrides = {}) => {
    const body = createBody(overrides);
    body.create = { ...body.create, key_wrappers: [body.create.key_wrappers[0]] };
    return body;
  };

  const database = fakeDatabase(freshSeed());
  const result = await commitEmbedRevision(database, projectOnly({ origin: 'project_sandbox' }));
  assert.equal(result.status, 'committed');
  assert.deepEqual(database.rows.embed_keys.map((row) => row.key_type), ['project']);

  for (const [body, code] of [
    [projectOnly(), 'invalid_key_wrappers'],
    [projectOnly({ origin: 'other' }), 'invalid_origin'],
    [createBody({ origin: 'project_sandbox' }), 'invalid_key_wrappers'],
  ]) {
    const refused = fakeDatabase(freshSeed());
    await assert.rejects(commitEmbedRevision(refused, body), (error) => error.code === code);
    assert.equal(refused.rows.embeds.length, 0);
  }
});

// contract-test: supporting surface=rest_api assertions=projects.sandbox.write-back,projects.files.no-server-decryption-authority
test('sandbox video create atomically registers private ciphertext and replays without a duplicate', async () => {
  const seed = existingSeed();
  seed.project_items = [];
  seed.embeds = [];
  seed.embed_diffs = [];
  seed.projects[0].item_count = 0;
  const ownerId = 'c4e850ca-00f9-4bf1-84e3-7d7ac47b6db8';
  const digest = (value) => createHash('sha256').update(value).digest('hex');
  const operationId = '6bce5ff0-d275-4c79-9f22-fac2fd2b01a5';
  const body = createBody({ origin: 'project_sandbox', operation_id: operationId, actor_user_hash: digest(ownerId) });
  seed.projects[0].hashed_user_id = body.actor_user_hash;
  body.create.key_wrappers = [body.create.key_wrappers[0]];
  const objectKey = `project-outputs/${body.actor_user_hash}/${digest(body.project_id)}/${operationId}.enc`;
  body.sandbox_media = {
    user_id: ownerId, object_key: objectKey, base_url: 'https://nbg1.your-objectstorage.com/private',
    region: 'nbg1', size_bytes: 4096, ciphertext_sha256: 'a'.repeat(64),
  };
  const database = fakeDatabase(seed);
  const first = await commitEmbedRevision(database, body);
  const second = await commitEmbedRevision(database, body);
  assert.equal(first.status, 'committed');
  assert.equal(second.idempotent, true);
  assert.equal(database.rows.upload_files.length, 1);
  const [record] = database.rows.upload_files;
  assert.equal(record.embed_id, EMBED_ID);
  assert.equal(JSON.parse(record.files_metadata).original.s3_key, objectKey);
  assert.equal(record.aes_key, undefined);
  assert.equal(database.rows.embeds[0].encrypted_content, 'cipher-head-v1');
  assert.throws(() => testing.validateRequest({
    ...body, sandbox_media: { ...body.sandbox_media, object_key: 'another-owner/object.enc' },
  }), (error) => error.code === 'invalid_sandbox_media');
});

// contract-test: supporting surface=rest_api assertions=projects.files.commit-replay,projects.files.hosted-ciphertext-commit
test('a linked upload without a stored revision commits its first edit with intact initial history', async () => {
  const seed = existingSeed();
  seed.embeds[0].version_number = null;
  seed.embed_diffs = [];
  const database = fakeDatabase(seed);
  const body = updateBody({ origin: 'project_sandbox', history_rows: [
    { version_number: 1, encrypted_snapshot: 'cipher-snapshot-v1', created_at: 10 },
    ...updateBody().history_rows,
  ] });

  const result = await commitEmbedRevision(database, body);
  assert.equal(result.status, 'committed');
  assert.equal(result.current_revision, 2);
  assert.equal(database.rows.embeds[0].version_number, 2);
  assert.deepEqual(database.rows.embed_diffs.map((row) => row.version_number), [1, 2]);
  assert.equal((await commitEmbedRevision(database, body)).idempotent, true);
});

// contract-test: supporting surface=rest_api assertions=projects.files.commit-replay,projects.files.hosted-ciphertext-commit
test('same operation and ciphertext payload replays without a second write', async () => {
  const database = fakeDatabase(existingSeed());
  const first = await commitEmbedRevision(database, updateBody());
  const replay = await commitEmbedRevision(database, updateBody());

  assert.equal(first.idempotent, false);
  assert.equal(replay.idempotent, true);
  assert.equal(replay.current_revision, 2);
  assert.equal(database.rows.embed_diffs.length, 2);
  assert.equal(database.rows.embed_version_commits.length, 1);
  assert.equal(database.rows.embeds[0].version_number, 2);
});

// contract-test: direct surface=rest_api assertions=storage.versions.bounded-reconstruction
test('periodic client snapshot and patch publish atomically with the current revision', async () => {
  const database = fakeDatabase(existingSeed());
  const body = updateBody({ history_rows: [{
    version_number: 2, encrypted_snapshot: 'cipher-checkpoint-v2',
    encrypted_patch: 'cipher-patch-v2', created_at: 20,
  }] });
  const result = await commitEmbedRevision(database, body);
  assert.equal(result.current_revision, 2);
  assert.equal(database.rows.embed_diffs[1].has_snapshot, true);
  assert.equal(database.rows.embed_diffs[1].has_patch, true);
  assert.equal(database.rows.embed_diffs[1].encrypted_snapshot, 'cipher-checkpoint-v2');
});

// contract-test: direct surface=rest_api assertions=storage.versions.bounded-reconstruction
test('write-authorized checkpoint is version fenced, immutable and idempotent', async () => {
  const database = fakeDatabase(existingSeed());
  await commitEmbedRevision(database, updateBody());
  const body = {
    embed_id: EMBED_ID, version_number: 2, expected_revision: 2,
    encrypted_snapshot: 'cipher-checkpoint-v2', operation_id: 'snapshot-v2',
    actor_user_hash: ACTOR, project_id: PROJECT_ID,
  };
  database.rows.embed_diffs[1].archive_state = 'copied';
  database.rows.embed_diffs[1].archive_checksum = 'prior-checksum';
  database.rows.embed_diffs[1].archive_object_key = 'embed-versions/old.json';
  const first = await publishEmbedSnapshot(database, body);
  const replay = await publishEmbedSnapshot(database, body);
  assert.equal(first.idempotent, false);
  assert.equal(replay.idempotent, true);
  assert.equal(database.rows.embed_diffs[1].encrypted_snapshot, 'cipher-checkpoint-v2');
  assert.equal(database.rows.embed_diffs[1].archive_state, 'stale');
  assert.equal(database.rows.embed_diffs[1].archive_object_key, 'embed-versions/old.json');
  await assert.rejects(
    publishEmbedSnapshot(database, { ...body, encrypted_snapshot: 'changed' }),
    (error) => error instanceof ProtocolError && error.code === 'immutable_snapshot_mismatch',
  );
  database.rows.embeds[0].version_number = 3;
  assert.equal((await publishEmbedSnapshot(database, body)).idempotent, true);
  await assert.rejects(
    publishEmbedSnapshot(database, { ...body, operation_id: 'other' }),
    (error) => error instanceof ProtocolError && error.code === 'immutable_snapshot_mismatch',
  );
});

// contract-test: direct surface=rest_api assertions=storage.versions.bounded-reconstruction
test('archive locator publication rejects a client snapshot that raced object copy', async () => {
  const database = fakeDatabase(existingSeed());
  await commitEmbedRevision(database, updateBody());
  let row = database.rows.embed_diffs[1];
  const original = createHash('sha256').update(JSON.stringify({
    encrypted_patch: row.encrypted_patch, encrypted_snapshot: null, version_number: 2,
  })).digest('hex');
  await publishEmbedSnapshot(database, {
    embed_id: EMBED_ID, version_number: 2, expected_revision: 2,
    encrypted_snapshot: 'later-checkpoint', operation_id: 'snapshot-v2',
    actor_user_hash: ACTOR, project_id: PROJECT_ID,
  });
  row = database.rows.embed_diffs[1];
  const copy = {
    row_id: row.id, embed_id: EMBED_ID, version_number: 2,
    source_checksum: original, archive_object_key: 'embed-versions/key/old.json',
    archive_regions: ['eu-a', 'eu-b'],
  };
  Object.assign(row, { archive_pending_object_key: copy.archive_object_key,
    archive_pending_checksum: original, archive_copy_lease_until: Math.floor(Date.now() / 1000) + 300 });
  assert.equal((await finalizeEmbedArchiveCopy(database, copy)).status, 'stale');
  assert.equal(database.rows.embed_diffs[1].archive_object_key, undefined);
  row = database.rows.embed_diffs[1];
  const fresh = createHash('sha256').update(JSON.stringify({
    encrypted_patch: row.encrypted_patch, encrypted_snapshot: 'later-checkpoint', version_number: 2,
  })).digest('hex');
  Object.assign(row, { archive_pending_object_key: 'embed-versions/key/new.json',
    archive_pending_checksum: fresh, archive_copy_lease_until: Math.floor(Date.now() / 1000) + 300 });
  const indexed = await finalizeEmbedArchiveCopy(database, {
    ...copy, source_checksum: fresh, archive_object_key: 'embed-versions/key/new.json',
  });
  assert.equal(indexed.status, 'copied');
  assert.equal(database.rows.embed_diffs[1].archive_checksum, fresh);
});

function archivedVersionFixture() {
  const seed = existingSeed();
  seed.embeds[0].version_number = 100;
  const row = seed.embed_diffs[0];
  const checksum = createHash('sha256').update(JSON.stringify({
    encrypted_patch: null, encrypted_snapshot: row.encrypted_snapshot, version_number: 1,
  })).digest('hex');
  Object.assign(row, {
    archive_state: 'copied', archive_object_key: 'embed-versions/key/object.json',
    archive_checksum: checksum, archive_regions: ['eu-a', 'eu-b'],
    has_snapshot: true, has_patch: false, archive_copied_at: 1,
    archive_superseded_object_key: null,
  });
  const input = { row_id: row.id, embed_id: EMBED_ID, version_number: 1, source_checksum: checksum };
  return { seed, input };
}

// contract-test: direct surface=rest_api assertions=storage.versions.metadata-and-payload,storage.integrity.observable-reconcilable
test('archive prepare indexes proposed key before upload and refuses a deleting chat', async () => {
  const { seed, input } = archivedVersionFixture();
  Object.assign(seed.embed_diffs[0], { archive_state: null, archive_object_key: null,
    archive_checksum: null, archive_regions: null });
  const database = fakeDatabase(seed);
  const key = `embed-versions/${createHash('sha256').update(EMBED_ID).digest('hex')}/1/${input.source_checksum}.json`;
  const body = { ...input, archive_object_key: key };
  database.rows.chats[0].storage_state = 'deleting';
  await assert.rejects(prepareEmbedArchiveCopy(database, body),
    (error) => error instanceof ProtocolError && error.code === 'archive_chat_deleting');
  assert.equal(database.rows.embed_diffs[0].archive_pending_object_key, undefined);
  database.rows.chats[0].storage_state = 'hot';
  const prepared = await prepareEmbedArchiveCopy(database, body);
  assert.equal(prepared.status, 'preparing');
  assert.equal(database.rows.embed_diffs[0].archive_pending_object_key, key);
  assert.ok(database.rows.embed_diffs[0].archive_copy_lease_until > Math.floor(Date.now() / 1000));
  const copied = await finalizeEmbedArchiveCopy(database, { ...body, archive_regions: ['eu-a', 'eu-b'] });
  assert.equal(copied.status, 'copied');
  assert.equal(database.rows.embed_diffs[0].archive_pending_object_key, null);
});

// contract-test: direct surface=rest_api assertions=storage.integrity.observable-reconcilable
test('stale pending version key remains inventoried through writer grace', async () => {
  const { seed, input } = archivedVersionFixture();
  Object.assign(seed.embed_diffs[0], { archive_state: null, archive_object_key: null,
    archive_checksum: null, archive_regions: null });
  const database = fakeDatabase(seed);
  const key = `embed-versions/${createHash('sha256').update(EMBED_ID).digest('hex')}/1/${input.source_checksum}.json`;
  const body = { ...input, archive_object_key: key };
  await prepareEmbedArchiveCopy(database, body);
  database.rows.embed_diffs[0].encrypted_snapshot = 'changed-client-ciphertext';
  assert.equal((await finalizeEmbedArchiveCopy(database, { ...body, archive_regions: ['eu-a'] })).status, 'stale');
  assert.equal(database.rows.embed_diffs[0].archive_pending_object_key, key);
  await assert.rejects(retireEmbedArchiveCopy(database, {
    row_id: input.row_id, embed_id: EMBED_ID, version_number: 1, archive_object_key: key,
  }), (error) => error instanceof ProtocolError && error.code === 'archive_writer_may_still_upload');
  database.rows.embed_diffs[0].archive_copy_lease_until = 1;
  const retired = await retireEmbedArchiveCopy(database, {
    row_id: input.row_id, embed_id: EMBED_ID, version_number: 1, archive_object_key: key,
  });
  assert.equal(retired.status, 'retired');
  assert.equal(database.rows.embed_diffs[0].archive_pending_object_key, null);
});

// contract-test: direct surface=rest_api assertions=storage.versions.bounded-reconstruction
test('reader activation and first-cohort 24-hour rollback buffer gate version pruning', async () => {
  const { seed, input } = archivedVersionFixture();
  const database = fakeDatabase(seed);
  await assert.rejects(activateEmbedArchiveReader(database, input),
    (error) => error instanceof ProtocolError && error.code === 'version_archive_read_rollout_not_verified');
  Object.assign(database.rows.embed_version_archive_rollout[0], {
    read_enabled: true, compatibility_verified: true, reader_receipt: 'reviewed-reader',
    pruning_enabled: true, validation_receipt: 'reviewed-validation',
  });
  const activated = await activateEmbedArchiveReader(database, input);
  assert.equal(activated.status, 'reader_active');
  assert.equal(activated.source_copy_until - database.rows.embed_diffs[0].archive_reader_activated_at, 86400);
  await assert.rejects(pruneEmbedArchivePayload(database, input),
    (error) => error instanceof ProtocolError && error.code === 'version_archive_rollback_buffer_active');
  database.rows.embed_diffs[0].archive_source_copy_until = 1;
  database.pendingRecovery = true;
  await assert.rejects(pruneEmbedArchivePayload(database, input),
    (error) => error instanceof ProtocolError && error.code === 'canonical_recovery_acknowledgement_required');
  database.pendingRecovery = false;
  const pruned = await pruneEmbedArchivePayload(database, input);
  assert.equal(pruned.pruned_count, 1);
  assert.equal(database.rows.embed_diffs[0].encrypted_snapshot, null);
  assert.equal(database.rows.embed_diffs[0].has_snapshot, true);
  assert.equal((await pruneEmbedArchivePayload(database, input)).pruned_count, 0);
  database.rows.embed_diffs.push({
    ...structuredClone(database.rows.embed_diffs[0]), id: 'history-v2', version_number: 2,
    snapshot_operation_id: null, snapshot_digest: null,
  });
  await assert.rejects(publishEmbedSnapshot(database, {
    embed_id: EMBED_ID, version_number: 2, expected_revision: 100,
    encrypted_snapshot: 'late', operation_id: 'late', actor_user_hash: ACTOR,
    project_id: PROJECT_ID,
  }), (error) => error instanceof ProtocolError && error.code === 'snapshot_target_pruned');
});

// contract-test: direct surface=rest_api assertions=storage.versions.metadata-and-payload
test('verified regional expansion preserves active and pruned archive state', async () => {
  const { seed, input } = archivedVersionFixture();
  const database = fakeDatabase(seed);
  database.rows.embed_diffs[0].archive_state = 'reader_active';
  Object.assign(database.rows.embed_diffs[0], { archive_pending_object_key: 'embed-versions/key/object.json',
    archive_pending_checksum: input.source_checksum, archive_copy_lease_until: Math.floor(Date.now() / 1000) + 300 });
  await finalizeEmbedArchiveCopy(database, {
    ...input, archive_object_key: 'embed-versions/key/object.json',
    archive_regions: ['eu-a', 'eu-b', 'eu-c'],
  });
  assert.equal(database.rows.embed_diffs[0].archive_state, 'reader_active');
  assert.deepEqual(database.rows.embed_diffs[0].archive_regions, ['eu-a', 'eu-b', 'eu-c']);
  database.rows.embed_diffs[0].archive_state = 'pruned';
  database.rows.embed_diffs[0].encrypted_snapshot = null;
  Object.assign(database.rows.embed_diffs[0], { archive_pending_object_key: 'embed-versions/key/object.json',
    archive_pending_checksum: input.source_checksum, archive_copy_lease_until: Math.floor(Date.now() / 1000) + 300 });
  await finalizeEmbedArchiveCopy(database, {
    ...input, archive_object_key: 'embed-versions/key/object.json',
    archive_regions: ['eu-a', 'eu-b', 'eu-c', 'eu-d'],
  });
  assert.equal(database.rows.embed_diffs[0].archive_state, 'pruned');
  assert.deepEqual(database.rows.embed_diffs[0].archive_regions, ['eu-a', 'eu-b', 'eu-c', 'eu-d']);
});

// contract-test: direct surface=rest_api assertions=storage.versions.bounded-reconstruction
test('pruning rejects recent head, stale source and superseded archive locator', async () => {
  const { seed, input } = archivedVersionFixture();
  seed.embed_version_archive_rollout[0] = {
    id: 'agentic-storage-v2', read_enabled: true, pruning_enabled: true,
    compatibility_verified: true, reader_receipt: 'reader', validation_receipt: 'validation',
    initial_cohort: false, failure_code: null,
  };
  const database = fakeDatabase(seed);
  const row = database.rows.embed_diffs[0];
  Object.assign(row, { archive_state: 'reader_active', archive_reader_activated_at: 1,
    archive_source_copy_until: 1 });
  database.rows.embeds[0].version_number = 32;
  await assert.rejects(pruneEmbedArchivePayload(database, input),
    (error) => error instanceof ProtocolError && error.code === 'recent_version_protected');
  database.rows.embeds[0].version_number = 100;
  row.encrypted_snapshot = 'changed-ciphertext';
  await assert.rejects(pruneEmbedArchivePayload(database, input),
    (error) => error instanceof ProtocolError && error.code === 'archive_source_changed_or_unverified');
  row.encrypted_snapshot = 'cipher-snapshot-v1';
  row.archive_superseded_object_key = 'embed-versions/key/old.json';
  await assert.rejects(pruneEmbedArchivePayload(database, input),
    (error) => error instanceof ProtocolError && error.code === 'archive_source_changed_or_unverified');
});

// contract-test: direct surface=rest_api assertions=storage.versions.bounded-reconstruction
test('project viewer cannot publish a checkpoint', async () => {
  const seed = existingSeed();
  const teamHash = createHash('sha256').update('team-id').digest('hex');
  seed.projects[0].hashed_user_id = null;
  seed.projects[0].hashed_team_id = teamHash;
  seed.project_items[0].hashed_user_id = null;
  seed.project_items[0].hashed_team_id = teamHash;
  seed.team_memberships.push({ hashed_team_id: teamHash, hashed_user_id: ACTOR, status: 'active', role: 'viewer' });
  seed.teams.push({ hashed_team_id: teamHash, status: 'active' });
  const database = fakeDatabase(seed);
  await assert.rejects(
    publishEmbedSnapshot(database, {
      embed_id: EMBED_ID, version_number: 2, expected_revision: 2,
      encrypted_snapshot: 'cipher-checkpoint', operation_id: 'snapshot-v2',
      actor_user_hash: ACTOR, project_id: PROJECT_ID, team_id: 'team-id',
    }),
    (error) => error instanceof ProtocolError && error.code === 'project_access_denied',
  );
});

// contract-test: supporting surface=rest_api assertions=projects.files.commit-replay
test('same operation rejects a changed ciphertext payload', async () => {
  const database = fakeDatabase(existingSeed());
  await commitEmbedRevision(database, updateBody());
  await assert.rejects(
    commitEmbedRevision(database, updateBody({
      head: { encrypted_content: 'different-ciphertext', updated_at: 20 },
    })),
    (error) => error instanceof ProtocolError && error.code === 'operation_payload_mismatch',
  );
  assert.equal(database.rows.embed_diffs.length, 2);
  assert.equal(database.rows.embed_version_commits.length, 1);
});

// contract-test: supporting surface=rest_api assertions=projects.files.concurrent-chat-safety,projects.files.hosted-ciphertext-commit
test('two chats racing from one revision cannot both replace the encrypted head', async () => {
  const database = fakeDatabase(existingSeed());
  const [left, right] = await Promise.all([
    commitEmbedRevision(database, updateBody()),
    commitEmbedRevision(database, updateBody({
      operation_id: 'operation-2', chat_id: 'chat-b', proposal_digest: 'd'.repeat(64),
      head: { encrypted_content: 'cipher-head-from-chat-b', updated_at: 21 },
      history_rows: [{
        version_number: 2, encrypted_snapshot: null,
        encrypted_patch: 'cipher-patch-from-chat-b', created_at: 21,
      }],
    })),
  ]);

  assert.equal([left, right].filter((result) => result.status === 'committed').length, 1);
  assert.equal([left, right].filter((result) => result.status === 'conflict').length, 1);
  assert.equal(database.rows.embed_diffs.length, 2);
  assert.equal(database.rows.embed_version_commits.length, 1);
  assert.equal(database.rows.embeds[0].version_number, 2);
});

// contract-test: supporting surface=rest_api assertions=projects.files.concurrent-chat-safety,projects.files.hosted-ciphertext-commit
test('two creates for one deterministic opaque target produce one file', async () => {
  const seed = existingSeed();
  seed.project_items = [];
  seed.embeds = [];
  seed.embed_diffs = [];
  seed.projects[0].item_count = 0;
  const database = fakeDatabase(seed);
  const [left, right] = await Promise.all([
    commitEmbedRevision(database, createBody()),
    commitEmbedRevision(database, createBody({
      operation_id: 'create-2', chat_id: 'chat-b', proposal_digest: 'd'.repeat(64),
    })),
  ]);

  assert.equal([left, right].filter((result) => result.status === 'committed').length, 1);
  assert.equal([left, right].filter((result) => result.status === 'conflict').length, 1);
  assert.equal(database.rows.embeds.length, 1);
  assert.equal(database.rows.project_items.length, 1);
  assert.equal(database.rows.embed_diffs.length, 1);
  assert.equal(database.rows.embed_keys.length, 2);
});

// contract-test: supporting surface=rest_api assertions=projects.files.hosted-ciphertext-commit,projects.access.explicit-context
test('Team Project commit requires an active writer role and exact Team item scope', async () => {
  const teamId = 'team-1';
  const teamHash = createHash('sha256').update(teamId).digest('hex');
  const seed = existingSeed();
  seed.projects[0].hashed_user_id = null;
  seed.projects[0].hashed_team_id = teamHash;
  seed.project_items[0].hashed_user_id = null;
  seed.project_items[0].hashed_team_id = teamHash;
  seed.embeds[0].hashed_user_id = 'f'.repeat(64);
  seed.embed_diffs[0].hashed_user_id = 'f'.repeat(64);
  seed.teams = [{ id: 'team-row', hashed_team_id: teamHash, status: 'active' }];
  seed.team_memberships = [{
    id: 'membership-row', hashed_team_id: teamHash, hashed_user_id: ACTOR,
    status: 'active', role: 'viewer',
  }];
  const denied = fakeDatabase(seed);
  await assert.rejects(
    commitEmbedRevision(denied, updateBody({ team_id: teamId })),
    (error) => error instanceof ProtocolError && error.code === 'project_access_denied',
  );
  assert.equal(denied.rows.embeds[0].version_number, 1);
  assert.equal(denied.rows.embed_version_commits.length, 0);

  seed.team_memberships[0].role = 'member';
  const allowed = fakeDatabase(seed);
  const result = await commitEmbedRevision(allowed, updateBody({ team_id: teamId }));
  assert.equal(result.status, 'committed');
  assert.equal(allowed.rows.embeds[0].version_number, 2);
});

// contract-test: supporting surface=rest_api assertions=projects.files.hosted-ciphertext-commit,projects.access.explicit-context
test('commit cannot target an embed that is not an item in the authorized Project', async () => {
  const seed = existingSeed();
  seed.project_items = [];
  const database = fakeDatabase(seed);

  await assert.rejects(
    commitEmbedRevision(database, updateBody()),
    (error) => error instanceof ProtocolError && error.code === 'project_item_access_denied',
  );
  assert.equal(database.rows.embeds[0].version_number, 1);
  assert.equal(database.rows.embed_diffs.length, 1);
  assert.equal(database.rows.embed_version_commits.length, 0);
});

function chatDiagramFixture({ team = false } = {}) {
  const seed = existingSeed();
  const id = 'chat-diagram-1';
  const chatId = 'diagram-chat';
  const hash = (value) => createHash('sha256').update(value).digest('hex');
  const teamHash = team ? hash('team-a') : null;
  seed.project_items = [];
  seed.chats = [{ id: chatId, hashed_user_id: ACTOR, hashed_team_id: teamHash, storage_state: 'hot' }];
  seed.embeds = [{
    id: 'diagram-row', embed_id: id, hashed_user_id: ACTOR,
    hashed_chat_id: hash(chatId), hashed_team_id: teamHash,
    app_id: 'diagrams', skill_id: 'html', workspace_origin: 'chat',
    encryption_mode: 'client', content_hash: '1'.repeat(64),
    encrypted_content: 'encrypted-v1', version_number: 1,
  }];
  seed.embed_diffs = [{ id: 'diagram-v1', embed_id: id, hashed_user_id: ACTOR,
    version_number: 1, encrypted_snapshot: 'encrypted-snapshot-v1',
    encrypted_patch: null, created_at: 10 }];
  seed.chat_diagram_revision_commits = [];
  if (team) {
    seed.teams = [{ hashed_team_id: teamHash, status: 'active' }];
    seed.team_memberships = [{ hashed_team_id: teamHash, hashed_user_id: ACTOR,
      status: 'active', role: 'member' }];
  }
  const body = {
    operation_id: 'diagram-op-1', embed_id: id, chat_id: chatId,
    ...(team ? { team_id: 'team-a' } : {}),
    expected_revision: 1, expected_content_hash: '1'.repeat(64),
    head: { encrypted_content: 'encrypted-v2', content_hash: '2'.repeat(64),
      status: 'finished', updated_at: 20 },
    history_rows: [{ version_number: 2, encrypted_patch: 'encrypted-patch-v2', created_at: 20 }],
    actor_user_hash: ACTOR,
  };
  return { seed, body };
}

// contract-test: direct surface=rest_api assertions=chats.persistence.client-encrypted,chats.message.identity-idempotent
test('concurrent initial history writes share the edit lock and preserve one immutable winner', async () => {
  const { seed, body } = chatDiagramFixture();
  seed.embed_diffs = [];
  const db = fakeDatabase(seed);
  const input = { embed_id: body.embed_id, actor_user_hash: ACTOR, row: {
    version_number: 1, encrypted_snapshot: 'first-ciphertext', encrypted_patch: null, created_at: 10,
  } };
  const result = await Promise.allSettled([
    writeLegacyEmbedDiff(db, input),
    writeLegacyEmbedDiff(db, { ...input, row: { ...input.row, encrypted_snapshot: 'other-nonce' } }),
  ]);
  assert.equal(result.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(result.find((r) => r.status === 'rejected').reason.code, 'immutable_version_mismatch');
  assert.equal(db.rows.embed_diffs.length, 1);
  assert.equal(db.rows.embed_diffs[0].encrypted_snapshot, 'first-ciphertext');
  assert.equal((await writeLegacyEmbedDiff(db, input)).idempotent, true);
  assert.equal(db.locks.filter((key) => key === `embed:${body.embed_id}`).length, 3);
});

// contract-test: direct surface=rest_api assertions=chats.persistence.client-encrypted,storage.versions.bounded-reconstruction
test('initial history and a concurrent diagram edit remain one complete two-version chain', async () => {
  const { seed, body } = chatDiagramFixture();
  seed.embed_diffs = [];
  const db = fakeDatabase(seed);
  await Promise.all([
    writeLegacyEmbedDiff(db, { embed_id: body.embed_id, actor_user_hash: ACTOR, row: {
      version_number: 1, encrypted_snapshot: 'encrypted-snapshot-v1', encrypted_patch: null, created_at: 10,
    } }),
    commitChatDiagramRevision(db, body),
  ]);
  assert.deepEqual(db.rows.embed_diffs.map((row) => row.version_number), [1, 2]);
  assert.equal(db.rows.embeds[0].version_number, 2);
  assert.equal(db.locks.filter((key) => key === `embed:${body.embed_id}`).length, 2);
});

// contract-test: direct surface=rest_api assertions=chats.persistence.client-encrypted
test('chat diagram legacy writer finalizes a processing v1 but cannot rewrite a finished head', async () => {
  const { seed, body } = chatDiagramFixture();
  seed.embeds[0].status = 'processing';
  const db = fakeDatabase(seed);
  const payload = {
    embed_id: body.embed_id, hashed_user_id: ACTOR,
    app_id: 'diagrams', skill_id: 'html', workspace_origin: 'chat',
    root_embed_id: body.embed_id, encrypted_content: 'encrypted-final-v1',
    status: 'finished', version_number: 1,
  };
  assert.equal((await writeLegacyEmbed(db, {
    embed_id: body.embed_id, actor_user_hash: ACTOR, payload,
  })).status, 'updated');
  assert.equal(db.rows.embeds[0].encrypted_content, 'encrypted-final-v1');
  await assert.rejects(writeLegacyEmbed(db, {
    embed_id: body.embed_id, actor_user_hash: ACTOR,
    payload: { ...payload, encrypted_content: 'legacy-overwrite' },
  }), (error) => error instanceof ProtocolError && error.code === 'chat_diagram_revision_required');
  assert.equal(db.rows.embeds[0].encrypted_content, 'encrypted-final-v1');

  const committed = await commitChatDiagramRevision(db, body);
  assert.equal(committed.status, 'committed');
  await assert.rejects(writeLegacyEmbed(db, {
    embed_id: body.embed_id, actor_user_hash: ACTOR, payload,
  }), (error) => error instanceof ProtocolError && error.code === 'chat_diagram_revision_required');
  assert.equal(db.rows.embeds[0].encrypted_content, 'encrypted-v2');
});

// contract-test: direct surface=rest_api assertions=chats.persistence.client-encrypted,chats.message.identity-idempotent
 test('chat diagram revision commits head, history, and retry receipt atomically', async () => {
  const { seed, body } = chatDiagramFixture();
  const db = fakeDatabase(seed);
  const first = await commitChatDiagramRevision(db, body);
  assert.equal(first.status, 'committed');
  assert.equal(first.current_revision, 2);
  assert.equal(db.rows.embeds[0].encrypted_content, 'encrypted-v2');
  assert.equal(db.rows.embeds[0].content_hash, '2'.repeat(64));
  assert.equal(db.rows.embed_diffs.length, 2);
  const replay = await commitChatDiagramRevision(db, body);
  assert.equal(replay.idempotent, true);
  assert.equal(db.rows.embed_diffs.length, 2);
  assert.equal(db.rows.chat_diagram_revision_commits.length, 1);
  await assert.rejects(commitChatDiagramRevision(db, {
    ...body, head: { ...body.head, encrypted_content: 'changed-retry' },
  }), (error) => error.code === 'operation_payload_mismatch');
});

// contract-test: direct surface=rest_api assertions=chats.persistence.client-encrypted,chats.message.identity-idempotent
 test('chat diagram revision rejects cross-chat, unauthorized, and Project-linked writes', async () => {
  const { seed, body } = chatDiagramFixture();
  const db = fakeDatabase(seed);
  for (const changed of [
    { ...body, chat_id: 'other-chat' },
    { ...body, actor_user_hash: 'f'.repeat(64) },
    { ...body, team_id: 'team-a' },
  ]) {
    await assert.rejects(commitChatDiagramRevision(db, changed),
      (error) => error instanceof ProtocolError && error.status === 403);
  }
  db.rows.project_items.push({ target_id_hash: createHash('sha256').update(body.embed_id).digest('hex'),
    item_type: 'embed' });
  await assert.rejects(commitChatDiagramRevision(db, body),
    (error) => error.code === 'project_context_required');
  assert.equal(db.rows.embeds[0].encrypted_content, 'encrypted-v1');
  assert.equal(db.rows.embed_diffs.length, 1);
});

// contract-test: direct surface=rest_api assertions=chats.persistence.client-encrypted,chats.message.identity-idempotent
 test('chat diagram revision enforces revision and source-hash CAS with no mutation', async () => {
  const { seed, body } = chatDiagramFixture();
  const db = fakeDatabase(seed);
  const stale = await commitChatDiagramRevision(db, { ...body, expected_content_hash: '0'.repeat(64) });
  assert.equal(stale.status, 'conflict');
  assert.equal(stale.current_content_hash, '1'.repeat(64));
  assert.equal(db.rows.embeds[0].encrypted_content, 'encrypted-v1');
  assert.equal(db.rows.embed_diffs.length, 1);
  assert.equal(db.rows.chat_diagram_revision_commits.length, 0);
});

// contract-test: direct surface=rest_api assertions=chats.persistence.client-encrypted,chats.message.identity-idempotent
 test('chat diagram revision checks Team membership and rolls back incomplete history', async () => {
  const { seed, body } = chatDiagramFixture({ team: true });
  const db = fakeDatabase(seed);
  db.rows.team_memberships = [];
  await assert.rejects(commitChatDiagramRevision(db, body), (error) => error.code === 'chat_access_denied');
  db.rows.team_memberships = seed.team_memberships;
  db.rows.embed_diffs = [];
  await assert.rejects(commitChatDiagramRevision(db, body), (error) => error.code === 'incomplete_history');
  assert.equal(db.rows.embeds[0].encrypted_content, 'encrypted-v1');
  assert.equal(db.rows.embed_diffs.length, 0);
  assert.equal(db.rows.chat_diagram_revision_commits.length, 0);
});

// contract-test: direct surface=rest_api assertions=chats.persistence.client-encrypted,chats.message.identity-idempotent
 test('chat diagram first edit supplies v1 only when the imported embed lacks it', async () => {
  const { seed, body } = chatDiagramFixture();
  seed.embed_diffs = [];
  const db = fakeDatabase(seed);
  const result = await commitChatDiagramRevision(db, {
    ...body,
    history_rows: [
      { version_number: 1, encrypted_snapshot: 'encrypted-original-source', created_at: 10 },
      ...body.history_rows,
    ],
  });
  assert.equal(result.status, 'committed');
  assert.equal(db.rows.embed_diffs.length, 2);
  assert.equal(db.rows.embed_diffs[0].encrypted_snapshot, 'encrypted-original-source');
});

// contract-test: direct surface=rest_api assertions=chats.persistence.client-encrypted,chats.message.identity-idempotent,slides.editor.save-checked-version
for (const [appId, skillId] of [['slides', 'deck'], ['sheets', 'sheet']]) {
  test(`user revision commit advances an assistant-created ${appId}/${skillId} head from v1 to v2`, async () => {
    const { seed, body } = chatDiagramFixture();
    Object.assign(seed.embeds[0], { app_id: appId, skill_id: skillId });
    const db = fakeDatabase(seed);
    const result = await commitChatDiagramRevision(db, body);
    assert.equal(result.status, 'committed');
    assert.equal(result.current_revision, 2);
    assert.equal(result.current_content_hash, '2'.repeat(64));
    assert.equal(db.rows.embeds[0].version_number, 2);
    assert.equal(db.rows.embeds[0].encrypted_content, 'encrypted-v2');
    assert.deepEqual(db.rows.embed_diffs.map((row) => row.version_number), [1, 2]);
    assert.equal(db.rows.chat_diagram_revision_commits.length, 1);
  });
}

// contract-test: direct surface=rest_api assertions=chats.persistence.client-encrypted,chats.message.identity-idempotent,slides.editor.save-checked-version
test('user revision commit refuses a stale deck edit without overwriting the head', async () => {
  const { seed, body } = chatDiagramFixture();
  Object.assign(seed.embeds[0], { app_id: 'slides', skill_id: 'deck' });
  const db = fakeDatabase(seed);
  const stale = await commitChatDiagramRevision(db, { ...body, expected_content_hash: '0'.repeat(64) });
  assert.equal(stale.status, 'conflict');
  assert.equal(stale.current_revision, 1);
  assert.equal(stale.current_content_hash, '1'.repeat(64));
  assert.equal(db.rows.embeds[0].encrypted_content, 'encrypted-v1');
  assert.equal(db.rows.embeds[0].version_number, 1);
  assert.equal(db.rows.embed_diffs.length, 1);
  assert.equal(db.rows.chat_diagram_revision_commits.length, 0);
});

// contract-test: direct surface=rest_api assertions=chats.persistence.client-encrypted
test('user revision commit refuses embed types outside the allowlist', async () => {
  for (const [appId, skillId] of [['diagrams', 'mermaid'], ['code', 'code'], ['docs', 'document'], ['slides', 'html']]) {
    const { seed, body } = chatDiagramFixture();
    Object.assign(seed.embeds[0], { app_id: appId, skill_id: skillId });
    const db = fakeDatabase(seed);
    await assert.rejects(commitChatDiagramRevision(db, body),
      (error) => error instanceof ProtocolError && error.status === 403 && error.code === 'diagram_access_denied');
    assert.equal(db.rows.embeds[0].encrypted_content, 'encrypted-v1');
    assert.equal(db.rows.embed_diffs.length, 1);
    assert.equal(db.rows.chat_diagram_revision_commits.length, 0);
  }
});

// contract-test: supporting surface=rest_api assertions=apps.library.embeds-account-paginated,chats.persistence.client-encrypted
for (const [appId, skillId] of [['reminder', 'set-reminder'], ['workflows', 'create-or-modify'], ['travel', 'search_connections']]) {
  test(`registered ${appId}/${skillId} persists and updates ciphertext atomically`, async () => {
    const database = fakeDatabase(existingSeed());
    const embedId = 'hyphen-catalog';
    const payload = { embed_id: embedId, hashed_user_id: ACTOR, encrypted_content: 'cipher-first',
      app_id: appId, skill_id: skillId, root_embed_id: embedId, workspace_origin: 'chat' };
    const body = { embed_id: embedId, actor_user_hash: ACTOR, payload };
    assert.equal((await writeLegacyEmbed(database, body)).status, 'created');
    assert.equal((await writeLegacyEmbed(database, { ...body,
      payload: { ...payload, encrypted_content: 'cipher-second' } })).status, 'updated');
    assert.equal(database.rows.embeds.at(-1).skill_id, skillId);
    assert.equal(database.rows.embeds.at(-1).encrypted_content, 'cipher-second');
    for (const change of [{ skill_id: 'set.reminder' }, { skill_id: 'set/reminder' },
      { skill_id: 'set reminder' }, { skill_id: 'Set-reminder' }, { skill_id: 's'.repeat(65) },
      { app_id: 're-minder' }, { hashed_team_id: 'invalid-hash' }]) {
      await assert.rejects(writeLegacyEmbed(database, { ...body, payload: { ...payload, ...change } }),
        error => error instanceof ProtocolError);
      assert.equal(database.rows.embeds.at(-1).encrypted_content, 'cipher-second');
    }
    await assert.rejects(writeLegacyEmbed(database, { ...body, actor_user_hash: 'f'.repeat(64) }),
      error => error instanceof ProtocolError && error.status === 403);
    assert.equal(database.rows.embeds.at(-1).encrypted_content, 'cipher-second');
  });
}

// contract-test: direct surface=rest_api assertions=storage.background.complete-sealed-recovery,projects.files.concurrent-chat-safety
test('ordinary metadata updates without a version preserve a v2 head while explicit v1 downgrade rejects', async () => {
  const { seed, body } = metadataEnrichmentFixture();
  seed.embeds[0].version_number = 2;
  seed.chat_recovery_outputs[0].output_version = 2;
  const database = fakeDatabase(seed);
  const metadata = { embed_id: body.embed_id, actor_user_hash: ACTOR, payload: {
    embed_id: body.embed_id, hashed_user_id: ACTOR, hashed_task_id: body.payload.hashed_task_id,
    app_id: 'web', skill_id: 'search', root_embed_id: body.embed_id,
  } };
  assert.equal((await writeLegacyEmbed(database, metadata)).status, 'updated');
  const expected = structuredClone(seed);
  expected.embeds[0].hashed_task_id = body.payload.hashed_task_id;
  expected.embeds[0].hashed_embed_id = createHash('sha256').update(body.embed_id).digest('hex');
  assert.deepEqual(database.rows, expected);
  await assert.rejects(writeLegacyEmbed(database, { ...metadata, payload: {
    ...metadata.payload, version_number: 1,
  } }), (error) => error.code === 'acknowledged_embed_revision_immutable');
  assert.deepEqual(database.rows, expected);
});

// contract-test: direct surface=rest_api assertions=storage.background.complete-sealed-recovery,teams.chat.encrypted-until-invoked
test('Team metadata enrichment accepts the CLI partial scope payload and rejects revoked scope or actor changes', async () => {
  for (const mutation of ['none', 'revoked', 'team', 'actor']) {
    const { seed, body } = metadataEnrichmentFixture();
    const teamHash = 'b'.repeat(64);
    Object.assign(seed.embeds[0], { hashed_team_id: teamHash, app_id: null, skill_id: null,
      workspace_origin: null, root_embed_id: null });
    seed.chats[0].hashed_team_id = teamHash;
    seed.teams = [{ hashed_team_id: teamHash, status: 'active' }];
    seed.team_memberships = [{ hashed_team_id: teamHash, hashed_user_id: ACTOR,
      status: mutation === 'revoked' ? 'inactive' : 'active', role: 'member' }];
    const request = { ...body, actor_user_hash: mutation === 'actor' ? 'c'.repeat(64) : ACTOR,
      payload: { embed_id: body.embed_id, hashed_user_id: ACTOR,
        hashed_chat_id: seed.embeds[0].hashed_chat_id, hashed_message_id: seed.embeds[0].hashed_message_id,
        hashed_team_id: mutation === 'team' ? 'c'.repeat(64) : teamHash,
        parent_embed_id: null, hashed_task_id: body.payload.hashed_task_id } };
    const database = fakeDatabase(seed);
    if (mutation === 'none') {
      assert.equal((await writeLegacyEmbed(database, request)).status, 'enriched');
      const expected = structuredClone(seed);
      expected.embeds[0].hashed_task_id = request.payload.hashed_task_id;
      assert.deepEqual(database.rows, expected);
    } else {
      await assert.rejects(writeLegacyEmbed(database, request), (error) => error instanceof ProtocolError);
      assert.deepEqual(database.rows, seed);
    }
  }
});

// contract-test: direct surface=rest_api assertions=storage.background.complete-sealed-recovery
test('acknowledged legacy heads reject explicit ciphertext clearing and encrypted type mutation', async () => {
  for (const change of [{ encrypted_content: null }, { encrypted_content: '' },
    { encrypted_content: false }, { encrypted_content: 7 }, { encrypted_content: {} },
    { encrypted_type: null }, { encrypted_type: '' }, { encrypted_type: 'changed-type' },
    { encrypted_type: false }]) {
    const { seed, body } = metadataEnrichmentFixture();
    const database = fakeDatabase(seed);
    const request = { embed_id: body.embed_id, actor_user_hash: ACTOR, payload: {
      embed_id: body.embed_id, hashed_user_id: ACTOR, app_id: 'web', skill_id: 'search',
      root_embed_id: body.embed_id, ...change,
    } };
    await assert.rejects(writeLegacyEmbed(database, request),
      (error) => error.code === 'acknowledged_embed_revision_immutable');
    assert.deepEqual(database.rows, seed);
  }
  const { seed, body } = metadataEnrichmentFixture();
  const database = fakeDatabase(seed);
  assert.equal((await writeLegacyEmbed(database, { embed_id: body.embed_id,
    actor_user_hash: ACTOR, payload: { embed_id: body.embed_id, hashed_user_id: ACTOR,
      app_id: 'web', skill_id: 'search', root_embed_id: body.embed_id,
      encrypted_type: seed.embeds[0].encrypted_type,
    } })).status, 'updated');
  seed.embeds[0].hashed_embed_id = createHash('sha256').update(body.embed_id).digest('hex');
  assert.deepEqual(database.rows, seed);
});


function legacyKeySeed() {
  const body = bundleWrite({ chatId: 'chat-a', allowNew: false });
  const seed = existingSeed();
  seed.embeds.push({ id: 'legacy-key-head', ...body.payload,
    hashed_embed_id: bundleHash(body.embed_id) });
  return { seed, body, key: { embed_id: body.embed_id, actor_user_hash: ACTOR,
    wrapper: body.bundle_context.key_wrappers[1] } };
}

// contract-test: direct surface=rest_api assertions=projects.files.concurrent-chat-safety
test('serialized legacy wrapper creates and bundle retries share one canonical identity', async () => {
  const { seed, body, key } = legacyKeySeed();
  const database = fakeDatabase(seed);
  await Promise.all([writeLegacyEmbedKey(database, key), writeLegacyEmbedKey(database, key),
    writeLegacyEmbed(database, body)]);
  assert.equal(database.rows.embed_keys.filter(row => row.key_type === 'chat').length, 1);
  assert.equal(database.rows.embed_keys.filter(row => row.key_type === 'master').length, 1);
  assert.deepEqual(database.locks, [`embed:${body.embed_id}`, `embed:${body.embed_id}`,
    `account-recovery:${ACTOR}`, `embed:${body.embed_id}`]);
});

// contract-test: direct surface=rest_api assertions=projects.files.hosted-ciphertext-commit
test('legacy wrapper ambiguity preserves all ciphertext and rejects rather than choosing a row', async () => {
  const { seed, key } = legacyKeySeed();
  seed.embed_keys = [{ id: 'first', ...key.wrapper }, { id: 'second', ...key.wrapper,
    encrypted_embed_key: 'conflicting-key' }];
  const database = fakeDatabase(seed), before = structuredClone(database.rows);
  await assert.rejects(writeLegacyEmbedKey(database, key), error => error.code === 'embed_key_ambiguous');
  assert.deepEqual(database.rows, before);
});

// contract-test: direct surface=rest_api assertions=projects.files.hosted-ciphertext-commit
test('legacy wrapper transaction rechecks canonical owner, Project links, and active chat authorization', async () => {
  for (const mutation of ['owner', 'project', 'chat-owner', 'deleting']) {
    const { seed, key } = legacyKeySeed();
    if (mutation === 'owner') seed.embeds.at(-1).hashed_user_id = 'f'.repeat(64);
    if (mutation === 'project') seed.project_items.push({ item_type: 'embed', target_id_hash: key.wrapper.hashed_embed_id });
    if (mutation === 'chat-owner') seed.chats[0].hashed_user_id = 'f'.repeat(64);
    if (mutation === 'deleting') seed.chats[0].storage_state = 'deleting';
    const database = fakeDatabase(seed), before = structuredClone(database.rows);
    await assert.rejects(writeLegacyEmbedKey(database, key), error => error instanceof ProtocolError);
    assert.deepEqual(database.rows, before);
  }
});

// contract-test: direct surface=rest_api assertions=chats.persistence.client-encrypted
test('recovery bundle correlates the pending output and rolls back before changing any ciphertext', async () => {
  const { seed, body } = legacyKeySeed();
  body.bundle_context.recovery_record_id = 'recovery-output-1';
  body.payload.version_number = 1;
  seed.embeds.at(-1).version_number = 1;
  seed.chat_recovery_outputs = [{ id: 'recovery-output-1', hashed_user_id: ACTOR,
    subject_id: body.embed_id, root_chat_id: 'chat-a', target_chat_id: 'chat-a', output_kind: 'embed',
    output_version: 1, state: 'PENDING', root_hashed_team_id: null }];
  const database = fakeDatabase(seed);
  await writeLegacyEmbed(database, body);
  const saved = structuredClone(database.rows);
  database.rows.chat_recovery_outputs[0].subject_id = 'foreign-embed';
  const before = structuredClone(database.rows);
  await assert.rejects(writeLegacyEmbed(database, body), error => error.code === 'recovery_bundle_scope_mismatch');
  assert.deepEqual(database.rows, before);
  assert.equal(saved.embed_keys.length, 2);
});

// contract-test: supporting surface=rest_api assertions=storage.background.complete-sealed-recovery,chats.persistence.client-encrypted
test('recovery root revocation or deletion preserves head and wrappers without publishing', async () => {
  for (const change of ['missing', 'deleting', 'owner', 'team']) {
    const { seed, body } = legacyKeySeed();
    seed.embeds.pop();
    seed.chats.push({ id: 'recovery-root', hashed_user_id: ACTOR, hashed_team_id: null, storage_state: 'hot' });
    body.bundle_context.recovery_record_id = 'root-output';
    seed.chat_recovery_outputs = [{ id: 'root-output', hashed_user_id: ACTOR,
      subject_id: body.embed_id, root_chat_id: 'recovery-root', target_chat_id: 'chat-a',
      output_kind: 'embed', output_version: 1, state: 'PENDING', root_hashed_team_id: null }];
    if (change === 'missing') seed.chats.pop();
    if (change === 'deleting') seed.chats.at(-1).storage_state = 'deleting';
    if (change === 'owner') seed.chats.at(-1).hashed_user_id = 'f'.repeat(64);
    if (change === 'team') seed.chats.at(-1).hashed_team_id = 'f'.repeat(64);
    const database = fakeDatabase(seed), before = structuredClone(database.rows);
    await assert.rejects(writeLegacyEmbed(database, body), error => error instanceof ProtocolError);
    assert.deepEqual(database.rows, before);
  }
});

// contract-test: direct surface=rest_api assertions=chats.persistence.client-encrypted
test('ambiguous existing wrappers roll back a recovery bundle head creation without deleting data', async () => {
  const { seed, body } = legacyKeySeed();
  seed.embeds.pop();
  seed.embed_keys = ['first', 'second'].map(id => ({ id, ...body.bundle_context.key_wrappers[0] }));
  const database = fakeDatabase(seed), before = structuredClone(database.rows);
  await assert.rejects(writeLegacyEmbed(database, body), error => error.code === 'bundle_wrapper_ambiguous');
  assert.deepEqual(database.rows, before);
});


function directLegacySeed() {
  const state = legacyKeySeed(), peer = 'b'.repeat(64), team = 'c'.repeat(64);
  Object.assign(state.seed.chats[0], { hashed_team_id: team, chat_visibility: 'direct',
    encrypted_chat_key: null, participant_user_hashes: [ACTOR, peer],
    participant_key_envelopes: Object.fromEntries([ACTOR, peer].map(hash => [hash,
      { key_id: 'key-1', encrypted_chat_key: 'OMDM1.' + 'x'.repeat(16) }])) });
  state.seed.team_memberships = [{ hashed_team_id: team, hashed_user_id: ACTOR,
    status: 'active', role: 'viewer' }];
  state.seed.teams = [{ hashed_team_id: team, status: 'active' }];
  state.body.bundle_context.hashed_team_id = team;
  return state;
}

// contract-test: direct surface=rest_api assertions=chats.persistence.client-encrypted
test('direct participant viewers retain wrapper and atomic bundle writes; outsiders and revoked members cannot write', async () => {
  for (const mode of ['wrapper', 'bundle']) {
    const { seed, body, key } = directLegacySeed();
    const database = fakeDatabase(seed);
    const write = () => mode === 'wrapper' ? writeLegacyEmbedKey(database, key) : writeLegacyEmbed(database, body);
    await write();
    database.rows.team_memberships[0].status = 'removed';
    const before = structuredClone(database.rows);
    await assert.rejects(write(), error => error instanceof ProtocolError);
    assert.deepEqual(database.rows, before);
  }
  const { seed, key } = directLegacySeed();
  seed.chats[0].participant_user_hashes[0] = 'd'.repeat(64);
  const database = fakeDatabase(seed), before = structuredClone(database.rows);
  await assert.rejects(writeLegacyEmbedKey(database, key), error => error.code === 'chat_not_found');
  assert.deepEqual(database.rows, before);
});

// contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted
test('Team master wrapper writes recheck current source membership without changing Personal cross-chat keys', async () => {
  const { seed, body, key } = directLegacySeed();
  seed.embeds.at(-1).hashed_team_id = seed.chats[0].hashed_team_id;
  key.wrapper = body.bundle_context.key_wrappers[0];
  const database = fakeDatabase(seed);
  await writeLegacyEmbedKey(database, key);
  database.rows.team_memberships[0].status = 'removed';
  const before = structuredClone(database.rows);
  await assert.rejects(writeLegacyEmbedKey(database, key), error => error instanceof ProtocolError);
  assert.deepEqual(database.rows, before);
});

// contract-test: direct surface=rest_api assertions=chats.persistence.client-encrypted,storage.background.complete-sealed-recovery
test('canonical precondition serializes concurrent same-version ciphertext writers and permits exact replay', async () => {
  const { seed, hash } = metadataEnrichmentFixture();
  seed.chat_recovery_outputs = [];
  seed.embeds[0].version_number = null; // Real legacy v1, never migrated by reads.
  const database = fakeDatabase(seed);
  const head = seed.embeds[0];
  const payload = { ...head, encrypted_content: 'writer-one' };
  delete payload.id;
  const body = { embed_id: head.embed_id, actor_user_hash: ACTOR, payload,
    canonical_precondition: { version: 1, ciphertext_sha256: hash(head.encrypted_content) } };
  const raced = await Promise.allSettled([
    writeLegacyEmbed(database, body),
    writeLegacyEmbed(database, { ...body, payload: { ...payload, encrypted_content: 'writer-two' } }),
  ]);
  assert.equal(raced.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(raced[1].reason.code, 'canonical_precondition_mismatch');
  assert.equal(database.rows.embeds[0].encrypted_content, 'writer-one');
  assert.equal(database.rows.embeds[0].version_number, null);
  const beforeReplay = structuredClone(database.rows);
  assert.equal((await writeLegacyEmbed(database, body)).status, 'idempotent');
  assert.deepEqual(database.rows, beforeReplay);
  await assert.rejects(writeLegacyEmbed(database, { ...body,
    payload: { ...payload, updated_at: head.updated_at + 1 } }),
  (error) => error.status === 409 && error.code === 'canonical_precondition_mismatch');
  assert.deepEqual(database.rows, beforeReplay);
});

// contract-test: direct surface=rest_api assertions=chats.persistence.client-encrypted,storage.background.complete-sealed-recovery
test('absence precondition creates explicit v1, rejects changed replay, and never recreates a missing observed head', async () => {
  for (const suppliedVersion of [undefined, null, 1]) {
    const database = fakeDatabase({ embeds: [], project_items: [] });
    const payload = { embed_id: 'cas-create', hashed_user_id: ACTOR, encrypted_content: 'sealed-create' };
    if (suppliedVersion !== undefined) payload.version_number = suppliedVersion;
    const body = { embed_id: payload.embed_id, actor_user_hash: ACTOR, payload,
      canonical_precondition: { version: null, ciphertext_sha256: null } };
    assert.equal((await writeLegacyEmbed(database, body)).status, 'created');
    assert.equal(database.rows.embeds[0].version_number, 1);
    const afterCreate = structuredClone(database.rows);
    assert.equal((await writeLegacyEmbed(database, body)).status, 'idempotent');
    await assert.rejects(writeLegacyEmbed(database, { ...body,
      payload: { ...payload, encrypted_content: 'different' } }),
    (error) => error.status === 409 && error.code === 'canonical_precondition_mismatch');
    assert.deepEqual(database.rows, afterCreate);
  }
  const database = fakeDatabase({ embeds: [], project_items: [] });
  await assert.rejects(writeLegacyEmbed(database, {
    embed_id: 'cas-missing', actor_user_hash: ACTOR,
    payload: { embed_id: 'cas-missing', hashed_user_id: ACTOR, encrypted_content: 'sealed' },
    canonical_precondition: { version: 1, ciphertext_sha256: 'a'.repeat(64) },
  }), (error) => error.status === 409 && error.code === 'canonical_precondition_mismatch');
  assert.deepEqual(database.rows.embeds, []);
});

// contract-test: direct surface=rest_api assertions=storage.background.complete-sealed-recovery
test('nullable acknowledged legacy v1 rejects replacement even with an exact canonical precondition', async () => {
  const { seed, hash } = metadataEnrichmentFixture();
  seed.embeds[0].version_number = null;
  const database = fakeDatabase(seed);
  const payload = { ...seed.embeds[0], encrypted_content: 're-encrypted' };
  delete payload.id;
  await assert.rejects(writeLegacyEmbed(database, {
    embed_id: payload.embed_id, actor_user_hash: ACTOR, payload,
    canonical_precondition: { version: 1, ciphertext_sha256: hash(seed.embeds[0].encrypted_content) },
  }), (error) => error.status === 409 && error.code === 'acknowledged_embed_revision_immutable');
  assert.deepEqual(database.rows, seed);
});

// contract-test: direct surface=rest_api assertions=chats.persistence.client-encrypted
test('canonical precondition and logical versions reject coercion, partial nulls and malformed digests', async () => {
  const base = { embed_id: 'cas-invalid', actor_user_hash: ACTOR,
    payload: { embed_id: 'cas-invalid', hashed_user_id: ACTOR, encrypted_content: 'sealed' } };
  for (const precondition of [null, {}, { version: null, ciphertext_sha256: 'a'.repeat(64) },
    { version: 1, ciphertext_sha256: null }, { version: '1', ciphertext_sha256: 'a'.repeat(64) },
    { version: true, ciphertext_sha256: 'a'.repeat(64) }, { version: 0, ciphertext_sha256: 'a'.repeat(64) },
    { version: 1, ciphertext_sha256: 'bad' }, { version: 2 ** 53, ciphertext_sha256: 'a'.repeat(64) }]) {
    await assert.rejects(writeLegacyEmbed(fakeDatabase({}), { ...base, canonical_precondition: precondition }),
      (error) => error.status === 400);
  }
  for (const version of [true, '1', 0, -1, 1.5, 2 ** 53]) {
    await assert.rejects(writeLegacyEmbed(fakeDatabase({}), { ...base,
      payload: { ...base.payload, version_number: version } }), (error) => error.status === 400);
    const seed = { embeds: [{ id: 'bad-version-row', ...base.payload, version_number: version }], project_items: [] };
    const database = fakeDatabase(seed);
    await assert.rejects(writeLegacyEmbed(database, base), (error) => error.status === 409);
    assert.deepEqual(database.rows, seed);
  }
});

// contract-test: direct surface=rest_api assertions=chats.persistence.client-encrypted,storage.background.complete-sealed-recovery
test('initial processing root completion compares nullable-v1 empty ciphertext under the canonical lock', async () => {
  const { seed, hash } = metadataEnrichmentFixture();
  seed.chat_recovery_outputs = [];
  seed.embeds[0].version_number = null;
  seed.embeds[0].status = 'processing';
  seed.embeds[0].encrypted_content = null;
  const database = fakeDatabase(seed);
  const payload = { ...seed.embeds[0], encrypted_content: 'completed-cipher', status: 'finished' };
  delete payload.id;
  const body = { embed_id: payload.embed_id, actor_user_hash: ACTOR, payload,
    canonical_precondition: { version: 1, ciphertext_sha256: hash('') } };
  assert.equal((await writeLegacyEmbed(database, body)).status, 'updated');
  assert.equal(database.rows.embeds[0].encrypted_content, 'completed-cipher');
  assert.equal(database.rows.embeds[0].status, 'finished');
  const completed = structuredClone(database.rows);
  assert.equal((await writeLegacyEmbed(database, body)).status, 'idempotent');
  await assert.rejects(writeLegacyEmbed(database, { ...body,
    payload: { ...payload, encrypted_content: 'competing-cipher' } }),
  (error) => error.code === 'canonical_precondition_mismatch');
  assert.deepEqual(database.rows, completed);
});

// contract-test: direct surface=rest_api assertions=chats.persistence.client-encrypted,storage.background.complete-sealed-recovery
test('stale absence bundle retry verifies existing wrappers without repairing or replacing them', async () => {
  const database = fakeDatabase(existingSeed());
  const body = { ...bundleWrite(), canonical_precondition: { version: null, ciphertext_sha256: null } };
  body.payload.version_number = null;
  assert.equal((await writeLegacyEmbed(database, body)).status, 'created');
  const created = structuredClone(database.rows);
  assert.equal((await writeLegacyEmbed(database, body)).status, 'idempotent');
  assert.deepEqual(database.rows, created);
  database.rows.embed_keys.pop();
  const missingWrapper = structuredClone(database.rows);
  await assert.rejects(writeLegacyEmbed(database, body),
    (error) => error.status === 409 && error.code === 'canonical_precondition_mismatch');
  assert.deepEqual(database.rows, missingWrapper);
});

function authoredAssetFixture() {
  const hash = (value) => createHash('sha256').update(value).digest('hex');
  const ownerId = '33333333-3333-4333-8333-333333333333';
  const actor = hash(ownerId);
  const embedId = '44444444-4444-4444-8444-444444444444';
  const chatId = '55555555-5555-4555-8555-555555555555';
  const messageId = 'assistant-message';
  const refs = [{ bucket: 'chatfiles', key: 'selected/asset.bin' }];
  const entry = { embed_id: embedId, output_version: 1, target_chat_id: chatId,
    hashed_chat_id: hash(chatId), hashed_message_id: hash(messageId), parent_embed_id: null,
    content_commitment: 'c'.repeat(64), s3_file_keys: refs };
  const claim = { id: 'legacy-claim', task_identity: 'd'.repeat(64),
    actor_user_id: ownerId, hashed_user_id: actor, hashed_team_id: null,
    chat_id: chatId, state: 'CLAIMED', output_asset_references: [entry] };
  const seed = { embeds: [], project_items: [], chat_recovery_outputs: [],
    chat_recovery_legacy_batch_claims: [claim],
    chats: [{ id: chatId, hashed_user_id: actor, hashed_team_id: null }] };
  const body = { embed_id: embedId, actor_user_hash: actor,
    authored_asset_binding: { task_identity: claim.task_identity, embed_id: embedId,
      output_version: 1, content_commitment: entry.content_commitment },
    payload: { embed_id: embedId, hashed_user_id: actor, hashed_chat_id: entry.hashed_chat_id,
      hashed_message_id: entry.hashed_message_id, parent_embed_id: null,
      version_number: 1, encrypted_content: 'opaque-ciphertext', encrypted_type: 'opaque-type',
      status: 'finished', encryption_mode: 'client' } };
  return { seed, body, entry, refs, hash };
}

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,authored-results.media.safe-and-attributed
test('legacy authored assets promote atomically on create and survive completed-claim retries', async () => {
  const { seed, body, refs } = authoredAssetFixture();
  const database = fakeDatabase(seed);
  assert.equal((await writeLegacyEmbed(database, body)).status, 'created');
  assert.deepEqual(JSON.parse(database.rows.embeds[0].s3_file_keys), refs);
  const ledger = structuredClone(database.rows.chat_recovery_legacy_batch_claims[0].output_asset_references);
  database.rows.chat_recovery_legacy_batch_claims[0].state = 'COMPLETED';
  database.rows.embeds[0].s3_file_keys = null;
  await writeLegacyEmbed(database, body);
  await writeLegacyEmbed(database, body);
  assert.deepEqual(JSON.parse(database.rows.embeds[0].s3_file_keys), refs);
  assert.deepEqual(database.rows.chat_recovery_legacy_batch_claims[0].output_asset_references, ledger);
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,authored-results.media.safe-and-attributed
test('canonical replay with stale precondition repairs refs only after existing exact replay checks', async () => {
  const { seed, body, refs, hash } = authoredAssetFixture();
  const database = fakeDatabase(seed);
  await writeLegacyEmbed(database, body);
  database.rows.embeds[0].s3_file_keys = null;
  const replay = { ...body, canonical_precondition: { version: 1, ciphertext_sha256: hash('old-cipher') } };
  assert.equal((await writeLegacyEmbed(database, replay)).status, 'idempotent');
  assert.deepEqual(JSON.parse(database.rows.embeds[0].s3_file_keys), refs);
  database.rows.embeds[0].s3_file_keys = null;
  await assert.rejects(writeLegacyEmbed(database, { ...replay,
    payload: { ...body.payload, encrypted_content: 'different-cipher' } }),
  (error) => error.code === 'canonical_precondition_mismatch');
  assert.equal(database.rows.embeds[0].s3_file_keys, null);
  assert.equal(database.rows.embeds[0].encrypted_content, body.payload.encrypted_content);
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,authored-results.media.safe-and-attributed
test('canonical failure and transient rollback retain the durable authored dependency ledger for retry', async () => {
  const { seed, body, refs } = authoredAssetFixture();
  const database = fakeDatabase(seed);
  const transaction = database.transaction;
  database.transaction = (callback) => transaction(async (trx) => {
    await callback(trx);
    throw new Error('transient-commit-failure');
  });
  await assert.rejects(writeLegacyEmbed(database, body), /transient-commit-failure/);
  assert.deepEqual(database.rows.embeds, []);
  assert.deepEqual(database.rows.chat_recovery_legacy_batch_claims, seed.chat_recovery_legacy_batch_claims);
  database.transaction = transaction;
  await writeLegacyEmbed(database, body);
  database.rows.chat_recovery_outputs.push({ subject_id: body.embed_id,
    hashed_user_id: body.actor_user_hash, target_chat_id: seed.chats[0].id,
    output_kind: 'embed', output_version: 1, state: 'ACKNOWLEDGED',
    canonical_digest: createHash('sha256').update(body.payload.encrypted_content).digest('hex') });
  await assert.rejects(writeLegacyEmbed(database, { ...body,
    payload: { ...body.payload, encrypted_content: 'wrong-ack-cipher' } }),
  (error) => error.code === 'acknowledged_embed_revision_immutable');
  assert.deepEqual(JSON.parse(database.rows.embeds[0].s3_file_keys), refs);
  assert.deepEqual(database.rows.chat_recovery_legacy_batch_claims, seed.chat_recovery_legacy_batch_claims);
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,authored-results.media.safe-and-attributed
test('authored promotion rejects mismatched durable identity and rolls back canonical writes', async () => {
  const mutations = [
    (fixture) => { fixture.seed.chat_recovery_legacy_batch_claims[0].hashed_user_id = 'b'.repeat(64); },
    (fixture) => { fixture.seed.chat_recovery_legacy_batch_claims[0].actor_user_id = 'other-actor'; },
    (fixture) => { fixture.seed.chat_recovery_legacy_batch_claims[0].state = 'PREPARED'; },
    (fixture) => { fixture.seed.chat_recovery_legacy_batch_claims[0].state = 'INVALIDATED'; },
    (fixture) => { fixture.entry.content_commitment = 'f'.repeat(64); },
    (fixture) => { fixture.entry.hashed_chat_id = 'f'.repeat(64); },
    (fixture) => { fixture.entry.hashed_message_id = 'f'.repeat(64); },
    (fixture) => { fixture.entry.parent_embed_id = 'other-parent'; },
    (fixture) => { fixture.entry.output_version = 2; },
    (fixture) => { fixture.entry.target_chat_id = 'different-chat'; },
    (fixture) => { fixture.entry.s3_file_keys = [{ bucket: 'other', key: 'asset' }]; },
    (fixture) => { fixture.entry.s3_file_keys = [fixture.refs[0], fixture.refs[0]]; },
    (fixture) => { fixture.entry.s3_file_keys = [{ bucket: 'chatfiles', key: '   ' }]; },
    (fixture) => { fixture.seed.chats[0].hashed_user_id = 'f'.repeat(64); },
  ];
  for (const mutate of mutations) {
    const fixture = authoredAssetFixture();
    mutate(fixture);
    const database = fakeDatabase(fixture.seed);
    await assert.rejects(writeLegacyEmbed(database, fixture.body),
      (error) => error instanceof ProtocolError);
    assert.deepEqual(database.rows.embeds, []);
    assert.deepEqual(database.rows.chat_recovery_legacy_batch_claims, fixture.seed.chat_recovery_legacy_batch_claims);
  }
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,authored-results.media.safe-and-attributed
test('new head uses its own selected refs while old-version replay leaves head and ledger intact', async () => {
  const { seed, body, entry, refs } = authoredAssetFixture();
  const second = { ...entry, output_version: 2, content_commitment: 'e'.repeat(64),
    s3_file_keys: [{ bucket: 'chatfiles', key: 'selected/new-asset.bin' }] };
  seed.chat_recovery_legacy_batch_claims[0].output_asset_references.push(second);
  const database = fakeDatabase(seed);
  await writeLegacyEmbed(database, body);
  const advance = { ...body,
    authored_asset_binding: { ...body.authored_asset_binding, output_version: 2,
      content_commitment: second.content_commitment },
    payload: { ...body.payload, version_number: 2, encrypted_content: 'opaque-v2' } };
  await writeLegacyEmbed(database, advance);
  assert.deepEqual(JSON.parse(database.rows.embeds[0].s3_file_keys), second.s3_file_keys);
  await assert.rejects(writeLegacyEmbed(database, body),
    (error) => error.code === 'legacy_embed_revision_conflict');
  assert.equal(database.rows.embeds[0].version_number, 2);
  assert.deepEqual(JSON.parse(database.rows.embeds[0].s3_file_keys), second.s3_file_keys);
  assert.deepEqual(database.rows.chat_recovery_legacy_batch_claims[0].output_asset_references[0].s3_file_keys, refs);
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,authored-results.media.safe-and-attributed
test('legacy null is a no-op, explicit empty refs clear, and unbound writes retain existing behavior', async () => {
  for (const nextRefs of [null, []]) {
    const { seed, body, entry } = authoredAssetFixture();
    entry.s3_file_keys = nextRefs;
    body.payload.s3_file_keys = [{ bucket: 'chatfiles', key: 'old.bin' }];
    seed.chat_recovery_legacy_batch_claims[0].output_asset_references = JSON.stringify([entry]);
    const database = fakeDatabase(seed);
    await writeLegacyEmbed(database, body);
    assert.deepEqual(JSON.parse(database.rows.embeds[0].s3_file_keys),
      nextRefs === null ? body.payload.s3_file_keys : []);
  }
  const { seed, body } = authoredAssetFixture();
  delete body.authored_asset_binding;
  seed.chat_recovery_legacy_batch_claims = [];
  const database = fakeDatabase(seed);
  await writeLegacyEmbed(database, body);
  assert.equal(database.rows.embeds[0].s3_file_keys, undefined);
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable,authored-results.media.safe-and-attributed
test('canonical metadata reuse promotes matching refs without changing ciphertext, type, or wrappers', async () => {
  const { seed, body, refs, hash } = authoredAssetFixture();
  const database = fakeDatabase(seed);
  await writeLegacyEmbed(database, body);
  database.rows.embeds[0].s3_file_keys = null;
  database.rows.embed_keys = [{ id: 'keep-wrapper', encrypted_embed_key: 'opaque-key' }];
  const reuse = { embed_id: body.embed_id, actor_user_hash: body.actor_user_hash,
    authored_asset_binding: body.authored_asset_binding,
    canonical_metadata_enrichment: { expected_version: 1,
      expected_ciphertext_sha256: hash(body.payload.encrypted_content) },
    payload: { embed_id: body.embed_id, hashed_user_id: body.actor_user_hash,
      hashed_task_id: hash('task') } };
  assert.equal((await writeLegacyEmbed(database, reuse)).status, 'enriched');
  assert.deepEqual(JSON.parse(database.rows.embeds[0].s3_file_keys), refs);
  assert.equal(database.rows.embeds[0].encrypted_content, body.payload.encrypted_content);
  assert.equal(database.rows.embeds[0].encrypted_type, body.payload.encrypted_type);
  assert.deepEqual(database.rows.embed_keys, [{ id: 'keep-wrapper', encrypted_embed_key: 'opaque-key' }]);
  database.rows.embeds[0].version_number = 2;
  database.rows.embeds[0].s3_file_keys = '[{"bucket":"chatfiles","key":"new-head.bin"}]';
  await assert.rejects(writeLegacyEmbed(database, reuse),
    (error) => error.code === 'canonical_metadata_version_conflict');
  assert.equal(database.rows.embeds[0].s3_file_keys, '[{"bucket":"chatfiles","key":"new-head.bin"}]');
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable
test('internal authored binding is exact and cannot grant a client payload or bypass Project authority', async () => {
  for (const patch of [{ output_version: null }, { output_version: '1' },
    { content_commitment: 'not-a-digest' }, { task_identity: 'not-a-digest' },
    { embed_id: 'wrong-embed' }, { unknown_field: true }]) {
    const { seed, body } = authoredAssetFixture();
    const database = fakeDatabase(seed);
    await assert.rejects(writeLegacyEmbed(database, { ...body,
      authored_asset_binding: { ...body.authored_asset_binding, ...patch } }),
    (error) => error instanceof ProtocolError);
    assert.deepEqual(database.rows.embeds, []);
  }
  const { seed, body, hash } = authoredAssetFixture();
  seed.project_items.push({ item_type: 'embed', target_id_hash: hash(body.embed_id) });
  const database = fakeDatabase(seed);
  await assert.rejects(writeLegacyEmbed(database, body),
    (error) => error.code === 'project_context_required');
  assert.deepEqual(database.rows.embeds, []);
});

// Exercise contended transaction locks independently of fakeDatabase's serialized
// snapshots. A registrar holds the actual account/claim lock order used by
// registerLegacyOutputAssetReferences and then asks for the same target chat.
function transactionLockHarness() {
  const holders = new Map();
  const waiting = new Map();
  const events = [];
  let notifyBlocked;
  const writerBlocked = new Promise((resolve) => { notifyBlocked = resolve; });
  function acquire(owner, resource) {
    events.push({ owner, resource });
    const holder = holders.get(resource);
    if (!holder || holder === owner) {
      holders.set(resource, owner);
      return Promise.resolve();
    }
    let cursor = holder;
    while (cursor) {
      if (cursor === owner) return Promise.reject(new Error('transaction-lock-cycle'));
      cursor = waiting.get(cursor)?.holder;
    }
    return new Promise((resolve) => {
      waiting.set(owner, { holder, resource, resolve });
      if (owner === 'writer') notifyBlocked();
    });
  }
  function release(owner) {
    for (const [resource, holder] of holders) {
      if (holder !== owner) continue;
      holders.delete(resource);
      for (const [nextOwner, pending] of waiting) {
        if (pending.resource !== resource) continue;
        waiting.delete(nextOwner);
        holders.set(resource, nextOwner);
        pending.resolve();
        break;
      }
    }
  }
  return { acquire, release, events, writerBlocked };
}

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable
test('authored bundle and enrichment reserve account then claim before contended chat locks',
  { timeout: 3000 }, async () => {
    for (const path of ['bundle', 'enrichment']) {
      const { seed, body, hash, refs } = authoredAssetFixture();
      const database = fakeDatabase(seed);
      await writeLegacyEmbed(database, body);
      database.rows.embeds[0].s3_file_keys = null;
      let request;
      if (path === 'bundle') {
        request = { ...body, bundle_context: { chat_id: seed.chats[0].id,
          message_id: 'assistant-message', hashed_team_id: null,
          allow_new_personal_chat: false, key_wrappers: ['master', 'chat'].map((keyType) => ({
            hashed_embed_id: hash(body.embed_id), hashed_user_id: body.actor_user_hash,
            hashed_chat_id: keyType === 'chat' ? hash(seed.chats[0].id) : null,
            key_type: keyType, encrypted_embed_key: `${keyType}-opaque-key`, created_at: 1,
          })) } };
      } else {
        request = { embed_id: body.embed_id, actor_user_hash: body.actor_user_hash,
          authored_asset_binding: body.authored_asset_binding,
          canonical_metadata_enrichment: { expected_version: 1,
            expected_ciphertext_sha256: hash(body.payload.encrypted_content) },
          payload: { embed_id: body.embed_id, hashed_user_id: body.actor_user_hash,
            hashed_task_id: hash('producer-task') } };
      }
      const locks = transactionLockHarness();
      const accountLock = `advisory:account-recovery:${body.actor_user_hash}`;
      const claimLock = 'row:chat_recovery_legacy_batch_claims:legacy-claim';
      const chatLock = `row:chats:${seed.chats[0].id}`;
      database.onAdvisoryLock = (name) => locks.acquire('writer', `advisory:${name}`);
      database.onRowLock = async ({ table, rows }) => {
        for (const row of rows) await locks.acquire('writer', `row:${table}:${row.id}`);
      };
      await locks.acquire('registrar', accountLock);
      await locks.acquire('registrar', claimLock);
      const write = writeLegacyEmbed(database, request).finally(() => locks.release('writer'));
      // If the writer takes chat before claim, this deterministic interleaving
      // creates a cycle rather than relying on timing or a PostgreSQL timeout.
      await locks.writerBlocked;
      await locks.acquire('registrar', chatLock);
      locks.release('registrar');
      await write;
      const writerResources = locks.events.filter((event) => event.owner === 'writer')
        .map((event) => event.resource);
      assert.ok(writerResources.indexOf(accountLock) < writerResources.indexOf(claimLock));
      assert.ok(writerResources.indexOf(claimLock) < writerResources.indexOf(chatLock));
      assert.deepEqual(JSON.parse(database.rows.embeds[0].s3_file_keys), refs);
      assert.equal(database.rows.embeds[0].encrypted_content, body.payload.encrypted_content);
      assert.equal(database.rows.chat_recovery_legacy_batch_claims[0].state, 'CLAIMED');
    }
  });

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable
test('bound ordinary UUIDv4 writes retain the account recovery fence before claim and head writes', async () => {
  const { seed, body } = authoredAssetFixture();
  seed.chat_recovery_account_fences = [{ id: body.actor_user_hash }];
  const database = fakeDatabase(seed);
  const rowLocks = [];
  database.onRowLock = async ({ table }) => { rowLocks.push(table); };
  await assert.rejects(writeLegacyEmbed(database, body),
    (error) => error.code === 'project_context_required');
  assert.deepEqual(database.rows.embeds, []);
  assert.deepEqual(rowLocks, ['chat_recovery_account_fences']);
  assert.deepEqual(database.rows.chat_recovery_legacy_batch_claims, seed.chat_recovery_legacy_batch_claims);
});

function messageFence(actor, chatId, messageHash) {
  const chatHash = createHash('sha256').update(chatId).digest('hex');
  return { id: testing.messageDeletionFenceId(actor, chatHash, messageHash), scope: 'message',
    hashed_user_id: actor, hashed_team_id: null, chat_id: chatId, hashed_message_id: messageHash };
}

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable
test('message deletion fence UUID matches the independent Python UUIDv5 NIL vector', () => {
  const hash = (value) => createHash('sha256').update(value).digest('hex');
  assert.equal(testing.messageDeletionFenceId(ACTOR, hash('chat-a'), hash('message-a')),
    '0071e27a-c351-5c28-b623-870d1685a2bb');
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable
test('released ledger cannot let a stale ordinary client recreate a deleted message child', async () => {
  const { seed, body } = authoredAssetFixture();
  delete body.authored_asset_binding;
  seed.chat_recovery_legacy_batch_claims = [];
  seed.chat_recovery_chat_deletion_fences = [messageFence(body.actor_user_hash,
    seed.chats[0].id, body.payload.hashed_message_id)];
  const database = fakeDatabase(seed);
  const before = structuredClone(database.rows);
  await assert.rejects(writeLegacyEmbed(database, body),
    (error) => error.code === 'message_output_deleted');
  assert.deepEqual(database.rows, before);
  assert.equal(database.locks[0], `account-recovery:${body.actor_user_hash}`);
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable
test('canonical message fences reject replay, enrichment and scope substitution without any mutation', async () => {
  for (const mode of ['replay', 'enrichment', 'omitted-scope', 'replaced-scope']) {
    const { seed, body, hash } = authoredAssetFixture();
    const database = fakeDatabase(seed);
    await writeLegacyEmbed(database, body);
    database.rows.chat_recovery_legacy_batch_claims = [];
    database.rows.chat_recovery_chat_deletion_fences = [messageFence(body.actor_user_hash,
      seed.chats[0].id, body.payload.hashed_message_id)];
    database.rows.embed_keys = [{ id: 'preserved', encrypted_embed_key: 'opaque-key' }];
    const request = { ...body };
    delete request.authored_asset_binding;
    if (mode === 'enrichment') {
      request.canonical_metadata_enrichment = { expected_version: 1,
        expected_ciphertext_sha256: hash(body.payload.encrypted_content) };
      request.payload = { embed_id: body.embed_id, hashed_user_id: body.actor_user_hash,
        hashed_task_id: hash('producer-task') };
    } else if (mode === 'omitted-scope') {
      request.payload = { embed_id: body.embed_id, hashed_user_id: body.actor_user_hash,
        updated_at: 42 };
    } else if (mode === 'replaced-scope') {
      request.payload = { ...body.payload, hashed_message_id: hash('different-message'),
        hashed_chat_id: hash('different-chat') };
    }
    const before = structuredClone(database.rows);
    await assert.rejects(writeLegacyEmbed(database, request),
      (error) => error.code === 'message_output_deleted');
    assert.deepEqual(database.rows, before);
  }
});

// contract-test: supporting surface=rest_api assertions=authored-results.lifecycle.encrypted-and-stable
test('message deletion fences distinguish exact owner, chat and message from unrelated live writes', async () => {
  const { seed, body, hash } = authoredAssetFixture();
  delete body.authored_asset_binding;
  seed.chat_recovery_legacy_batch_claims = [];
  seed.chat_recovery_chat_deletion_fences = [
    messageFence('b'.repeat(64), seed.chats[0].id, body.payload.hashed_message_id),
    messageFence(body.actor_user_hash, 'another-chat', body.payload.hashed_message_id),
    messageFence(body.actor_user_hash, seed.chats[0].id, hash('another-message')),
  ];
  const database = fakeDatabase(seed);
  assert.equal((await writeLegacyEmbed(database, body)).status, 'created');
  assert.equal(database.rows.embeds[0].encrypted_content, body.payload.encrypted_content);
});

function childRevisionFixture() {
  const hash = (value) => createHash('sha256').update(value).digest('hex');
  const { seed, body, childId } = registeredChildFixture();
  const chatId = 'registered-chat';
  const revisionProducer = '55555555-5555-4555-8555-555555555555';
  seed.embeds.push({
    id: 'child-row', embed_id: childId, hashed_user_id: ACTOR, hashed_chat_id: hash(chatId),
    hashed_message_id: hash('registered-message'), parent_embed_id: 'parent-embed',
    root_embed_id: 'parent-embed', app_id: 'images', skill_id: 'generated_image',
    encrypted_type: 'child-type', encrypted_content: 'cipher-child', version_number: 1,
    status: 'finished', hashed_team_id: null,
    s3_file_keys: JSON.stringify([{ bucket: 'chatfiles', key: 'v1/original.png' }]),
  });
  seed.chat_recovery_outputs[0].state = 'ACKNOWLEDGED';
  seed.chat_recovery_outputs[0].canonical_digest = hash('cipher-child');
  seed.chat_recovery_output_producers.push({
    id: revisionProducer, hashed_user_id: ACTOR, hashed_team_id: null,
    primary_embed_id: 'parent-embed-2', primary_message_id: 'registered-message-2',
    target_chat_id: chatId, root_chat_id: chatId, state: 'PENDING', invalidated_at: null,
  });
  seed.chat_recovery_output_producer_children.push({
    producer_intent_id: revisionProducer, ordinal: 1, subject_id: childId,
    output_kind: 'embed', output_version: 2,
  });
  seed.chat_recovery_outputs.push({
    id: 'recovery-child-v2', subject_id: childId, hashed_user_id: ACTOR, output_kind: 'embed',
    output_version: 2, producer_intent_id: revisionProducer, producer_ordinal: 1,
    target_chat_id: chatId, root_chat_id: chatId, root_hashed_team_id: null,
    state: 'PENDING', deleted_at: null, sealed_payload_digest: 'e'.repeat(64),
  });
  seed.embed_diffs = [{ id: 'child-history-v1', embed_id: childId, hashed_user_id: ACTOR,
    version_number: 1, encrypted_snapshot: 'cipher-child-snapshot-v1', encrypted_patch: null }];
  seed.embed_keys = [
    { id: 'parent-master', hashed_embed_id: hash('parent-embed'), hashed_user_id: ACTOR,
      key_type: 'master', hashed_chat_id: null, encrypted_embed_key: 'parent-master-wrap' },
    { id: 'parent-chat', hashed_embed_id: hash('parent-embed'), hashed_user_id: ACTOR,
      key_type: 'chat', hashed_chat_id: hash(chatId), encrypted_embed_key: 'parent-chat-wrap' },
  ];
  const advance = { embed_id: childId, actor_user_hash: ACTOR, payload: {
    ...body.payload, app_id: 'images', skill_id: 'generated_image', encrypted_type: 'child-type',
    encrypted_content: 'cipher-child-v2', version_number: 2,
    s3_file_keys: [{ bucket: 'chatfiles', key: 'v2/original.png' }],
  } };
  return { seed, advance, childId, hash };
}

// contract-test: direct surface=rest_api assertions=images-generate.revision.same-embed-new-version
test('a later producer advances an acknowledged generated child under its original parent, keeping every file', async () => {
  const { seed, advance, childId } = childRevisionFixture();
  const database = fakeDatabase(seed);
  assert.equal((await writeLegacyEmbed(database, advance)).status, 'updated');
  const head = database.rows.embeds.find((row) => row.embed_id === childId);
  assert.equal(head.version_number, 2);
  assert.equal(head.encrypted_content, 'cipher-child-v2');
  assert.equal(head.parent_embed_id, 'parent-embed');
  assert.equal(head.hashed_message_id, seed.embeds.at(-1).hashed_message_id);
  assert.deepEqual(JSON.parse(head.s3_file_keys), [
    { bucket: 'chatfiles', key: 'v1/original.png' }, { bucket: 'chatfiles', key: 'v2/original.png' },
  ]);
  assert.deepEqual(database.rows.embed_diffs, seed.embed_diffs);
  assert.deepEqual(database.rows.embed_keys, seed.embed_keys);
});

// contract-test: direct surface=rest_api assertions=images-generate.revision.same-embed-new-version
test('a generated child revision is denied for another parent, message, version, missing base history or parent key', async () => {
  for (const [mutation, code] of [
    [({ advance }) => { advance.payload.parent_embed_id = 'parent-embed-2';
      advance.payload.root_embed_id = 'parent-embed-2'; }, 'project_context_required'],
    [({ advance, hash }) => { advance.payload.hashed_message_id = hash('registered-message-2'); },
      'project_context_required'],
    [({ advance }) => { advance.payload.version_number = 3; }, 'project_context_required'],
    [({ seed }) => { seed.chat_recovery_output_producer_children.pop(); }, 'project_context_required'],
    [({ seed }) => { seed.embed_diffs = []; }, 'acknowledged_embed_revision_immutable'],
    [({ seed }) => { seed.embed_keys.pop(); }, 'acknowledged_embed_revision_immutable'],
  ]) {
    const fixture = childRevisionFixture();
    mutation(fixture);
    const database = fakeDatabase(fixture.seed);
    await assert.rejects(writeLegacyEmbed(database, fixture.advance),
      (error) => error instanceof ProtocolError && error.code === code);
    assert.deepEqual(database.rows, fixture.seed);
  }
});

// contract-test: direct surface=rest_api assertions=images-generate.revision.message-shows-its-version
test('a generated child stores full-snapshot version rows; roots and unowned reserved IDs still cannot', async () => {
  const { seed, childId } = childRevisionFixture();
  const database = fakeDatabase(seed);
  const row = { version_number: 2, encrypted_snapshot: 'cipher-child-snapshot-v2',
    encrypted_patch: null, created_at: 20 };
  const stored = await writeLegacyEmbedDiff(database, { embed_id: childId, actor_user_hash: ACTOR, row });
  assert.equal(stored.idempotent, false);
  assert.equal(database.rows.embed_diffs.at(-1).encrypted_snapshot, 'cipher-child-snapshot-v2');
  assert.equal((await writeLegacyEmbedDiff(database, { embed_id: childId, actor_user_hash: ACTOR, row }))
    .idempotent, true);

  const orphan = childRevisionFixture();
  orphan.seed.embeds = orphan.seed.embeds.filter((head) => head.embed_id !== childId);
  await assert.rejects(writeLegacyEmbedDiff(fakeDatabase(orphan.seed), { embed_id: childId,
    actor_user_hash: ACTOR, row }), (error) => error.code === 'project_context_required');
  const root = childRevisionFixture();
  root.seed.embeds.find((head) => head.embed_id === childId).parent_embed_id = null;
  await assert.rejects(writeLegacyEmbedDiff(fakeDatabase(root.seed), { embed_id: childId,
    actor_user_hash: ACTOR, row }), (error) => error.code === 'project_context_required');
  const ordinary = existingSeed();
  ordinary.project_items = [];
  ordinary.embeds.push({ id: 'plain-row', embed_id: 'plain-root', hashed_user_id: ACTOR,
    hashed_chat_id: createHash('sha256').update('chat-a').digest('hex'), version_number: 1 });
  await assert.rejects(writeLegacyEmbedDiff(fakeDatabase(ordinary), { embed_id: 'plain-root',
    actor_user_hash: ACTOR, row }), (error) => error.code === 'invalid_history');
});

/** Re-key the revision fixture onto another embed id (all rows that name the child). */
function rekeyChild(fixture, newId) {
  const { seed, advance, childId } = fixture;
  for (const rows of [seed.embeds, seed.chat_recovery_outputs, seed.chat_recovery_output_producer_children,
    seed.embed_diffs]) {
    for (const row of rows) {
      if (row.embed_id === childId) row.embed_id = newId;
      if (row.subject_id === childId) row.subject_id = newId;
    }
  }
  advance.embed_id = newId;
  advance.payload.embed_id = newId;
  return { ...fixture, childId: newId };
}

// contract-test: direct surface=rest_api assertions=videos-generate.change.same-video-next-version
test('a videos-generate video child advances to its next version like a generated image', async () => {
  const fixture = childRevisionFixture();
  const head = fixture.seed.embeds.find((row) => row.embed_id === fixture.childId);
  head.app_id = 'videos'; head.skill_id = 'generated_video';
  head.s3_file_keys = JSON.stringify([{ bucket: 'chatfiles', key: 'v1/original.mp4' }]);
  fixture.advance.payload.app_id = 'videos'; fixture.advance.payload.skill_id = 'generated_video';
  fixture.advance.payload.s3_file_keys = [{ bucket: 'chatfiles', key: 'v2/original.mp4' }];
  const database = fakeDatabase(fixture.seed);
  assert.equal((await writeLegacyEmbed(database, fixture.advance)).status, 'updated');
  const stored = database.rows.embeds.find((row) => row.embed_id === fixture.childId);
  assert.equal(stored.version_number, 2);
  assert.equal(stored.parent_embed_id, 'parent-embed');
  assert.deepEqual(JSON.parse(stored.s3_file_keys), [
    { bucket: 'chatfiles', key: 'v1/original.mp4' }, { bucket: 'chatfiles', key: 'v2/original.mp4' },
  ]);
});

// contract-test: direct surface=rest_api assertions=images-generate.revision.same-embed-new-version
test('only generated image and video children take the revision branches; other children and roots keep the old denials', async () => {
  const cases = [
    // A UUIDv5 child of another app (stored catalog marker is neither a generated image nor video).
    [(fixture) => { const head = fixture.seed.embeds.find((row) => row.embed_id === fixture.childId);
      head.app_id = 'audio'; head.skill_id = 'generated_audio';
      fixture.advance.payload.app_id = 'audio'; fixture.advance.payload.skill_id = 'generated_audio';
      return fixture; }, 'project_context_required'],
    // A UUIDv5 image child without a stored catalog marker.
    [(fixture) => { const head = fixture.seed.embeds.find((row) => row.embed_id === fixture.childId);
      head.app_id = null; head.skill_id = null; return fixture; }, 'project_context_required'],
    // A root head (no parent) that claims the images marker.
    [(fixture) => { fixture.seed.embeds.find((row) => row.embed_id === fixture.childId).parent_embed_id = null;
      return fixture; }, 'project_context_required'],
    // An acknowledged ordinary (non-UUIDv5) child with the images marker.
    [(fixture) => rekeyChild(fixture, 'ordinary-child'), 'acknowledged_embed_revision_immutable'],
  ];
  for (const [mutate, code] of cases) {
    const fixture = mutate(childRevisionFixture());
    const database = fakeDatabase(fixture.seed);
    await assert.rejects(writeLegacyEmbed(database, fixture.advance),
      (error) => error instanceof ProtocolError && error.code === code, code);
    assert.deepEqual(database.rows, fixture.seed);
    const row = { version_number: 2, encrypted_snapshot: 'cipher-snapshot-v2', encrypted_patch: null, created_at: 20 };
    await assert.rejects(writeLegacyEmbedDiff(fakeDatabase(fixture.seed),
      { embed_id: fixture.childId, actor_user_hash: ACTOR, row }),
    (error) => error instanceof ProtocolError
      && error.code === (UUID_V5.test(fixture.childId) ? 'project_context_required' : 'invalid_history'));
  }
});

const UUID_V5 = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// contract-test: direct surface=rest_api assertions=images-generate.revision.same-embed-new-version
test('a later write of the same image version with a stale key subset keeps the stored union', async () => {
  const { seed, advance, childId } = childRevisionFixture();
  const database = fakeDatabase(seed);
  assert.equal((await writeLegacyEmbed(database, advance)).status, 'updated');
  const replay = structuredClone(advance);
  replay.payload.s3_file_keys = [{ bucket: 'chatfiles', key: 'v2/original.png' }];
  replay.payload.status = 'finished';
  await writeLegacyEmbed(database, replay);
  const head = database.rows.embeds.find((row) => row.embed_id === childId);
  assert.equal(head.version_number, 2);
  assert.deepEqual(JSON.parse(head.s3_file_keys), [
    { bucket: 'chatfiles', key: 'v1/original.png' }, { bucket: 'chatfiles', key: 'v2/original.png' },
  ]);
});

// contract-test: direct surface=rest_api assertions=images-generate.revision.same-embed-new-version
test('unparseable stored image keys fail as a protocol error, not a thrown SyntaxError', async () => {
  const { seed, advance, childId } = childRevisionFixture();
  seed.embeds.find((row) => row.embed_id === childId).s3_file_keys = '{not json';
  const database = fakeDatabase(seed);
  await assert.rejects(writeLegacyEmbed(database, advance),
    (error) => error instanceof ProtocolError && error.status === 400 && error.code === 'invalid_s3_file_keys');
  assert.deepEqual(database.rows, seed);
});

// contract-test: direct surface=rest_api assertions=images-generate.revision.message-shows-its-version
test('an image version row may be at most one ahead of its head', async () => {
  const { seed, childId } = childRevisionFixture();
  const database = fakeDatabase(seed);
  const row = (version) => ({ embed_id: childId, actor_user_hash: ACTOR,
    row: { version_number: version, encrypted_snapshot: `cipher-snapshot-v${version}`, encrypted_patch: null, created_at: 20 } });
  await assert.rejects(writeLegacyEmbedDiff(database, row(3)),
    (error) => error instanceof ProtocolError && error.code === 'invalid_version');
  assert.equal((await writeLegacyEmbedDiff(database, row(2))).idempotent, false);
});

// contract-test: supporting surface=rest_api assertions=projects.agentic.edit-latency-timeline
test('a committed revision reports its stage times as names and whole milliseconds only', async () => {
  const database = fakeDatabase(existingSeed());
  const clock = stageClock();
  const result = await commitEmbedRevision(database, updateBody(), clock);
  assert.equal(result.status, 'committed');
  const names = Object.keys(clock.stages);
  assert.deepEqual(names, ['validated', 'transaction_open', 'authorized', 'identity_locked', 'head_locked',
    'history_written', 'history_counted', 'receipt_written', 'committed']);
  const values = Object.values(clock.stages);
  assert.ok(values.every((value) => Number.isInteger(value) && value >= 0));
  assert.deepEqual(values, [...values].sort((a, b) => a - b));
});
