/* Atomic publication for opaque client-encrypted Project file revisions. */
import { createHash, randomUUID } from 'node:crypto';
import { assertServerOwnedRefresh, linksAdmitServerOwnedRefresh, validateServerOwnedRefresh } from './project-items.js';
import { isLiveRevisionType, requireLegacyRevisionAllowed, requireRevisionCipherEpoch } from './team-key-rotation.js';

const EMBEDS = 'embeds';
const DIFFS = 'embed_diffs';
const RECEIPTS = 'embed_version_commits';
const EMBED_KEYS = 'embed_keys';
const PROJECTS = 'projects';
const PROJECT_ITEMS = 'project_items';
const UPLOAD_FILES = 'upload_files';
const MEMBERSHIPS = 'team_memberships';
const TEAMS = 'teams';
const CHATS = 'chats';
const PREFLIGHTS = 'chat_turn_preflights';
const RECOVERY_OUTPUTS = 'chat_recovery_outputs';
const LEGACY_BATCH_CLAIMS = 'chat_recovery_legacy_batch_claims';
const CHAT_DELETION_FENCES = 'chat_recovery_chat_deletion_fences';
const OUTPUT_PRODUCERS = 'chat_recovery_output_producers';
const OUTPUT_CHILDREN = 'chat_recovery_output_producer_children';
const ACCOUNT_FENCES = 'chat_recovery_account_fences';
const ARCHIVE_ROLLOUT = 'embed_version_archive_rollout';
const RECENT_VERSION_WINDOW = 32;
const MAX_CIPHERTEXT_BYTES = 4 * 1024 * 1024;
const MAX_OPERATION_BYTES = 128;
const HEX_64_RE = /^[0-9a-f]{64}$/;
const OPERATION_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const UUID_V5_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const HEAD_FIELDS = new Set([
  'encrypted_content', 'encrypted_text_preview', 'encrypted_diff', 'status', 'updated_at',
]);
const HISTORY_FIELDS = new Set([
  'version_number', 'encrypted_snapshot', 'encrypted_patch', 'created_at',
]);
const CREATE_FIELDS = new Set([
  'project_item_id', 'encrypted_type', 'target_id_encrypted',
  'encrypted_display_name', 'encrypted_metadata', 'key_wrappers',
]);
const KEY_WRAPPER_FIELDS = new Set(['key_type', 'encrypted_embed_key', 'created_at']);
const BODY_FIELDS = new Set([
  'operation_id', 'embed_id', 'project_id', 'chat_id', 'proposal_digest', 'team_id',
  'expected_revision', 'head', 'history_rows', 'create', 'actor_user_hash', 'origin', 'sandbox_media',
]);
// Set only by the backend's Project sandbox write-back (internal token); the
// WebSocket commit path refuses it. A sandbox holds the Project key but never
// a chat key, so its new files carry only the Project key wrapper.
const SANDBOX_ORIGIN = 'project_sandbox';
const LEGACY_EMBED_FIELDS = new Set([
  'embed_id', 'hashed_chat_id', 'hashed_message_id', 'hashed_task_id',
  'encrypted_type', 'status', 'hashed_user_id', 'app_id', 'skill_id',
  'hashed_team_id', 'workspace_origin', 'root_embed_id',
  'is_private', 'is_shared',
  'shared_with_users', 'embed_ids', 'encrypted_content',
  'encrypted_text_preview', 'parent_embed_id', 'version_number',
  'encrypted_diff', 'file_path', 'content_hash',
  'created_at', 'updated_at', 'encryption_mode', 'vault_key_id', 's3_file_keys',
]);
const ENRICHMENT_FIELDS = new Set(['hashed_task_id', 'file_path', 'content_hash']);

export class ProtocolError extends Error {
  constructor(status, code) {
    super(code);
    this.name = 'ProtocolError';
    this.status = status;
    this.code = code;
  }
}

const fail = (status, code) => { throw new ProtocolError(status, code); };
const object = (value) => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail(400, 'invalid_request');
  return value;
};
const boundedString = (value, code, max = 512) => {
  if (typeof value !== 'string' || !value || Buffer.byteLength(value, 'utf8') > max) fail(400, code);
  return value;
};
const hexDigest = (value, code) => {
  const result = boundedString(value, code, 64);
  if (!HEX_64_RE.test(result)) fail(400, code);
  return result;
};
const safeInteger = (value, code) => {
  if (!Number.isSafeInteger(value) || value < 0 || value > 2_147_483_646) fail(400, code);
  return value;
};
const sha256 = (value) => createHash('sha256').update(value, 'utf8').digest('hex');
const logicalEmbedVersion = (value, status = 409) => {
  if (value == null) return 1;
  if (!Number.isSafeInteger(value) || value < 1 || value > 2_147_483_647) {
    fail(status, 'invalid_canonical_embed_version');
  }
  return value;
};
const stableJson = (value) => {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
};
const payloadDigest = (value) => sha256(stableJson(value));

function exactFields(value, allowed, required = []) {
  const result = object(value);
  if (Object.keys(result).some((key) => !allowed.has(key))
    || required.some((key) => !(key in result))) fail(400, 'invalid_request');
  return result;
}

function optionalCiphertext(value) {
  if (value == null) return null;
  return boundedString(value, 'invalid_ciphertext', MAX_CIPHERTEXT_BYTES);
}

function validateHead(raw) {
  const head = exactFields(raw, HEAD_FIELDS, ['encrypted_content']);
  const result = {
    encrypted_content: boundedString(
      head.encrypted_content,
      'invalid_ciphertext',
      MAX_CIPHERTEXT_BYTES,
    ),
  };
  if ('encrypted_text_preview' in head) result.encrypted_text_preview = optionalCiphertext(head.encrypted_text_preview);
  if ('encrypted_diff' in head) result.encrypted_diff = optionalCiphertext(head.encrypted_diff);
  if ('status' in head) result.status = boundedString(head.status, 'invalid_status', 64);
  if ('updated_at' in head) result.updated_at = safeInteger(head.updated_at, 'invalid_timestamp');
  return result;
}

function validateCreate(raw, expectedRevision, embedId, origin) {
  if (raw == null) return null;
  if (expectedRevision !== 0 || !UUID_V5_RE.test(embedId)) fail(400, 'invalid_create');
  const create = exactFields(raw, CREATE_FIELDS, [
    'project_item_id', 'encrypted_type', 'target_id_encrypted',
    'encrypted_display_name', 'encrypted_metadata', 'key_wrappers',
  ]);
  const projectItemId = boundedString(create.project_item_id, 'invalid_create', 36);
  if (!UUID_V5_RE.test(projectItemId)) fail(400, 'invalid_create');
  const expectedTypes = origin === SANDBOX_ORIGIN ? ['project'] : ['project', 'chat'];
  if (!Array.isArray(create.key_wrappers) || create.key_wrappers.length !== expectedTypes.length) {
    fail(400, 'invalid_key_wrappers');
  }
  const wrappers = create.key_wrappers.map((rawWrapper) => {
    const wrapper = exactFields(rawWrapper, KEY_WRAPPER_FIELDS, [
      'key_type', 'encrypted_embed_key', 'created_at',
    ]);
    if (!expectedTypes.includes(wrapper.key_type)) fail(400, 'invalid_key_wrappers');
    return {
      key_type: wrapper.key_type,
      encrypted_embed_key: boundedString(
        wrapper.encrypted_embed_key,
        'invalid_key_wrappers',
        MAX_CIPHERTEXT_BYTES,
      ),
      created_at: safeInteger(wrapper.created_at, 'invalid_timestamp'),
    };
  });
  if (new Set(wrappers.map((wrapper) => wrapper.key_type)).size !== expectedTypes.length) {
    fail(400, 'invalid_key_wrappers');
  }
  return {
    project_item_id: projectItemId,
    encrypted_type: boundedString(create.encrypted_type, 'invalid_create', MAX_CIPHERTEXT_BYTES),
    target_id_encrypted: boundedString(
      create.target_id_encrypted,
      'invalid_create',
      MAX_CIPHERTEXT_BYTES,
    ),
    encrypted_display_name: boundedString(
      create.encrypted_display_name,
      'invalid_create',
      MAX_CIPHERTEXT_BYTES,
    ),
    encrypted_metadata: boundedString(
      create.encrypted_metadata,
      'invalid_create',
      MAX_CIPHERTEXT_BYTES,
    ),
    key_wrappers: wrappers,
  };
}

function validateHistoryRows(raw, newRevision) {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 2) fail(400, 'invalid_history_rows');
  const rows = raw.map((rawRow) => {
    const row = exactFields(rawRow, HISTORY_FIELDS, ['version_number', 'created_at']);
    const version = safeInteger(row.version_number, 'invalid_history_rows');
    if (version !== 1 && version !== newRevision) fail(400, 'invalid_history_rows');
    const snapshot = optionalCiphertext(row.encrypted_snapshot);
    const patch = optionalCiphertext(row.encrypted_patch);
    if (version === 1 && (snapshot === null || patch !== null)) fail(400, 'invalid_history_rows');
    if (version > 1 && patch === null) fail(400, 'invalid_history_rows');
    return {
      version_number: version,
      encrypted_snapshot: snapshot,
      encrypted_patch: patch,
      created_at: safeInteger(row.created_at, 'invalid_timestamp'),
    };
  });
  if (!rows.some((row) => row.version_number === newRevision)
    || new Set(rows.map((row) => row.version_number)).size !== rows.length) fail(400, 'invalid_history_rows');
  return rows.sort((left, right) => left.version_number - right.version_number);
}

function validateSandboxMedia(raw, body) {
  if (body.origin !== SANDBOX_ORIGIN || !body.create || body.expected_revision !== 0) {
    fail(400, 'invalid_sandbox_media');
  }
  const fields = new Set(['user_id', 'object_key', 'base_url', 'region', 'size_bytes', 'ciphertext_sha256']);
  const media = exactFields(raw, fields, [...fields]);
  const userId = boundedString(media.user_id, 'invalid_sandbox_media', 64);
  const owner = sha256(userId);
  if (owner !== body.actor_user_hash || !/^[0-9a-f-]{36}$/.test(body.operation_id)) {
    fail(400, 'invalid_sandbox_media');
  }
  const objectKey = `project-outputs/${owner}/${sha256(body.project_id)}/${body.operation_id}.enc`;
  if (media.object_key !== objectKey || typeof media.region !== 'string' || !/^[a-z0-9]{2,12}$/.test(media.region)) {
    fail(400, 'invalid_sandbox_media');
  }
  let url;
  try {
    url = new URL(boundedString(media.base_url, 'invalid_sandbox_media', 1024));
  } catch {
    fail(400, 'invalid_sandbox_media');
  }
  const size = safeInteger(media.size_bytes, 'invalid_sandbox_media');
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.your-objectstorage.com')
      || url.username || url.password || url.port || url.search || url.hash
      || size === 0 || size > 24 * 1024 * 1024) {
    fail(400, 'invalid_sandbox_media');
  }
  return {
    user_id: userId, object_key: objectKey, base_url: media.base_url, region: media.region,
    size_bytes: size, ciphertext_sha256: hexDigest(media.ciphertext_sha256, 'invalid_sandbox_media'),
  };
}

function validateRequest(raw) {
  const body = exactFields(raw, BODY_FIELDS, [
    'operation_id', 'embed_id', 'project_id', 'chat_id', 'proposal_digest',
    'expected_revision', 'head', 'history_rows', 'actor_user_hash',
  ]);
  const operationId = boundedString(body.operation_id, 'invalid_operation_id', MAX_OPERATION_BYTES);
  if (!OPERATION_RE.test(operationId)) fail(400, 'invalid_operation_id');
  const expectedRevision = safeInteger(body.expected_revision, 'invalid_expected_revision');
  const newRevision = expectedRevision + 1;
  const teamId = body.team_id == null ? null : boundedString(body.team_id, 'invalid_team_id', 512);
  const embedId = boundedString(body.embed_id, 'invalid_embed_id', 512);
  if (body.origin != null && body.origin !== SANDBOX_ORIGIN) fail(400, 'invalid_origin');
  const origin = body.origin == null ? null : SANDBOX_ORIGIN;
  const validated = {
    operation_id: operationId,
    embed_id: embedId,
    project_id: boundedString(body.project_id, 'invalid_project_id', 512),
    chat_id: boundedString(body.chat_id, 'invalid_chat_id', 512),
    proposal_digest: hexDigest(body.proposal_digest, 'invalid_proposal_digest'),
    team_id: teamId,
    expected_revision: expectedRevision,
    head: validateHead(body.head),
    history_rows: validateHistoryRows(body.history_rows, newRevision),
    create: validateCreate(body.create, expectedRevision, embedId, origin),
    actor_user_hash: hexDigest(body.actor_user_hash, 'invalid_actor'),
  };
  if (body.sandbox_media !== undefined) {
    validated.sandbox_media = validateSandboxMedia(body.sandbox_media, { ...validated, origin });
  }
  return validated;
}

async function lockIdentity(trx, value) {
  await trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [value]);
}

/* Stored marker of a generated media child: the server-derived catalog
 * projection (store_embed_handler sets app_id/skill_id from the producer's
 * `send_embed_data`, skill_id = embed type) on a UUIDv5 registered child.
 * Only such heads may take the producer-revision branches. Images-generate
 * images and videos-generate videos take revisions (same list as
 * backend/shared/python_utils/media_revision.py REVISABLE_CHILD_MARKERS). */
const GENERATED_IMAGE_APP_ID = 'images';
const GENERATED_IMAGE_SKILL_ID = 'generated_image';
const REVISABLE_CHILD_MARKERS = new Set([
  `${GENERATED_IMAGE_APP_ID}:${GENERATED_IMAGE_SKILL_ID}`,
  'videos:generated_video',
]);

function isRegisteredChild(embedId, head) {
  return Boolean(head) && UUID_V5_RE.test(embedId) && head.parent_embed_id != null;
}

/** An images-generate image child (user-made revisions are offered for images only). */
export function isGeneratedImageChild(embedId, head) {
  return isRegisteredChild(embedId, head)
    && head.app_id === GENERATED_IMAGE_APP_ID && head.skill_id === GENERATED_IMAGE_SKILL_ID;
}

/** A generated media child that may take a producer revision (image or video). */
export function isRevisableMediaChild(embedId, head) {
  return isRegisteredChild(embedId, head) && REVISABLE_CHILD_MARKERS.has(`${head.app_id}:${head.skill_id}`);
}

/** Union of two stored `s3_file_keys` lists (JSON text or arrays), first-seen order. */
export function unionFileKeys(existing, incoming) {
  const parse = (value) => {
    if (value == null) return [];
    let list = value;
    if (typeof value === 'string') {
      try {
        list = JSON.parse(value);
      } catch {
        fail(400, 'invalid_s3_file_keys');
      }
    }
    if (!Array.isArray(list)) fail(400, 'invalid_s3_file_keys');
    return list;
  };
  const merged = [];
  const seen = new Set();
  for (const ref of [...parse(existing), ...parse(incoming)]) {
    if (!ref || typeof ref.bucket !== 'string' || typeof ref.key !== 'string' || !ref.key) {
      fail(400, 'invalid_s3_file_keys');
    }
    const identity = `${ref.bucket}\u0000${ref.key}`;
    if (!seen.has(identity)) {
      seen.add(identity);
      merged.push({ bucket: ref.bucket, key: ref.key });
    }
  }
  return merged;
}

/* A later producer's next version of an existing registered child (images-generate
 * revision, plan image-edit-as-embed-version). The child keeps its original parent,
 * key, chat and creating message; only the version advances by exactly one, or a
 * same-version replay/enrichment of an already advanced head. */
async function requireChildRevisionHead(trx, embedId, actor, payload, version) {
  const head = await trx(EMBEDS).where({ embed_id: embedId }).first();
  if (!isRevisableMediaChild(embedId, head) || head.hashed_user_id !== actor || version < 2
      || (payload.app_id != null && payload.app_id !== head.app_id)
      || (payload.skill_id != null && payload.skill_id !== head.skill_id)
      || head.parent_embed_id == null || head.parent_embed_id !== payload.parent_embed_id
      || head.hashed_chat_id !== payload.hashed_chat_id
      || head.hashed_message_id !== payload.hashed_message_id
      || (head.root_embed_id != null && head.root_embed_id !== head.parent_embed_id)
      || ![version - 1, version].includes(logicalEmbedVersion(head.version_number))) {
    fail(403, 'project_context_required');
  }
}

/** A UUIDv5 legacy head is allowed only when a sealed AI child owns this exact identity. */
async function requireRegisteredChildWrite(trx, embedId, actor, payload) {
  const version = logicalEmbedVersion(payload.version_number, 400);
  if (!Number.isSafeInteger(version) || version < 1 || payload.hashed_user_id !== actor
      || !payload.parent_embed_id
      || typeof payload.hashed_chat_id !== 'string'
      || typeof payload.hashed_message_id !== 'string') fail(403, 'project_context_required');
  const outputScope = {
    subject_id: embedId, hashed_user_id: actor, output_kind: 'embed', output_version: version,
  };
  const candidate = await trx(RECOVERY_OUTPUTS).where(outputScope)
    .whereIn('state', ['PENDING', 'ACKNOWLEDGED']).first();
  if (!candidate) fail(403, 'project_context_required');
  const chats = new Map();
  for (const chatId of [...new Set([candidate.root_chat_id, candidate.target_chat_id])].sort()) {
    chats.set(chatId, await trx(CHATS).where({ id: chatId }).forShare().first());
  }
  const output = await trx(RECOVERY_OUTPUTS).where(outputScope)
    .whereIn('state', ['PENDING', 'ACKNOWLEDGED']).forShare().first();
  if (!output || output.deleted_at || !output.producer_intent_id
      || output.id !== candidate.id
      || output.root_chat_id !== candidate.root_chat_id
      || output.target_chat_id !== candidate.target_chat_id
      || !Number.isSafeInteger(Number(output.producer_ordinal))
      || Number(output.producer_ordinal) < 1) fail(403, 'project_context_required');
  const producer = await trx(OUTPUT_PRODUCERS).where({ id: output.producer_intent_id })
    .forShare().first();
  const child = await trx(OUTPUT_CHILDREN).where({
    producer_intent_id: output.producer_intent_id,
    ordinal: Number(output.producer_ordinal), subject_id: embedId,
    output_kind: 'embed', output_version: version,
  }).forShare().first();
  // A revision output belongs to a later message's producer, not to the child's parent.
  const revision = Boolean(producer) && producer.primary_embed_id !== payload.parent_embed_id;
  if (revision) await requireChildRevisionHead(trx, embedId, actor, payload, version);
  if (!producer || !child || !['PENDING', 'COMPLETED'].includes(producer.state)
      || producer.invalidated_at || producer.hashed_user_id !== actor
      || producer.target_chat_id !== output.target_chat_id
      || producer.root_chat_id !== output.root_chat_id
      || output.hashed_user_id !== actor
      || payload.hashed_chat_id !== sha256(output.target_chat_id)
      || (!revision && payload.hashed_message_id !== sha256(producer.primary_message_id))
      || (payload.root_embed_id != null && payload.root_embed_id !== payload.parent_embed_id)) {
    fail(403, 'project_context_required');
  }
  const chat = chats.get(output.target_chat_id);
  const root = chats.get(output.root_chat_id);
  if (!chat || !root || chat.storage_state === 'deleting' || root.storage_state === 'deleting'
      || (chat.hashed_team_id ?? null) !== (producer.hashed_team_id ?? null)
      || (root.hashed_team_id ?? null) !== (chat.hashed_team_id ?? null)
      || (payload.hashed_team_id != null && payload.hashed_team_id !== chat.hashed_team_id)) {
    fail(403, 'project_context_required');
  }
  if (chat.hashed_team_id) {
    const team = await trx(TEAMS).where({
      hashed_team_id: chat.hashed_team_id, status: 'active',
    }).forShare().first();
    const membership = await trx(MEMBERSHIPS).where({
      hashed_team_id: chat.hashed_team_id, hashed_user_id: actor, status: 'active',
    }).forShare().first();
    if (!team || !membership || !['owner', 'admin', 'member'].includes(membership.role)) {
      fail(403, 'project_context_required');
    }
  } else if (chat.hashed_user_id !== actor || root.hashed_user_id !== actor) {
    fail(403, 'project_context_required');
  }
  return chat.hashed_team_id ?? null;
}

const directChatMarked = (chat) => chat && (
  (chat.chat_visibility != null && chat.chat_visibility !== 'team')
  || chat.participant_user_hashes != null || chat.participant_key_envelopes != null
);
const directJson = (value) => {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { fail(404, 'chat_not_found'); }
};
// A Direct-chat participant entry: key_id plus an OMDM1 copy and/or an OMDM2 copy
// (pq_key_id and encrypted_chat_key_v2 come together; v1 may be absent only with v2).
const DIRECT_ENVELOPE_KEYS = new Set(['key_id', 'encrypted_chat_key', 'pq_key_id',
  'encrypted_chat_key_v2', 'pq_confirmed']);
function isDirectEnvelope(envelope) {
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) return false;
  const keys = Object.keys(envelope);
  const hasV2 = envelope.encrypted_chat_key_v2 !== undefined;
  if (keys.some((key) => !DIRECT_ENVELOPE_KEYS.has(key))
    || typeof envelope.key_id !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(envelope.key_id)
    || hasV2 !== (envelope.pq_key_id !== undefined)
    || (envelope.pq_confirmed !== undefined && (!hasV2 || typeof envelope.pq_confirmed !== 'boolean'))) {
    return false;
  }
  const v1 = envelope.encrypted_chat_key;
  if (v1 === undefined || v1 === null) {
    if (!hasV2) return false;
  } else if (typeof v1 !== 'string' || !/^OMDM1\.[A-Za-z0-9._-]{16,16378}$/.test(v1)) {
    return false;
  }
  return !hasV2 || (typeof envelope.pq_key_id === 'string' && /^[0-9a-f]{64}$/.test(envelope.pq_key_id)
    && typeof envelope.encrypted_chat_key_v2 === 'string' && envelope.encrypted_chat_key_v2.length <= 4096
    && /^OMDM2\.[A-Za-z0-9_-]{16,}$/.test(envelope.encrypted_chat_key_v2));
}

function requireDirectParticipant(chat, actorHash) {
  if (!directChatMarked(chat)) return false;
  const participants = directJson(chat.participant_user_hashes);
  const envelopes = directJson(chat.participant_key_envelopes);
  if (chat.chat_visibility !== 'direct' || !chat.hashed_team_id
    || (chat.encrypted_chat_key != null && chat.encrypted_chat_key !== '')
    || !Array.isArray(participants) || participants.length !== 2
    || participants.some((hash) => typeof hash !== 'string' || !HEX_64_RE.test(hash))
    || new Set(participants).size !== 2
    || !envelopes || typeof envelopes !== 'object' || Array.isArray(envelopes)
    || Object.keys(envelopes).length !== 2
    || participants.some((hash) => !Object.hasOwn(envelopes, hash))
    || !participants.includes(actorHash)) fail(404, 'chat_not_found');
  for (const hash of participants) {
    const envelope = envelopes[hash];
    if (!isDirectEnvelope(envelope)) fail(404, 'chat_not_found');
  }
  return true;
}
async function requireLegacyChatWrite(trx, chat, actor) {
  if (!chat || chat.storage_state === 'deleting') fail(403, 'chat_write_denied');
  const direct = requireDirectParticipant(chat, actor);
  if (!chat.hashed_team_id) {
    if (chat.hashed_user_id !== actor) fail(403, 'chat_write_denied');
    return;
  }
  const team = await trx(TEAMS).where({ hashed_team_id: chat.hashed_team_id,
    status: 'active' }).forShare().first();
  const membership = await trx(MEMBERSHIPS).where({ hashed_team_id: chat.hashed_team_id,
    hashed_user_id: actor, status: 'active' }).forShare().first();
  if (!team || !membership
    || !(direct ? ['owner', 'admin', 'member', 'viewer'] : ['owner', 'admin', 'member']).includes(membership.role)) {
    fail(403, 'chat_write_denied');
  }
  return team;
}

/* Internal-only encrypted history write. Use the edit transaction's same lock,
 * including the initial lookup, so concurrent initialization cannot add rows
 * during an editor's complete-history check. Ciphertext is always immutable. */
export async function writeLegacyEmbedDiff(database, raw) {
  const input = exactFields(raw, new Set(['embed_id', 'actor_user_hash', 'row']),
    ['embed_id', 'actor_user_hash', 'row']);
  const embedId = boundedString(input.embed_id, 'invalid_embed_id', 512);
  // UUIDv5 is reserved for Project files and registered producer children. Only
  // an existing registered child head (which has a parent) may hold history.
  const reservedId = UUID_V5_RE.test(embedId);
  const actor = hexDigest(input.actor_user_hash, 'invalid_actor');
  const row = exactFields(input.row, HISTORY_FIELDS,
    ['version_number', 'encrypted_snapshot', 'encrypted_patch']);
  const version = safeInteger(row.version_number, 'invalid_version');
  if (version < 1 || version > 2147483647) fail(400, 'invalid_version');
  const snapshot = row.encrypted_snapshot === null ? null
    : boundedString(row.encrypted_snapshot, 'invalid_ciphertext', MAX_CIPHERTEXT_BYTES);
  const patch = row.encrypted_patch === null ? null
    : boundedString(row.encrypted_patch, 'invalid_ciphertext', MAX_CIPHERTEXT_BYTES);
  // Child image versions are full-replacement snapshots (no patch); checked against the head below.
  if ((version === 1 && (!snapshot || patch)) || (version > 1 && !patch && !snapshot)) fail(400, 'invalid_history');
  const createdAt = row.created_at == null ? Math.floor(Date.now() / 1000)
    : safeInteger(row.created_at, 'invalid_timestamp');
  if (createdAt <= 0) fail(400, 'invalid_timestamp');
  return database.transaction(async (trx) => {
    await lockIdentity(trx, `embed:${embedId}`);
    const heads = await trx(EMBEDS).where({ embed_id: embedId }).forUpdate().limit(2);
    const imageChild = heads.length === 1 && isRevisableMediaChild(embedId, heads[0]);
    if (reservedId && !imageChild) fail(403, 'project_context_required');
    if (heads.length !== 1 || heads[0].hashed_user_id !== actor) fail(403, 'embed_access_denied');
    const embed = heads[0];
    if (version > 1 && !patch && !imageChild) fail(400, 'invalid_history');
    // An image version row is written before (base N, next N+1) or after its head; never further ahead.
    if (imageChild && version > logicalEmbedVersion(embed.version_number) + 1) fail(400, 'invalid_version');
    if (await trx(PROJECT_ITEMS).where({ target_id_hash: sha256(embedId) })
      .whereIn('item_type', ['embed', 'upload']).first()) fail(403, 'project_context_required');
    if (embed.app_id === 'diagrams' && embed.skill_id === 'html' && version > 1) {
      fail(403, 'diagram_atomic_commit_required');
    }
    const chats = await trx(CHATS)
      .whereRaw("encode(digest(id::text, 'sha256'), 'hex') = ?", [embed.hashed_chat_id]).forShare().limit(2);
    if (chats.length !== 1 || (chats[0].hashed_team_id ?? null) !== (embed.hashed_team_id ?? null)) {
      fail(403, 'chat_write_denied');
    }
    const team = await requireLegacyChatWrite(trx, chats[0], actor);
    const existing = await trx(DIFFS).where({ embed_id: embedId, version_number: version }).forUpdate().limit(2);
    if (existing.length > 1) fail(409, 'ambiguous_history');
    if (existing.length && (existing[0].hashed_user_id !== actor
      || (existing[0].encrypted_snapshot ?? null) !== snapshot
      || (existing[0].encrypted_patch ?? null) !== patch
      || (row.created_at != null && Number(existing[0].created_at) !== createdAt))) {
      fail(409, 'immutable_version_mismatch');
    }
    if (!existing.length) {
      requireLegacyRevisionAllowed(team, embed);
      await trx(DIFFS).insert({ id: randomUUID(), embed_id: embedId,
        version_number: version, hashed_user_id: actor, encrypted_snapshot: snapshot,
        encrypted_patch: patch, created_at: createdAt, has_snapshot: snapshot !== null, has_patch: patch !== null });
    }
    return { embed_id: embedId, version_number: version, canonical_source: 'version_row',
      canonical_digest: sha256(JSON.stringify([snapshot, patch])), idempotent: existing.length === 1 };
  });
}

/* Internal-only first-party wrapper write. Share the head writer's database lock:
 * two missing-row lookups must never race into duplicate cryptographic identities. */
export async function writeLegacyEmbedKey(database, raw) {
  const input = exactFields(raw, new Set(['embed_id', 'actor_user_hash', 'wrapper']),
    ['embed_id', 'actor_user_hash', 'wrapper']);
  const embedId = boundedString(input.embed_id, 'invalid_embed_id', 512);
  const actor = hexDigest(input.actor_user_hash, 'invalid_actor');
  const wrapper = exactFields(input.wrapper, new Set(['hashed_embed_id', 'key_type',
    'hashed_chat_id', 'hashed_user_id', 'encrypted_embed_key', 'created_at']),
  ['hashed_embed_id', 'key_type', 'hashed_chat_id', 'hashed_user_id', 'encrypted_embed_key', 'created_at']);
  if (wrapper.hashed_embed_id !== sha256(embedId) || wrapper.hashed_user_id !== actor
    || !['master', 'chat'].includes(wrapper.key_type)
    || (wrapper.key_type === 'master' && wrapper.hashed_chat_id !== null)) fail(400, 'invalid_wrapper_scope');
  if (wrapper.key_type === 'chat') hexDigest(wrapper.hashed_chat_id, 'invalid_wrapper_scope');
  boundedString(wrapper.encrypted_embed_key, 'invalid_wrapper', MAX_CIPHERTEXT_BYTES);
  safeInteger(wrapper.created_at, 'invalid_wrapper');
  return database.transaction(async (trx) => {
    await lockIdentity(trx, `embed:${embedId}`);
    const heads = await trx(EMBEDS).where({ embed_id: embedId }).forUpdate().limit(2);
    if (heads.length !== 1 || heads[0].hashed_user_id !== actor
      || heads[0].hashed_embed_id !== wrapper.hashed_embed_id) fail(403, 'embed_access_denied');
    const embed = heads[0];
    if (await trx(PROJECT_ITEMS).where({ target_id_hash: sha256(embedId) })
      .whereIn('item_type', ['embed', 'upload']).first()) fail(403, 'project_context_required');
    if (wrapper.key_type === 'chat') {
      const chats = await trx(CHATS)
        .whereRaw("encode(digest(id::text, 'sha256'), 'hex') = ?", [wrapper.hashed_chat_id])
        .forShare().limit(2);
      if (chats.length !== 1) fail(403, 'chat_write_denied');
      await requireLegacyChatWrite(trx, chats[0], actor);
    }
    if (wrapper.key_type === 'master' && embed.hashed_team_id != null) {
      const sources = await trx(CHATS)
        .whereRaw("encode(digest(id::text, 'sha256'), 'hex') = ?", [embed.hashed_chat_id])
        .forShare().limit(2);
      if (sources.length !== 1 || sources[0].hashed_team_id !== embed.hashed_team_id) {
        fail(403, 'chat_write_denied');
      }
      await requireLegacyChatWrite(trx, sources[0], actor);
    }
    const scope = { hashed_embed_id: wrapper.hashed_embed_id, key_type: wrapper.key_type,
      hashed_chat_id: wrapper.hashed_chat_id };
    const rows = await trx(EMBED_KEYS).where(scope).forUpdate().limit(2);
    if (rows.length > 1) fail(409, 'embed_key_ambiguous');
    if (rows.length) {
      const row = rows[0];
      if (!row.id || row.hashed_user_id !== actor
        || row.hashed_project_id != null || row.hashed_team_id != null || row.hashed_plan_id != null) {
        fail(403, 'embed_key_owner_mismatch');
      }
      if (row.encrypted_embed_key !== wrapper.encrypted_embed_key) {
        await trx(EMBED_KEYS).where({ id: row.id }).update({ encrypted_embed_key: wrapper.encrypted_embed_key });
      }
    } else await trx(EMBED_KEYS).insert({ id: randomUUID(), ...wrapper });
    return { status: rows.length ? 'updated' : 'created', embed };
  });
}

/** UUIDv5(NIL, exact owner/chat/message hashes), shared with recovery fencing. */
function messageDeletionFenceId(actor, chatHash, messageHash) {
  const name = `message-delete:${actor}:${chatHash}:${messageHash}`;
  const bytes = createHash('sha1').update(Buffer.alloc(16)).update(name).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function assertMessageNotDeleted(trx, actor, scope) {
  const chatHash = scope?.hashed_chat_id;
  const messageHash = scope?.hashed_message_id;
  // Preserve unscoped legacy metadata; an existing canonical head is checked
  // independently, so omitting or replacing incoming scope cannot evade a fence.
  if (!HEX_64_RE.test(chatHash ?? '') || !HEX_64_RE.test(messageHash ?? '')) return;
  const fence = await trx(CHAT_DELETION_FENCES).where({
    id: messageDeletionFenceId(actor, chatHash, messageHash), scope: 'message',
    hashed_user_id: actor, hashed_message_id: messageHash,
  }).forShare().first();
  if (fence && typeof fence.chat_id === 'string' && sha256(fence.chat_id) === chatHash) {
    fail(409, 'message_output_deleted');
  }
}

/** Promote only server-registered dependencies after the canonical write gates pass.
 * The binding is internal-only, supplied from trusted producer metadata; it is
 * never a client key grant. Historical ledger entries remain retained separately.
 */
async function promoteAuthoredAssetReferences(trx, binding, embedId, actor) {
  if (binding === null) return;
  const claim = await trx(LEGACY_BATCH_CLAIMS).where({ task_identity: binding.task_identity })
    .forShare().first();
  if (!claim || !['CLAIMED', 'COMPLETED'].includes(claim.state)
    || claim.hashed_user_id !== actor || typeof claim.actor_user_id !== 'string'
    || sha256(claim.actor_user_id) !== actor) fail(409, 'authored_asset_claim_mismatch');
  let entries = claim.output_asset_references;
  if (typeof entries === 'string') {
    try { entries = JSON.parse(entries); } catch { fail(409, 'authored_asset_ledger_invalid'); }
  }
  if (!Array.isArray(entries) || entries.length > 128
    || Buffer.byteLength(JSON.stringify(entries), 'utf8') > 512 * 1024) {
    fail(409, 'authored_asset_ledger_invalid');
  }
  const candidates = entries.filter((entry) => entry && entry.embed_id === embedId
    && entry.output_version === binding.output_version);
  if (candidates.length !== 1) fail(409, 'authored_asset_binding_mismatch');
  const entry = exactFields(candidates[0], new Set(['embed_id', 'output_version',
    'target_chat_id', 'hashed_chat_id', 'hashed_message_id', 'parent_embed_id',
    'content_commitment', 's3_file_keys']), ['embed_id', 'output_version',
    'target_chat_id', 'hashed_chat_id', 'hashed_message_id', 'parent_embed_id',
    'content_commitment', 's3_file_keys']);
  const embed = await trx(EMBEDS).where({ embed_id: embedId }).forUpdate().first();
  if (!embed || embed.hashed_user_id !== actor
    || logicalEmbedVersion(embed.version_number) !== binding.output_version
    || entry.content_commitment !== binding.content_commitment
    || typeof entry.target_chat_id !== 'string' || !entry.target_chat_id
    || sha256(entry.target_chat_id) !== entry.hashed_chat_id
    || embed.hashed_chat_id !== entry.hashed_chat_id
    || embed.hashed_message_id !== entry.hashed_message_id
    || (embed.parent_embed_id ?? null) !== entry.parent_embed_id
    || !HEX_64_RE.test(entry.hashed_message_id ?? '')
    || typeof embed.encrypted_content !== 'string' || !embed.encrypted_content
    || typeof embed.encrypted_type !== 'string' || !embed.encrypted_type
    || (embed.hashed_team_id ?? null) !== (claim.hashed_team_id ?? null)) {
    fail(409, 'authored_asset_binding_mismatch');
  }
  const chat = await trx(CHATS).where({ id: entry.target_chat_id }).forShare().first();
  if ((chat?.hashed_team_id ?? null) !== (claim.hashed_team_id ?? null)) {
    fail(409, 'authored_asset_binding_mismatch');
  }
  await requireLegacyChatWrite(trx, chat, actor);
  // null is legacy/no metadata; [] explicitly clears the current version's refs.
  if (entry.s3_file_keys === null) return;
  if (!Array.isArray(entry.s3_file_keys) || entry.s3_file_keys.length > 64) {
    fail(409, 'authored_asset_ledger_invalid');
  }
  const seen = new Set();
  for (const ref of entry.s3_file_keys) {
    exactFields(ref, new Set(['bucket', 'key']), ['bucket', 'key']);
    if (ref.bucket !== 'chatfiles' || typeof ref.key !== 'string' || !ref.key.trim()
      || Array.from(ref.key).length > 4096 || seen.has(ref.key)) {
      fail(409, 'authored_asset_ledger_invalid');
    }
    seen.add(ref.key);
  }
  await trx(EMBEDS).where({ id: embed.id }).update({ s3_file_keys: JSON.stringify(entry.s3_file_keys) });
}

/** Serialize a legacy client ciphertext write with Project revision publication. */
export async function writeLegacyEmbed(database, raw) {
  const input = exactFields(raw, new Set(['embed_id', 'actor_user_hash', 'payload', 'bundle_context',
    'canonical_metadata_enrichment', 'canonical_precondition', 'authored_asset_binding',
    'server_owned_refresh']), [
    'embed_id', 'actor_user_hash', 'payload',
  ]);
  // Internal marker for a server-issued thumbnail/run-status refresh of a linked
  // application or test-result embed; file links never accept it.
  const serverRefresh = validateServerOwnedRefresh(input.server_owned_refresh);
  const embedId = boundedString(input.embed_id, 'invalid_embed_id', 512);
  const actor = hexDigest(input.actor_user_hash, 'invalid_actor');
  const payload = exactFields(input.payload, LEGACY_EMBED_FIELDS, [
    'embed_id', 'hashed_user_id',
  ]);
  if (payload.embed_id !== embedId) fail(400, 'invalid_embed_id');
  if ('version_number' in payload) logicalEmbedVersion(payload.version_number, 400);
  let assetBinding = null;
  if (input.authored_asset_binding !== undefined) {
    assetBinding = exactFields(input.authored_asset_binding,
      new Set(['task_identity', 'embed_id', 'output_version', 'content_commitment']),
      ['task_identity', 'embed_id', 'output_version', 'content_commitment']);
    hexDigest(assetBinding.task_identity, 'invalid_authored_asset_binding');
    hexDigest(assetBinding.content_commitment, 'invalid_authored_asset_binding');
    logicalEmbedVersion(assetBinding.output_version, 400);
    if (assetBinding.embed_id !== embedId || assetBinding.output_version == null) {
      fail(400, 'invalid_authored_asset_binding');
    }
  }

  let precondition = null;
  if ('canonical_precondition' in input) {
    precondition = exactFields(input.canonical_precondition,
      new Set(['version', 'ciphertext_sha256']), ['version', 'ciphertext_sha256']);
    if (precondition.version !== null || precondition.ciphertext_sha256 !== null) {
      if (precondition.version === null) fail(400, 'invalid_canonical_precondition');
      logicalEmbedVersion(precondition.version, 400);
      hexDigest(precondition.ciphertext_sha256, 'invalid_canonical_precondition');
    }
  }
  let enrichment = null;
  if ('canonical_metadata_enrichment' in input) {
    enrichment = exactFields(input.canonical_metadata_enrichment,
      new Set(['expected_version', 'expected_ciphertext_sha256']),
      ['expected_version', 'expected_ciphertext_sha256']);
    if (safeInteger(enrichment.expected_version, 'invalid_enrichment_version') < 1) {
      fail(400, 'invalid_enrichment_version');
    }
    hexDigest(enrichment.expected_ciphertext_sha256, 'invalid_enrichment_digest');
    if (input.bundle_context !== undefined) fail(400, 'invalid_enrichment_context');
    for (const field of ENRICHMENT_FIELDS) {
      if (!(field in payload)) continue;
      if (field === 'file_path') boundedString(payload[field], 'invalid_enrichment_metadata', 4096);
      else hexDigest(payload[field], 'invalid_enrichment_metadata');
    }
    if (![...ENRICHMENT_FIELDS].some((field) => field in payload)) {
      fail(400, 'invalid_enrichment_metadata');
    }
  }
  let bundle = null;
  if (input.bundle_context !== undefined) {
    bundle = exactFields(input.bundle_context, new Set([
      'chat_id', 'message_id', 'hashed_team_id', 'allow_new_personal_chat', 'preflight_id',
      'key_wrappers', 'recovery_record_id',
    ]), ['chat_id', 'message_id', 'hashed_team_id', 'allow_new_personal_chat', 'key_wrappers']);
    boundedString(bundle.chat_id, 'invalid_bundle_chat', 128);
    boundedString(bundle.message_id, 'invalid_bundle_message', 255);
    if (bundle.hashed_team_id !== null) hexDigest(bundle.hashed_team_id, 'invalid_bundle_team');
    if (typeof bundle.allow_new_personal_chat !== 'boolean') fail(400, 'invalid_bundle_scope');
    if (bundle.preflight_id != null) boundedString(bundle.preflight_id, 'invalid_bundle_preflight', 128);
    if (payload.hashed_user_id !== actor || payload.hashed_chat_id !== sha256(bundle.chat_id)
      || payload.hashed_message_id !== sha256(bundle.message_id)
      || (payload.hashed_team_id != null && payload.hashed_team_id !== bundle.hashed_team_id)
      || typeof payload.encrypted_content !== 'string' || !payload.encrypted_content
      || typeof payload.encrypted_type !== 'string' || !payload.encrypted_type) {
      fail(400, 'bundle_identity_mismatch');
    }
    if (!Array.isArray(bundle.key_wrappers) || bundle.key_wrappers.length !== 2) {
      fail(400, 'bundle_wrappers_missing');
    }
    const seenTypes = new Set();
    bundle.key_wrappers = bundle.key_wrappers.map((rawWrapper) => {
      const wrapper = exactFields(rawWrapper, new Set([
        'hashed_embed_id', 'hashed_user_id', 'hashed_chat_id', 'key_type',
        'encrypted_embed_key', 'created_at',
      ]), ['hashed_embed_id', 'hashed_user_id', 'hashed_chat_id', 'key_type',
        'encrypted_embed_key', 'created_at']);
      if (!['master', 'chat'].includes(wrapper.key_type) || seenTypes.has(wrapper.key_type)
        || wrapper.hashed_embed_id !== sha256(embedId) || wrapper.hashed_user_id !== actor
        || wrapper.hashed_chat_id !== (wrapper.key_type === 'chat' ? sha256(bundle.chat_id) : null)) {
        fail(400, 'bundle_wrapper_scope_mismatch');
      }
      seenTypes.add(wrapper.key_type);
      boundedString(wrapper.encrypted_embed_key, 'invalid_bundle_wrapper', MAX_CIPHERTEXT_BYTES);
      safeInteger(wrapper.created_at, 'invalid_bundle_wrapper');
      return wrapper;
    });
    if (!seenTypes.has('master') || !seenTypes.has('chat')) fail(400, 'bundle_wrappers_missing');
  }
  // The WebSocket handler validates the client ciphertext before this request.
  // Keep the transaction boundary fail closed if another internal caller appears.
  if (payload.encryption_mode === 'vault'
    || (typeof payload.encrypted_content === 'string'
      && payload.encrypted_content.startsWith('vault:v1:'))) {
    fail(400, 'invalid_ciphertext');
  }
  const catalogFields = [
    'app_id', 'skill_id', 'hashed_team_id', 'workspace_origin', 'root_embed_id',
  ];
  const hasCatalogContext = catalogFields.some((field) => payload[field] != null);
  if (hasCatalogContext && !enrichment) {
    // Registered skill IDs include hyphens; app IDs retain their existing grammar.
    const appCatalogId = /^[a-z][a-z0-9_]{0,63}$/;
    const skillCatalogId = /^[a-z][a-z0-9_-]{0,63}$/;
    if (typeof payload.app_id !== 'string' || !appCatalogId.test(payload.app_id)
      || typeof payload.skill_id !== 'string' || !skillCatalogId.test(payload.skill_id)
      || (payload.hashed_team_id != null && !HEX_64_RE.test(payload.hashed_team_id))
      || (payload.workspace_origin != null && payload.workspace_origin !== 'chat')
      || payload.root_embed_id !== (payload.parent_embed_id || embedId)) {
      fail(400, 'invalid_catalog_context');
    }
  }
  const storedPayload = { ...payload };
  for (const field of ['embed_ids', 'shared_with_users', 's3_file_keys']) {
    if (storedPayload[field] != null) storedPayload[field] = JSON.stringify(storedPayload[field]);
  }
  return database.transaction(async (trx) => {
    // All canonical writes share the account fence with message deletion,
    // including late ordinary v4 client stores after producer metadata release.
    // Keep account -> claim -> embed/chat ordering for bound writes as well.
    await lockIdentity(trx, `account-recovery:${actor}`);
    if (await trx(ACCOUNT_FENCES).where({ id: actor }).forShare().first()) {
      fail(403, 'project_context_required');
    }
    await assertMessageNotDeleted(trx, actor, payload);
    if (assetBinding !== null) {
      await trx(LEGACY_BATCH_CLAIMS).where({ task_identity: assetBinding.task_identity })
        .forShare().first();
    }
    await lockIdentity(trx, `embed:${embedId}`);
    let bundlePreflightState = null;
    if (bundle) {
      const chat = await trx(CHATS).where({ id: bundle.chat_id }).forUpdate().first();
      if (chat) {
        if (chat.storage_state === 'deleting'
          || (chat.hashed_team_id ?? null) !== bundle.hashed_team_id
          || (!bundle.hashed_team_id && chat.hashed_user_id !== actor)) {
          fail(403, 'bundle_chat_scope_mismatch');
        }
        if (!bundle.hashed_team_id) requireDirectParticipant(chat, actor);
        if (bundle.hashed_team_id) {
          try { await requireLegacyChatWrite(trx, chat, actor); }
          catch (error) {
            if (error instanceof ProtocolError) fail(403, 'bundle_team_write_denied');
            throw error;
          }
        }
      } else if (bundle.hashed_team_id || bundle.preflight_id != null
        || !bundle.allow_new_personal_chat) {
        fail(403, 'bundle_chat_scope_mismatch');
      }
      if (bundle.recovery_record_id != null) {
        boundedString(bundle.recovery_record_id, 'invalid_recovery_record', 128);
        const output = await trx(RECOVERY_OUTPUTS).where({ id: bundle.recovery_record_id,
          hashed_user_id: actor, subject_id: embedId, target_chat_id: bundle.chat_id,
          output_kind: 'embed', output_version: 1, state: 'PENDING' }).whereNull('deleted_at').forShare().first();
        if (!output || payload.parent_embed_id != null || logicalEmbedVersion(payload.version_number, 400) !== 1
          || (output.root_hashed_team_id ?? null) !== bundle.hashed_team_id) {
          fail(403, 'recovery_bundle_scope_mismatch');
        }
        const root = await trx(CHATS).where({ id: output.root_chat_id }).forShare().first();
        if (!root || (root.hashed_team_id ?? null) !== (output.root_hashed_team_id ?? null)) {
          fail(403, 'recovery_bundle_scope_mismatch');
        }
        await requireLegacyChatWrite(trx, root, actor);
      }
      if (bundle.preflight_id != null) {
        const preflight = await trx(PREFLIGHTS).where({ id: bundle.preflight_id }).forShare().first();
        if (!preflight || preflight.hashed_user_id !== actor
          || preflight.chat_id !== bundle.chat_id
          || preflight.user_message_id !== bundle.message_id
          || preflight.deletion_invalidated_at != null
          || !['PREPARED', 'ENQUEUED', 'RUNNING', 'TERMINAL'].includes(preflight.state)) {
          fail(403, 'bundle_preflight_mismatch');
        }
        bundlePreflightState = preflight.state;
      }
    }
    const links = await trx(PROJECT_ITEMS).where({ target_id_hash: sha256(embedId) })
      .whereIn('item_type', ['embed', 'upload']);
    const refreshLinked = links.length > 0 && linksAdmitServerOwnedRefresh(links, serverRefresh);
    if (links.length && !refreshLinked) fail(403, 'project_context_required');
    if (UUID_V5_RE.test(embedId)) {
      // CLI recovery carries no catalog context. Scope this row from the
      // verified current chat, never from a client-supplied Team claim.
      const teamHash = await requireRegisteredChildWrite(trx, embedId, actor,
        enrichment ? { ...payload, version_number: enrichment.expected_version } : payload);
      if (!enrichment) storedPayload.hashed_team_id = teamHash;
    }
    const embed = await trx(EMBEDS).where({ embed_id: embedId }).forUpdate().first();
    if (refreshLinked) {
      assertServerOwnedRefresh(embed, payload, serverRefresh, {
        bundle, enrichment, currentVersion: embed ? logicalEmbedVersion(embed.version_number) : 0,
      });
    }
    let preconditionMismatch = false;
    if (embed) {
      if (embed.hashed_user_id !== actor) fail(403, 'embed_access_denied');
      await assertMessageNotDeleted(trx, actor, embed);
      const currentVersion = logicalEmbedVersion(embed.version_number);
      if (precondition) {
        const currentCiphertext = embed.encrypted_content == null
          && embed.status === 'processing' && currentVersion === 1 ? '' : embed.encrypted_content;
        preconditionMismatch = precondition.version !== currentVersion
          || typeof currentCiphertext !== 'string'
          || precondition.ciphertext_sha256 !== sha256(currentCiphertext);
        if (preconditionMismatch) {
          // Only a byte-for-byte replay may survive a stale observation. It
          // still traverses the existing authorization/ACK gates below and
          // must never update caller-supplied metadata or replace wrappers.
          // Independently registered asset retention is promoted only after these gates.
          const exactReplay = !enrichment && Object.entries(storedPayload).every(([field, value]) => {
            if (field === 'version_number') return logicalEmbedVersion(value, 400) === currentVersion;
            if (['embed_ids', 'shared_with_users', 's3_file_keys'].includes(field)) {
              try {
                const existing = typeof embed[field] === 'string' ? JSON.parse(embed[field]) : embed[field];
                const proposed = typeof value === 'string' ? JSON.parse(value) : value;
                return stableJson(existing ?? null) === stableJson(proposed ?? null);
              } catch { return false; }
            }
            return (embed[field] ?? null) === (value ?? null);
          });
          if (!exactReplay) fail(409, 'canonical_precondition_mismatch');
        }
      }
      if (enrichment) {
        if (currentVersion !== enrichment.expected_version) {
          fail(409, 'canonical_metadata_version_conflict');
        }
        if (typeof embed.encrypted_content !== 'string'
          || sha256(embed.encrypted_content) !== enrichment.expected_ciphertext_sha256) {
          fail(409, 'canonical_metadata_ciphertext_conflict');
        }
        // Recheck current access from canonical scope. No client Team/catalog
        // claim can grant a metadata write, including after membership removal.
        if (embed.hashed_chat_id != null) {
          const chat = await trx(CHATS)
            .whereRaw("encode(digest(id::text, 'sha256'), 'hex') = ?", [embed.hashed_chat_id])
            .forShare().first();
          if (!chat || chat.storage_state === 'deleting'
            || (chat.hashed_team_id ?? null) !== (embed.hashed_team_id ?? null)) {
            fail(403, 'canonical_metadata_scope_denied');
          }
          if (chat.hashed_team_id) {
            const team = await trx(TEAMS).where({ hashed_team_id: chat.hashed_team_id,
              status: 'active' }).forShare().first();
            const membership = await trx(MEMBERSHIPS).where({ hashed_team_id: chat.hashed_team_id,
              hashed_user_id: actor, status: 'active' }).forShare().first();
            if (!team || !membership || !['owner', 'admin', 'member'].includes(membership.role)) {
              fail(403, 'canonical_metadata_scope_denied');
            }
          } else if (chat.hashed_user_id !== actor) fail(403, 'canonical_metadata_scope_denied');
        } else if (embed.hashed_team_id != null) fail(403, 'canonical_metadata_scope_denied');
        const additions = {};
        for (const [field, value] of Object.entries(storedPayload)) {
          if (field === 'embed_id') continue;
          if (field === 'version_number' && logicalEmbedVersion(value, 400) === currentVersion) continue;
          if (ENRICHMENT_FIELDS.has(field) && embed[field] == null) {
            additions[field] = value;
            continue;
          }
          if (['embed_ids', 'shared_with_users', 's3_file_keys'].includes(field)) {
            try {
              const existing = typeof embed[field] === 'string' ? JSON.parse(embed[field]) : embed[field];
              const incoming = typeof value === 'string' ? JSON.parse(value) : value;
              if (stableJson(existing ?? null) === stableJson(incoming ?? null)) continue;
            } catch { /* Invalid JSON cannot prove canonical equality. */ }
          }
          if ((embed[field] ?? null) !== (value ?? null)) fail(409, 'canonical_metadata_mismatch');
        }
        if (Object.keys(additions).length) await trx(EMBEDS).where({ id: embed.id }).update(additions);
        await promoteAuthoredAssetReferences(trx, assetBinding, embedId, actor);
        return { status: Object.keys(additions).length ? 'enriched' : 'idempotent', embed_id: embedId };
      }
      // Omitting the field does not write a revision: ordinary metadata updates
      // retain the locked head's version. Explicit legacy null still means v1.
      const incomingVersion = 'version_number' in storedPayload
        ? logicalEmbedVersion(storedPayload.version_number, 400) : currentVersion;
      const changesRevision = incomingVersion !== currentVersion
        || ['encrypted_content', 'encrypted_text_preview', 'encrypted_diff'].some((field) =>
          field in storedPayload && (storedPayload[field] ?? null) !== (embed[field] ?? null));
      if (changesRevision) {
        const team = embed.hashed_team_id && isLiveRevisionType(embed)
          ? await trx(TEAMS).where({ hashed_team_id: embed.hashed_team_id, status: 'active' }).forShare().first()
          : null;
        requireLegacyRevisionAllowed(team, embed);
      }
      // A typed recovery ACK binds this exact owner/chat/subject/version to the
      // ciphertext that was durably verified. A later legacy store_embed may
      // replay that ciphertext or update metadata, but must not silently
      // re-encrypt the same revision and invalidate the ACK receipt.
      const hasCiphertext = 'encrypted_content' in storedPayload;
      const hasEncryptedType = 'encrypted_type' in storedPayload;
      if (hasCiphertext || hasEncryptedType || incomingVersion !== currentVersion) {
        const acknowledged = await trx(RECOVERY_OUTPUTS).where({
          subject_id: embedId, hashed_user_id: actor, output_kind: 'embed',
          output_version: currentVersion, state: 'ACKNOWLEDGED',
        }).whereNull('deleted_at');
        const matchingAcks = acknowledged.filter((output) =>
          sha256(output.target_chat_id) === embed.hashed_chat_id);
        const currentAck = matchingAcks.length > 0;
        if (currentAck && incomingVersion !== currentVersion) {
          // A finished root may receive a later sealed revision. Keep the
          // acknowledged head immutable until an exact next-version output,
          // its old history, and both existing wrappers are durably present.
          // The client still verifies plaintext before the new ACK.
          // A generated child (images-generate revision) may advance the same
          // way under its unchanged parent, chat and creating message; its key
          // is wrapped by the parent, so the parent's wrappers must be present.
          // Only an images-generate image child (UUIDv5, parent, stored images
          // catalog marker) takes the child branch; every other child keeps 409.
          const childHead = isRevisableMediaChild(embedId, embed);
          const keyOwner = childHead ? embed.parent_embed_id : embedId;
          if (matchingAcks.some((output) =>
            output.canonical_digest !== sha256(embed.encrypted_content ?? ''))
            || bundle
            || (!childHead && embed.parent_embed_id != null)
            || (storedPayload.parent_embed_id ?? null) !== (embed.parent_embed_id ?? null)
            || (childHead && storedPayload.hashed_message_id !== embed.hashed_message_id)
            || (embed.root_embed_id != null && embed.root_embed_id !== keyOwner)
            || (storedPayload.root_embed_id != null && storedPayload.root_embed_id !== keyOwner)
            || (!childHead && UUID_V5_RE.test(embedId))
            || !Number.isSafeInteger(storedPayload.version_number)
            || incomingVersion !== currentVersion + 1
            || typeof storedPayload.encrypted_content !== 'string'
            || !storedPayload.encrypted_content
            || storedPayload.hashed_chat_id !== embed.hashed_chat_id
            || (storedPayload.hashed_team_id ?? null) !== (embed.hashed_team_id ?? null)
            || (hasEncryptedType && storedPayload.encrypted_type !== embed.encrypted_type)) {
            fail(409, 'acknowledged_embed_revision_immutable');
          }
          const candidates = await trx(RECOVERY_OUTPUTS).where({
            subject_id: embedId, hashed_user_id: actor, output_kind: 'embed',
            output_version: incomingVersion, state: 'PENDING',
          }).whereNull('deleted_at').forShare().limit(2);
          if (candidates.length !== 1 || !HEX_64_RE.test(candidates[0].sealed_payload_digest ?? '')
            || sha256(candidates[0].target_chat_id) !== embed.hashed_chat_id
            || (candidates[0].root_hashed_team_id ?? null) !== (embed.hashed_team_id ?? null)) {
            fail(409, 'acknowledged_embed_revision_immutable');
          }
          const output = candidates[0];
          const chat = await trx(CHATS).where({ id: output.target_chat_id }).forShare().first();
          const root = output.root_chat_id === output.target_chat_id ? chat
            : await trx(CHATS).where({ id: output.root_chat_id }).forShare().first();
          if (!chat || !root || chat.storage_state === 'deleting' || root.storage_state === 'deleting'
            || (chat.hashed_team_id ?? null) !== (embed.hashed_team_id ?? null)
            || (root.hashed_team_id ?? null) !== (embed.hashed_team_id ?? null)) {
            fail(409, 'acknowledged_embed_revision_immutable');
          }
          if (embed.hashed_team_id) {
            const team = await trx(TEAMS).where({
              hashed_team_id: embed.hashed_team_id, status: 'active',
            }).forShare().first();
            const member = await trx(MEMBERSHIPS).where({
              hashed_team_id: embed.hashed_team_id, hashed_user_id: actor, status: 'active',
            }).forShare().first();
            if (!team || !member || !['owner', 'admin', 'member'].includes(member.role)) {
              fail(409, 'acknowledged_embed_revision_immutable');
            }
          } else if (chat.hashed_user_id !== actor || root.hashed_user_id !== actor) {
            fail(409, 'acknowledged_embed_revision_immutable');
          }
          const history = await trx(DIFFS).where({
            embed_id: embedId, hashed_user_id: actor, version_number: currentVersion,
          }).forShare().first();
          const wrappers = await trx(EMBED_KEYS).where({
            hashed_embed_id: sha256(keyOwner), hashed_user_id: actor,
          }).forShare();
          const fullSnapshot = typeof history?.encrypted_snapshot === 'string' && history.encrypted_snapshot;
          // A root generated-application parent is a manifest of child file
          // embeds; each version replaces the whole manifest (a fuller file
          // list, a newer screenshot) and has no history kind, so no prior
          // history row can exist. The exact sealed next-version output and
          // both wrappers below still gate it; the previous ACK stays bound to
          // the superseded ciphertext.
          const applicationParent = !childHead && embed.parent_embed_id == null
            && embed.app_id === 'code' && embed.skill_id === 'application';
          if ((!applicationParent && !history) || (applicationParent ? false : childHead
            // Child image versions are full-replacement snapshots.
            ? !fullSnapshot || (currentVersion === 1 && history.encrypted_patch != null)
            : currentVersion === 1
              ? !fullSnapshot || history.encrypted_patch != null
              : typeof history.encrypted_patch !== 'string' || !history.encrypted_patch)
            || !wrappers.some((key) => key.key_type === 'master' && key.encrypted_embed_key)
            || !wrappers.some((key) => key.key_type === 'chat'
              && key.hashed_chat_id === embed.hashed_chat_id && key.encrypted_embed_key)) {
            fail(409, 'acknowledged_embed_revision_immutable');
          }
        }
        if (acknowledged.some((output) => sha256(output.target_chat_id) === embed.hashed_chat_id
          && (incomingVersion === currentVersion
            && ((hasCiphertext && (typeof storedPayload.encrypted_content !== 'string'
              || output.canonical_digest !== sha256(storedPayload.encrypted_content)))
            || (hasEncryptedType && storedPayload.encrypted_type !== embed.encrypted_type))))) {
          fail(409, 'acknowledged_embed_revision_immutable');
        }
      }
      if (bundle) {
        if (currentVersion !== 1) fail(409, 'bundle_head_advanced');
        for (const [field, value] of Object.entries(storedPayload)) {
          if (field === 'embed_id') continue;
          if (field === 'version_number' && logicalEmbedVersion(value, 400) === currentVersion) continue;
          if (['embed_ids', 'shared_with_users', 's3_file_keys'].includes(field)
            && value != null && embed[field] != null) {
            try {
              const existingJson = typeof embed[field] === 'string' ? JSON.parse(embed[field]) : embed[field];
              const proposedJson = typeof value === 'string' ? JSON.parse(value) : value;
              if (stableJson(existingJson) === stableJson(proposedJson)) continue;
            } catch { /* A malformed stored JSON value cannot prove an exact replay. */ }
          }
          if ((embed[field] ?? null) !== (value ?? null)) fail(409, 'bundle_head_mismatch');
        }
        await persistBundleWrappers(trx, embedId, actor, bundle.key_wrappers, preconditionMismatch);
        await promoteAuthoredAssetReferences(trx, assetBinding, embedId, actor);
        return { status: 'idempotent', embed_id: embedId };
      }
      if (embed.app_id === 'diagrams' && embed.skill_id === 'html'
        && (embed.status !== 'processing' || currentVersion !== 1
          || logicalEmbedVersion(payload.version_number, 400) !== 1)) {
        fail(409, 'chat_diagram_revision_required');
      }
      if (!Number.isSafeInteger(incomingVersion) || incomingVersion < currentVersion) {
        fail(409, 'legacy_embed_revision_conflict');
      }
      if (embed.workspace_origin === 'web_apps'
        || (embed.hashed_team_id != null && embed.hashed_team_id !== storedPayload.hashed_team_id)
        || (payload.app_id != null && embed.app_id != null && embed.app_id !== payload.app_id)
        || (payload.skill_id != null && embed.skill_id != null && embed.skill_id !== payload.skill_id)
        || (embed.workspace_origin === 'chat' && payload.app_id == null)
        || (embed.root_embed_id != null && payload.root_embed_id != null
          && embed.root_embed_id !== payload.root_embed_id)) {
        fail(403, 'embed_catalog_context_mismatch');
      }
      const updated = { ...storedPayload, hashed_user_id: actor, hashed_embed_id: sha256(embedId) };
      delete updated.embed_id;
      if (isRevisableMediaChild(embedId, embed) && 's3_file_keys' in updated) {
        // Every version of a generated image keeps its files viewable and
        // cleanable until the embed is deleted: any write (also a same-version
        // replay carrying a stale subset) only ever grows the stored key list.
        updated.s3_file_keys = JSON.stringify(unionFileKeys(embed.s3_file_keys, updated.s3_file_keys));
      }
      if (preconditionMismatch) {
        await promoteAuthoredAssetReferences(trx, assetBinding, embedId, actor);
        return { status: 'idempotent', embed_id: embedId };
      }
      await trx(EMBEDS).where({ id: embed.id }).update(updated);
      await promoteAuthoredAssetReferences(trx, assetBinding, embedId, actor);
      return { status: 'updated', embed_id: embedId };
    }
    if (enrichment) fail(409, 'canonical_metadata_head_missing');
    if (payload.hashed_user_id !== actor) fail(403, 'embed_access_denied');
    if (precondition && precondition.version !== null) fail(409, 'canonical_precondition_mismatch');
    if (bundle && bundlePreflightState === 'TERMINAL') fail(409, 'bundle_preflight_finished');
    await trx(EMBEDS).insert({
      id: randomUUID(), ...storedPayload, version_number: logicalEmbedVersion(storedPayload.version_number, 400),
      hashed_embed_id: sha256(embedId),
    });
    if (bundle) await persistBundleWrappers(trx, embedId, actor, bundle.key_wrappers);
    await promoteAuthoredAssetReferences(trx, assetBinding, embedId, actor);
    return { status: 'created', embed_id: embedId };
  });
}

async function persistBundleWrappers(trx, embedId, actor, wrappers, verifyOnly = false) {
  const embedHash = sha256(embedId);
  for (const wrapper of wrappers) {
    const scope = {
      hashed_embed_id: embedHash, key_type: wrapper.key_type,
      hashed_chat_id: wrapper.hashed_chat_id,
    };
    const existing = await trx(EMBED_KEYS).where(scope).forUpdate().limit(2);
    if (!Array.isArray(existing) || existing.length > 1) fail(409, 'bundle_wrapper_ambiguous');
    if (existing.length === 1) {
      if (existing[0].hashed_user_id !== actor
        || existing[0].hashed_project_id != null || existing[0].hashed_team_id != null
        || existing[0].hashed_plan_id != null
        || existing[0].encrypted_embed_key !== wrapper.encrypted_embed_key) {
        fail(409, 'bundle_wrapper_mismatch');
      }
      continue;
    }
    if (verifyOnly) fail(409, 'canonical_precondition_mismatch');
    await trx(EMBED_KEYS).insert({ id: randomUUID(), ...wrapper });
  }
}

async function authorize(trx, body) {
  const projectHash = sha256(body.project_id);
  const teamHash = body.team_id ? sha256(body.team_id) : null;
  await lockIdentity(trx, `project:${projectHash}`);
  const project = await trx(PROJECTS).where({ project_id: body.project_id }).forUpdate().first();
  if (!project || sha256(project.project_id) !== projectHash) fail(403, 'project_access_denied');

  let team;
  if (teamHash) {
    if (project.hashed_team_id !== teamHash || project.hashed_user_id != null) fail(403, 'project_access_denied');
    team = await trx(TEAMS).where({ hashed_team_id: teamHash, status: 'active' }).forShare().first();
    const membership = await trx(MEMBERSHIPS).where({
      hashed_team_id: teamHash,
      hashed_user_id: body.actor_user_hash,
      status: 'active',
    }).forShare().first();
    if (!team || !membership || !['owner', 'admin', 'member'].includes(membership.role)) {
      fail(403, 'project_access_denied');
    }
  } else if (project.hashed_user_id !== body.actor_user_hash || project.hashed_team_id != null) {
    fail(403, 'project_access_denied');
  }

  const itemWhere = {
    hashed_project_id: projectHash,
    target_id_hash: sha256(body.embed_id),
  };
  if (teamHash) itemWhere.hashed_team_id = teamHash;
  else itemWhere.hashed_user_id = body.actor_user_hash;
  const item = await trx(PROJECT_ITEMS).where(itemWhere).whereIn('item_type', ['embed', 'upload']).first();
  if (!item && !body.create) fail(403, 'project_item_access_denied');
  if (item && body.create && item.project_item_id !== body.create.project_item_id) {
    fail(409, 'project_item_identity_mismatch');
  }
  return { projectHash, teamHash, team, project, item };
}

function historiesMatch(existing, proposed) {
  return existing.encrypted_snapshot === proposed.encrypted_snapshot
    && existing.encrypted_patch === proposed.encrypted_patch
    && existing.created_at === proposed.created_at;
}

/**
 * Chat embed types whose client-authored revision may advance the head through
 * `commitChatDiagramRevision`, as stored `app_id`/`skill_id` pairs: HTML
 * diagrams, slide decks and sheets. Every other type keeps its own write path.
 */
const USER_REVISION_EMBED_TYPES = new Set(['diagrams/html', 'slides/deck', 'sheets/sheet']);

/**
 * Atomically publish a client-authored, client-encrypted revision of an
 * allowlisted chat-owned embed (see `USER_REVISION_EMBED_TYPES`). The wire and
 * table names keep their original diagram-only wording.
 */
export async function commitChatDiagramRevision(database, raw) {
  const input = exactFields(raw, new Set([
    'operation_id', 'embed_id', 'chat_id', 'team_id', 'expected_revision',
    'expected_content_hash', 'head', 'history_rows', 'actor_user_hash',
  ]), ['operation_id', 'embed_id', 'chat_id', 'expected_revision',
    'expected_content_hash', 'head', 'history_rows', 'actor_user_hash']);
  const operationId = boundedString(input.operation_id, 'invalid_operation_id', MAX_OPERATION_BYTES);
  if (!OPERATION_RE.test(operationId)) fail(400, 'invalid_operation_id');
  const embedId = boundedString(input.embed_id, 'invalid_embed_id', 512);
  if (UUID_V5_RE.test(embedId)) fail(403, 'project_context_required');
  const chatId = boundedString(input.chat_id, 'invalid_chat_id', 512);
  const actor = hexDigest(input.actor_user_hash, 'invalid_actor');
  const teamHash = input.team_id == null ? null
    : sha256(boundedString(input.team_id, 'invalid_team_id', 512));
  const expectedRevision = safeInteger(input.expected_revision, 'invalid_expected_revision');
  if (expectedRevision < 1) fail(400, 'invalid_expected_revision');
  const expectedHash = hexDigest(input.expected_content_hash, 'invalid_content_hash');
  const head = exactFields(input.head, new Set([
    'encrypted_content', 'encrypted_text_preview', 'content_hash', 'status', 'updated_at',
  ]), ['encrypted_content', 'content_hash', 'status', 'updated_at']);
  const nextHead = {
    encrypted_content: boundedString(head.encrypted_content, 'invalid_ciphertext', MAX_CIPHERTEXT_BYTES),
    content_hash: hexDigest(head.content_hash, 'invalid_content_hash'),
    status: boundedString(head.status, 'invalid_status', 64),
    updated_at: safeInteger(head.updated_at, 'invalid_timestamp'),
  };
  if (nextHead.status !== 'finished') fail(400, 'invalid_status');
  if ('encrypted_text_preview' in head) {
    nextHead.encrypted_text_preview = optionalCiphertext(head.encrypted_text_preview);
  }
  const history = validateHistoryRows(input.history_rows, expectedRevision + 1);
  const body = { operation_id: operationId, embed_id: embedId, chat_id: chatId,
    team_id: input.team_id ?? null, expected_revision: expectedRevision,
    expected_content_hash: expectedHash, head: nextHead, history_rows: history,
    actor_user_hash: actor };
  const digest = payloadDigest(body);
  const identity = sha256(`${embedId}\0${operationId}`);
  return database.transaction(async (trx) => {
    await lockIdentity(trx, `embed:${embedId}`);
    const chat = await trx(CHATS).where({ id: chatId }).forShare().first();
    if (!chat || chat.storage_state === 'deleting'
      || (chat.hashed_team_id ?? null) !== teamHash) fail(403, 'chat_access_denied');
    if (teamHash) {
      const team = await trx(TEAMS).where({ hashed_team_id: teamHash, status: 'active' }).forShare().first();
      const membership = await trx(MEMBERSHIPS).where({
        hashed_team_id: teamHash, hashed_user_id: actor, status: 'active',
      }).forShare().first();
      if (!team || !membership || !['owner', 'admin', 'member'].includes(membership.role)) {
        fail(403, 'chat_access_denied');
      }
    } else if (chat.hashed_user_id !== actor) fail(403, 'chat_access_denied');
    const linked = await trx(PROJECT_ITEMS).where({ target_id_hash: sha256(embedId) })
      .whereIn('item_type', ['embed', 'upload']).first();
    if (linked) fail(403, 'project_context_required');
    const embed = await trx(EMBEDS).where({ embed_id: embedId }).forUpdate().first();
    if (!embed || embed.hashed_chat_id !== sha256(chatId)
      || (embed.hashed_team_id ?? null) !== teamHash
      || (!teamHash && embed.hashed_user_id !== actor)
      || !USER_REVISION_EMBED_TYPES.has(`${embed.app_id}/${embed.skill_id}`)
      || ![null, undefined, 'chat'].includes(embed.workspace_origin)
      || (embed.root_embed_id != null && embed.root_embed_id !== embedId)
      || embed.encryption_mode !== 'client') fail(403, 'diagram_access_denied');
    const receipt = await trx('chat_diagram_revision_commits')
      .where({ commit_identity: identity }).first();
    if (receipt) {
      if (receipt.payload_digest !== digest) fail(409, 'operation_payload_mismatch');
      return { status: 'committed', operation_id: operationId, embed_id: embedId,
        current_revision: receipt.committed_revision,
        current_content_hash: receipt.content_hash, idempotent: true };
    }
    const currentRevision = Number(embed.version_number ?? 1);
    if (!Number.isSafeInteger(currentRevision) || currentRevision < 1) fail(409, 'invalid_current_revision');
    if (currentRevision !== expectedRevision || embed.content_hash !== expectedHash) {
      return { status: 'conflict', operation_id: operationId, embed_id: embedId,
        current_revision: currentRevision, current_content_hash: embed.content_hash ?? null };
    }
    const versions = history.map((row) => row.version_number);
    const existing = await trx(DIFFS).where({ embed_id: embedId }).whereIn('version_number', versions);
    const byVersion = new Map(existing.map((row) => [row.version_number, row]));
    for (const row of history) {
      const previous = byVersion.get(row.version_number);
      if (previous && !historiesMatch(previous, row)) fail(409, 'immutable_history_mismatch');
      if (!previous) await trx(DIFFS).insert({
        id: randomUUID(), embed_id: embedId, hashed_user_id: embed.hashed_user_id,
        ...row, has_snapshot: row.encrypted_snapshot !== null,
        has_patch: row.encrypted_patch !== null,
      });
    }
    const count = await trx(DIFFS).where({ embed_id: embedId })
      .where('version_number', '<=', expectedRevision + 1).count({ count: '*' }).first();
    if (Number(count?.count ?? 0) !== expectedRevision + 1) fail(409, 'incomplete_history');
    await trx(EMBEDS).where({ id: embed.id }).update({
      ...nextHead, version_number: expectedRevision + 1,
    });
    await trx('chat_diagram_revision_commits').insert({
      id: randomUUID(), operation_id: operationId, commit_identity: identity,
      embed_id: embedId, hashed_chat_id: sha256(chatId), hashed_team_id: teamHash,
      actor_user_hash: actor, payload_digest: digest,
      expected_revision: expectedRevision, committed_revision: expectedRevision + 1,
      content_hash: nextHead.content_hash, created_at: Math.floor(Date.now() / 1000),
    });
    return { status: 'committed', operation_id: operationId, embed_id: embedId,
      current_revision: expectedRevision + 1,
      current_content_hash: nextHead.content_hash, idempotent: false };
  });
}

/**
 * Content-free stage clock for one commit: stage names and integer
 * milliseconds since the request began, never ids or payload values.
 */
export function stageClock() {
  const started = performance.now();
  const stages = {};
  return {
    stages,
    mark(name) { stages[name] = Math.round(performance.now() - started); },
  };
}

const NO_CLOCK = { mark() {} };

export async function commitEmbedRevision(database, raw, clock = NO_CLOCK) {
  const body = validateRequest(raw);
  const digest = payloadDigest(body);
  const commitIdentity = sha256(`${body.embed_id}\0${body.operation_id}`);
  clock.mark('validated');
  const result = await database.transaction(async (trx) => {
    clock.mark('transaction_open');
    const scope = await authorize(trx, body);
    clock.mark('authorized');
    await lockIdentity(trx, `embed:${body.embed_id}`);
    clock.mark('identity_locked');
    const receipt = await trx(RECEIPTS).where({ commit_identity: commitIdentity }).first();
    if (receipt) {
      if (receipt.payload_digest !== digest) fail(409, 'operation_payload_mismatch');
      return {
        status: 'committed', operation_id: body.operation_id, embed_id: body.embed_id,
        current_revision: receipt.committed_revision, idempotent: true,
      };
    }
    if (scope.team?.rotation_pending) fail(409, 'team_key_rotation_pending');

    let embed = await trx(EMBEDS).where({ embed_id: body.embed_id }).forUpdate().first();
    clock.mark('head_locked');
    if (!embed && !body.create) fail(404, 'embed_not_found');
    if (embed && !scope.teamHash && embed.hashed_user_id !== body.actor_user_hash) {
      fail(403, 'embed_access_denied');
    }

    // Linked Project uploads could omit the stored version. Hosted readers open
    // these existing heads as revision 1. Reserve revision 0 for creation.
    const currentRevision = embed ? (embed.version_number ?? 1) : 0;
    if (!Number.isSafeInteger(currentRevision) || currentRevision < 0) fail(409, 'invalid_current_revision');
    if (currentRevision !== body.expected_revision) {
      return {
        status: 'conflict', operation_id: body.operation_id, embed_id: body.embed_id,
        current_revision: currentRevision,
      };
    }
    const newRevision = currentRevision + 1;
    const nextHistory = body.history_rows.find((row) => row.version_number === newRevision);
    const epochFramed = requireRevisionCipherEpoch(scope.team, embed?.encrypted_content, [
      body.head.encrypted_content, body.head.encrypted_text_preview, body.head.encrypted_diff,
      nextHistory.encrypted_snapshot, nextHistory.encrypted_patch,
    ], true);
    if (!embed) {
      const initial = body.history_rows.find((row) => row.version_number === 1);
      if (!initial || !body.create) fail(400, 'invalid_create');
      const createdAt = initial.created_at;
      const hashedEmbedId = sha256(body.embed_id);
      await trx(EMBEDS).insert({
        id: randomUUID(), embed_id: body.embed_id, hashed_embed_id: hashedEmbedId,
        hashed_chat_id: sha256(body.chat_id), encrypted_type: body.create.encrypted_type,
        status: body.head.status ?? 'finished', hashed_user_id: body.actor_user_hash,
        is_private: true, is_shared: false, encrypted_content: body.head.encrypted_content,
        encrypted_text_preview: body.head.encrypted_text_preview ?? null,
        encrypted_diff: body.head.encrypted_diff ?? null, version_number: 1,
        encryption_mode: 'client', created_at: createdAt,
        updated_at: body.head.updated_at ?? createdAt,
      });
      await trx(PROJECT_ITEMS).insert({
        id: randomUUID(), project_item_id: body.create.project_item_id,
        hashed_project_id: scope.projectHash, hashed_folder_id: null,
        hashed_user_id: scope.teamHash ? null : body.actor_user_hash,
        hashed_team_id: scope.teamHash, attached_by_user_hash: body.actor_user_hash,
        item_type: 'embed', target_id_hash: hashedEmbedId,
        target_id_encrypted: body.create.target_id_encrypted,
        encrypted_display_name: body.create.encrypted_display_name,
        encrypted_note: null, encrypted_metadata: body.create.encrypted_metadata,
        deleted_target_state: null, created_at: createdAt, updated_at: createdAt,
        position: 0,
      });
      await trx(PROJECTS).where({ id: scope.project.id }).increment('item_count', 1);
      for (const wrapper of body.create.key_wrappers) {
        await trx(EMBED_KEYS).insert({
          id: randomUUID(), hashed_embed_id: hashedEmbedId,
          key_type: wrapper.key_type,
          hashed_chat_id: wrapper.key_type === 'chat' ? sha256(body.chat_id) : null,
          hashed_project_id: wrapper.key_type === 'project' ? scope.projectHash : null,
          hashed_plan_id: null, hashed_team_id: null, team_key_epoch: null,
          encrypted_embed_key: wrapper.encrypted_embed_key,
          hashed_user_id: body.actor_user_hash, created_at: wrapper.created_at,
        });
      }
      if (body.sandbox_media) {
        const media = body.sandbox_media;
        await trx(UPLOAD_FILES).insert({
          id: randomUUID(), embed_id: body.embed_id, user_id: media.user_id,
          content_hash: media.ciphertext_sha256, original_filename: 'project-video.mp4',
          content_type: 'video/mp4', file_size_bytes: media.size_bytes,
          s3_base_url: media.base_url, created_at: createdAt,
          files_metadata: JSON.stringify({original: {
            s3_key: media.object_key, active_region: media.region, mime_type: 'video/mp4',
            encryption: 'aes-gcm-nonce-prefixed-v1', size_bytes: media.size_bytes,
          }}),
        });
      }
      embed = {
        id: null, embed_id: body.embed_id, hashed_user_id: body.actor_user_hash,
        version_number: 1,
      };
    } else if (body.create) {
      return {
        status: 'conflict', operation_id: body.operation_id, embed_id: body.embed_id,
        current_revision: currentRevision,
      };
    }
    const proposedVersions = new Set(body.history_rows.map((row) => row.version_number));
    const existingRows = await trx(DIFFS).where({ embed_id: body.embed_id })
      .whereIn('version_number', [...proposedVersions]);
    const existingByVersion = new Map(existingRows.map((row) => [row.version_number, row]));
    for (const row of body.history_rows) {
      const existing = existingByVersion.get(row.version_number);
      if (existing && !historiesMatch(existing, row)) fail(409, 'immutable_history_mismatch');
      if (!existing) {
        await trx(DIFFS).insert({
          id: randomUUID(), embed_id: body.embed_id, hashed_user_id: embed.hashed_user_id,
          ...row, has_snapshot: row.encrypted_snapshot !== null,
          has_patch: row.encrypted_patch !== null,
        });
      }
    }
    clock.mark('history_written');
    const historyCount = await trx(DIFFS).where({ embed_id: body.embed_id })
      .where('version_number', '<=', newRevision).count({ count: '*' }).first();
    if (Number(historyCount?.count ?? 0) !== newRevision) fail(409, 'incomplete_history');
    clock.mark('history_counted');

    if (embed.id !== null) {
      const head = { ...body.head, version_number: newRevision };
      if (epochFramed) {
        head.encrypted_text_preview ??= null;
        head.encrypted_diff ??= null;
      }
      await trx(EMBEDS).where({ id: embed.id }).update(head);
    }
    await trx(RECEIPTS).insert({
      id: randomUUID(), operation_id: body.operation_id, commit_identity: commitIdentity,
      embed_id: body.embed_id,
      hashed_project_id: scope.projectHash, hashed_team_id: scope.teamHash,
      actor_user_hash: body.actor_user_hash, hashed_chat_id: sha256(body.chat_id),
      proposal_digest: body.proposal_digest, payload_digest: digest,
      expected_revision: body.expected_revision, committed_revision: newRevision,
      created_at: Math.floor(Date.now() / 1000),
    });
    clock.mark('receipt_written');
    return {
      status: 'committed', operation_id: body.operation_id, embed_id: body.embed_id,
      current_revision: newRevision, idempotent: false,
    };
  });
  clock.mark('committed');
  return result;
}

/** Attach one immutable client-encrypted checkpoint without changing the revision graph. */
export async function publishEmbedSnapshot(database, raw) {
  const input = exactFields(raw, new Set([
    'embed_id', 'version_number', 'expected_revision', 'encrypted_snapshot',
    'operation_id', 'actor_user_hash', 'project_id', 'team_id',
  ]), ['embed_id', 'version_number', 'expected_revision', 'encrypted_snapshot', 'operation_id', 'actor_user_hash']);
  const embedId = boundedString(input.embed_id, 'invalid_embed_id', 512);
  const version = safeInteger(input.version_number, 'invalid_version');
  const expectedRevision = safeInteger(input.expected_revision, 'invalid_expected_revision');
  const ciphertext = boundedString(input.encrypted_snapshot, 'invalid_ciphertext', MAX_CIPHERTEXT_BYTES);
  const operationId = boundedString(input.operation_id, 'invalid_operation_id', MAX_OPERATION_BYTES);
  if (!OPERATION_RE.test(operationId) || version < 2 || version > expectedRevision) {
    fail(400, 'invalid_snapshot');
  }
  const actor = hexDigest(input.actor_user_hash, 'invalid_actor');
  const projectId = input.project_id == null ? null : boundedString(input.project_id, 'invalid_project_id', 512);
  const teamId = input.team_id == null ? null : boundedString(input.team_id, 'invalid_team_id', 512);
  if (teamId && !projectId) fail(400, 'invalid_project_id');
  const digest = sha256(ciphertext);
  return database.transaction(async (trx) => {
    if (projectId) {
      await authorize(trx, {
        project_id: projectId, team_id: teamId, actor_user_hash: actor,
        embed_id: embedId, create: null,
      });
    } else {
      const linked = await trx(PROJECT_ITEMS).where({ target_id_hash: sha256(embedId) })
        .whereIn('item_type', ['embed', 'upload']).first();
      if (linked) fail(403, 'project_context_required');
    }
    await lockIdentity(trx, `embed:${embedId}`);
    const embed = await trx(EMBEDS).where({ embed_id: embedId }).forUpdate().first();
    if (!embed) fail(404, 'embed_not_found');
    if (!projectId && embed.hashed_user_id !== actor) fail(403, 'embed_access_denied');
    const row = await trx(DIFFS).where({ embed_id: embedId, version_number: version }).forUpdate().first();
    if (!row) fail(404, 'version_not_found');
    if (row.hashed_user_id !== embed.hashed_user_id) fail(409, 'history_owner_mismatch');
    if (row.snapshot_operation_id != null || row.encrypted_snapshot != null) {
      if (row.snapshot_operation_id === operationId && row.snapshot_digest === digest) {
        return { status: 'committed', embed_id: embedId, version_number: version, idempotent: true };
      }
      fail(409, 'immutable_snapshot_mismatch');
    }
    if (row.archive_state === 'pruned') fail(409, 'snapshot_target_pruned');
    if (embed.version_number !== expectedRevision) {
      return { status: 'conflict', embed_id: embedId, current_revision: embed.version_number };
    }
    await trx(DIFFS).where({ id: row.id }).update({
      encrypted_snapshot: ciphertext, has_snapshot: true,
      snapshot_operation_id: operationId, snapshot_digest: digest,
      ...(['copied', 'reader_active', 'preparing'].includes(row.archive_state) ? {
        archive_state: 'stale', archive_reader_activated_at: null,
        archive_source_copy_until: null,
      } : {}),
    });
    return { status: 'committed', embed_id: embedId, version_number: version, idempotent: false };
  });
}

/** Register an immutable S3 key and bounded writer lease before any upload. */
export async function prepareEmbedArchiveCopy(database, raw) {
  const input = exactFields(raw, new Set([
    'row_id', 'embed_id', 'version_number', 'source_checksum', 'archive_object_key',
  ]), ['row_id', 'embed_id', 'version_number', 'source_checksum', 'archive_object_key']);
  const identity = {
    row_id: boundedString(input.row_id, 'invalid_row_id', 512),
    embed_id: boundedString(input.embed_id, 'invalid_embed_id', 512),
    version_number: safeInteger(input.version_number, 'invalid_version'),
  };
  const checksum = hexDigest(input.source_checksum, 'invalid_checksum');
  const objectKey = boundedString(input.archive_object_key, 'invalid_object_key', 1024);
  if (objectKey !== `embed-versions/${sha256(identity.embed_id)}/${identity.version_number}/${checksum}.json`) {
    fail(400, 'invalid_archive_object_scope');
  }
  return database.transaction(async (trx) => {
    const { embed, row } = await archiveRowAndHead(trx, identity);
    const chat = await trx('chats')
      .whereRaw("encode(digest(id::text, 'sha256'), 'hex') = ?", [embed.hashed_chat_id])
      .forUpdate().first();
    if (!chat || chat.storage_state === 'deleting') fail(409, 'archive_chat_deleting');
    const prunedExpansion = row.archive_state === 'pruned'
      && row.archive_object_key === objectKey && row.archive_checksum === checksum;
    if (!prunedExpansion && (row.archive_state === 'pruned' || archiveSourceChecksum(row) !== checksum)) {
      fail(409, 'archive_prepare_source_changed');
    }
    if (row.archive_pending_object_key && (row.archive_pending_object_key !== objectKey
        || row.archive_pending_checksum !== checksum)) fail(409, 'archive_pending_cleanup_required');
    const leaseUntil = Math.floor(Date.now() / 1000) + 300;
    await trx(DIFFS).where({ id: row.id }).update({
      archive_pending_object_key: objectKey, archive_pending_checksum: checksum,
      archive_copy_lease_until: leaseUntil,
      ...(!prunedExpansion ? { archive_state: 'preparing', archive_reader_activated_at: null,
        archive_source_copy_until: null } : {}),
    });
    return { status: 'preparing', archive_object_key: objectKey,
      source_checksum: checksum, lease_until: leaseUntil };
  });
}

/** Retire a stale pending key only after a durable tombstone and writer grace. */
export async function retireEmbedArchiveCopy(database, raw) {
  const input = exactFields(raw, new Set(['row_id', 'embed_id', 'version_number',
    'archive_object_key']), ['row_id', 'embed_id', 'version_number', 'archive_object_key']);
  const rowId = boundedString(input.row_id, 'invalid_row_id', 512);
  const embedId = boundedString(input.embed_id, 'invalid_embed_id', 512);
  const version = safeInteger(input.version_number, 'invalid_version');
  const objectKey = boundedString(input.archive_object_key, 'invalid_object_key', 1024);
  return database.transaction(async (trx) => {
    const row = await trx(DIFFS).where({ id: rowId, embed_id: embedId, version_number: version }).forUpdate().first();
    if (!row) fail(404, 'version_not_found');
    if (row.archive_pending_object_key !== objectKey) fail(409, 'archive_pending_identity_changed');
    const now = Math.floor(Date.now() / 1000);
    if (!Number.isSafeInteger(row.archive_copy_lease_until)
        || now < row.archive_copy_lease_until + 90) fail(409, 'archive_writer_may_still_upload');
    await trx(DIFFS).where({ id: row.id }).update({
      archive_pending_object_key: null, archive_pending_checksum: null,
      archive_copy_lease_until: null,
      ...(row.archive_state === 'preparing' ? { archive_state: 'stale' } : {}),
    });
    return { status: 'retired', archive_object_key: objectKey };
  });
}

/** Fence archive indexing against a snapshot attached while object copy ran. */
export async function finalizeEmbedArchiveCopy(database, raw) {
  const input = exactFields(raw, new Set([
    'row_id', 'embed_id', 'version_number', 'source_checksum',
    'archive_object_key', 'archive_regions',
  ]), ['row_id', 'embed_id', 'version_number', 'source_checksum', 'archive_object_key', 'archive_regions']);
  const rowId = boundedString(input.row_id, 'invalid_row_id', 512);
  const embedId = boundedString(input.embed_id, 'invalid_embed_id', 512);
  const version = safeInteger(input.version_number, 'invalid_version');
  const checksum = hexDigest(input.source_checksum, 'invalid_checksum');
  const objectKey = boundedString(input.archive_object_key, 'invalid_object_key', 1024);
  if (!Array.isArray(input.archive_regions) || input.archive_regions.length < 1
      || input.archive_regions.some((region) => typeof region !== 'string' || !region || region.length > 128)) {
    fail(400, 'invalid_archive_regions');
  }
  return database.transaction(async (trx) => {
    const row = await trx(DIFFS).where({ id: rowId, embed_id: embedId, version_number: version }).forUpdate().first();
    if (!row) fail(404, 'version_not_found');
    const embed = await trx(EMBEDS).where({ embed_id: embedId }).forUpdate().first();
    if (!embed || embed.hashed_user_id !== row.hashed_user_id) fail(409, 'history_owner_mismatch');
    const chat = await trx('chats')
      .whereRaw("encode(digest(id::text, 'sha256'), 'hex') = ?", [embed.hashed_chat_id])
      .forUpdate().first();
    if (!chat || chat.storage_state === 'deleting') fail(409, 'archive_chat_deleting');
    const archiveOwner = chat.hashed_team_id
      ? { archive_owner_kind: 'team', archive_owner_hash: chat.hashed_team_id }
      : { archive_owner_kind: 'personal', archive_owner_hash: chat.hashed_user_id };
    if (!archiveOwner.archive_owner_hash) fail(409, 'archive_owner_missing');
    if (row.archive_pending_object_key !== objectKey || row.archive_pending_checksum !== checksum
        || !Number.isSafeInteger(row.archive_copy_lease_until)
        || row.archive_copy_lease_until < Math.floor(Date.now() / 1000)) {
      fail(409, 'archive_copy_intent_missing_or_expired');
    }
    if (row.archive_state === 'pruned') {
      if (row.archive_checksum === checksum && row.archive_object_key === objectKey) {
        const recordedRegions = Array.isArray(row.archive_regions) ? row.archive_regions : [];
        if (input.archive_regions.some((region) => !recordedRegions.includes(region))) {
          await trx(DIFFS).where({ id: rowId }).update({
            archive_regions: [...new Set([...recordedRegions, ...input.archive_regions])],
            archive_pending_object_key: null, archive_pending_checksum: null,
            archive_copy_lease_until: null,
          });
        } else {
          await trx(DIFFS).where({ id: rowId }).update({ archive_pending_object_key: null,
            archive_pending_checksum: null, archive_copy_lease_until: null });
        }
        return { status: 'pruned', version_number: version, idempotent: true,
          superseded_object_key: row.archive_superseded_object_key ?? null };
      }
      fail(409, 'pruned_archive_immutable');
    }
    const encoded = stableJson({
      encrypted_patch: row.encrypted_patch ?? null,
      encrypted_snapshot: row.encrypted_snapshot ?? null,
      version_number: version,
    });
    const actual = sha256(encoded);
    const archiveSizeBytes = Buffer.byteLength(encoded, 'utf8');
    const meteringMetadata = {
      archive_size_bytes: archiveSizeBytes, archive_hashed_chat_id: embed.hashed_chat_id,
      ...archiveOwner,
    };
    if (actual !== checksum) {
      return { status: 'stale', version_number: version };
    }
    if (['copied', 'reader_active', 'pruned'].includes(row.archive_state)
        && row.archive_checksum === checksum
        && row.archive_object_key === objectKey) {
      const recordedRegions = Array.isArray(row.archive_regions) ? row.archive_regions : [];
        if (input.archive_regions.some((region) => !recordedRegions.includes(region))) {
          await trx(DIFFS).where({ id: rowId }).update({
            archive_regions: [...new Set([...recordedRegions, ...input.archive_regions])],
            archive_pending_object_key: null, archive_pending_checksum: null,
            archive_copy_lease_until: null,
            ...meteringMetadata,
          });
        } else {
          await trx(DIFFS).where({ id: rowId }).update({ archive_pending_object_key: null,
            archive_pending_checksum: null, archive_copy_lease_until: null,
            ...meteringMetadata });
        }
      return { status: row.archive_state, version_number: version, idempotent: true,
        superseded_object_key: row.archive_superseded_object_key ?? null };
    }
    if (row.archive_superseded_object_key && row.archive_superseded_object_key !== objectKey) {
      fail(409, 'superseded_archive_cleanup_required');
    }
    const superseded = row.archive_object_key && row.archive_object_key !== objectKey
      ? row.archive_object_key : null;
    await trx(DIFFS).where({ id: rowId }).update({
      archive_state: 'copied', archive_object_key: objectKey,
      archive_checksum: checksum, archive_regions: input.archive_regions,
      ...meteringMetadata,
      archive_superseded_object_key: superseded,
      archive_pending_object_key: null, archive_pending_checksum: null,
      archive_copy_lease_until: null,
      archive_copied_at: Math.floor(Date.now() / 1000),
      archive_reader_activated_at: null, archive_source_copy_until: null,
    });
    return { status: 'copied', version_number: version, idempotent: false,
      superseded_object_key: superseded };
  });
}

function archiveSourceChecksum(row) {
  return sha256(stableJson({
    encrypted_patch: row.encrypted_patch ?? null,
    encrypted_snapshot: row.encrypted_snapshot ?? null,
    version_number: row.version_number,
  }));
}

async function archiveRowAndHead(trx, input) {
  await lockIdentity(trx, `embed:${input.embed_id}`);
  const embed = await trx(EMBEDS).where({ embed_id: input.embed_id }).forUpdate().first();
  if (!embed) fail(404, 'embed_not_found');
  const row = await trx(DIFFS).where({
    id: input.row_id, embed_id: input.embed_id, version_number: input.version_number,
  }).forUpdate().first();
  if (!row) fail(404, 'version_not_found');
  if (row.hashed_user_id !== embed.hashed_user_id) fail(409, 'history_owner_mismatch');
  if (!Number.isSafeInteger(embed.version_number)
      || embed.version_number - row.version_number < RECENT_VERSION_WINDOW) {
    fail(409, 'recent_version_protected');
  }
  return { embed, row };
}

function archiveOperationInput(raw) {
  const input = exactFields(raw, new Set([
    'row_id', 'embed_id', 'version_number', 'source_checksum',
  ]), ['row_id', 'embed_id', 'version_number', 'source_checksum']);
  return {
    row_id: boundedString(input.row_id, 'invalid_row_id', 512),
    embed_id: boundedString(input.embed_id, 'invalid_embed_id', 512),
    version_number: safeInteger(input.version_number, 'invalid_version'),
    source_checksum: hexDigest(input.source_checksum, 'invalid_checksum'),
  };
}

function copiedArchiveReady(row, checksum) {
  if (row.archive_checksum !== checksum || archiveSourceChecksum(row) !== checksum
      || !row.archive_object_key || row.archive_superseded_object_key
      || !Array.isArray(row.archive_regions) || row.archive_regions.length === 0) {
    fail(409, 'archive_source_changed_or_unverified');
  }
}

async function pendingRecoveryForArchive(trx, embed) {
  const result = await trx.raw(`
    SELECT (
      EXISTS (SELECT 1 FROM chat_recovery_outputs
        WHERE state IN ('PREPARING', 'PENDING') AND deleted_at IS NULL
          AND (subject_id = ?
            OR encode(digest(target_chat_id::text, 'sha256'), 'hex') = ?
            OR encode(digest(root_chat_id::text, 'sha256'), 'hex') = ?))
      OR EXISTS (SELECT 1 FROM chat_completion_recovery_jobs
        WHERE state IN ('AVAILABLE', 'LEASED') AND invalidated_at IS NULL
          AND encode(digest(chat_id::text, 'sha256'), 'hex') = ?)
      OR EXISTS (SELECT 1 FROM chat_turn_preflights
        WHERE state = 'RUNNING' AND deletion_invalidated_at IS NULL
          AND encode(digest(chat_id::text, 'sha256'), 'hex') = ?)
    ) AS pending`, [embed.embed_id, embed.hashed_chat_id, embed.hashed_chat_id,
      embed.hashed_chat_id, embed.hashed_chat_id]);
  const pending = result?.rows?.[0]?.pending;
  if (typeof pending !== 'boolean') fail(503, 'recovery_fence_unavailable');
  return pending;
}

/** Activate verified S3 reads while retaining PostgreSQL ciphertext for rollback. */
export async function activateEmbedArchiveReader(database, raw) {
  const input = archiveOperationInput(raw);
  return database.transaction(async (trx) => {
    const rollout = await trx(ARCHIVE_ROLLOUT).where({ id: 'agentic-storage-v2' }).forShare().first();
    if (!rollout?.read_enabled || !rollout.compatibility_verified || !rollout.reader_receipt
        || rollout.failure_code) fail(409, 'version_archive_read_rollout_not_verified');
    const { row } = await archiveRowAndHead(trx, input);
    if (row.archive_state === 'reader_active' || row.archive_state === 'pruned') {
      return { status: row.archive_state, version_number: row.version_number, idempotent: true };
    }
    if (row.archive_state !== 'copied') fail(409, 'version_archive_not_copied');
    copiedArchiveReady(row, input.source_checksum);
    const now = Math.floor(Date.now() / 1000);
    const sourceCopyUntil = now + (rollout.initial_cohort ? 86400 : 0);
    await trx(DIFFS).where({ id: row.id }).update({
      archive_state: 'reader_active', archive_reader_activated_at: now,
      archive_source_copy_until: sourceCopyUntil,
    });
    return { status: 'reader_active', version_number: row.version_number,
      source_copy_until: sourceCopyUntil, idempotent: false };
  });
}

/** Clear only version payload columns after every durable reader and recovery gate. */
export async function pruneEmbedArchivePayload(database, raw) {
  const input = archiveOperationInput(raw);
  return database.transaction(async (trx) => {
    const rollout = await trx(ARCHIVE_ROLLOUT).where({ id: 'agentic-storage-v2' }).forShare().first();
    if (!rollout?.read_enabled || !rollout.pruning_enabled || !rollout.compatibility_verified
        || !rollout.reader_receipt || !rollout.validation_receipt || rollout.failure_code) {
      fail(409, 'version_archive_prune_rollout_not_verified');
    }
    const { embed, row } = await archiveRowAndHead(trx, input);
    if (row.archive_state === 'pruned') {
      if (row.archive_checksum !== input.source_checksum || row.encrypted_snapshot || row.encrypted_patch) {
        fail(409, 'pruned_archive_mismatch');
      }
      return { status: 'pruned', version_number: row.version_number, duplicate: true, pruned_count: 0 };
    }
    const now = Math.floor(Date.now() / 1000);
    if (row.archive_state !== 'reader_active' || !row.archive_reader_activated_at
        || !row.archive_source_copy_until || row.archive_source_copy_until > now) {
      fail(409, 'version_archive_rollback_buffer_active');
    }
    copiedArchiveReady(row, input.source_checksum);
    if (await pendingRecoveryForArchive(trx, embed)) fail(409, 'canonical_recovery_acknowledgement_required');
    await trx(DIFFS).where({ id: row.id }).update({
      encrypted_snapshot: null, encrypted_patch: null,
      archive_state: 'pruned', archive_pruned_at: now,
    });
    return { status: 'pruned', version_number: row.version_number, duplicate: false, pruned_count: 1 };
  });
}

export const testing = { payloadDigest, validateRequest, messageDeletionFenceId };
