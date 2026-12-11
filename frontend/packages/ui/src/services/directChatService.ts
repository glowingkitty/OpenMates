/**
 * Page glue for the account's private Team chat keys. Identity, envelopes (OMDM1/OMDM2),
 * sealing and the OMDM1 to OMDM2 upgrade run in the shared Rust core Worker
 * (`WebDirectChat`, rustCore/auth/directChatOps.ts); this module only performs the HTTP calls,
 * keeps the account-key record cache and fences account and Team changes before any key is
 * stored. No protocol or crypto logic lives here.
 */
import { get } from 'svelte/store';
import { getApiEndpoint } from '../config/api';
import { userProfile } from '../stores/userProfile';
import { authStore } from '../stores/authStore';
import { getActiveTeamContextSnapshot, isActiveTeamContext } from '../stores/teamStore';
import { getWorkspaceCacheEpoch, registerWorkspaceCacheClear } from './workspaceCacheLifecycle';
import { getKeyFromStorage } from './cryptoService';
import { chatKeyManager } from './encryption/ChatKeyManager';
import { chatDB } from './db';
import { userDB, type AccountChatKeyCacheRecord } from './userDB';
import { chatListCache } from './chatListCache';
import { LOCAL_CHAT_LIST_CHANGED_EVENT } from './drafts/draftConstants';
import type { Chat } from '../types/chat';
import { callRustDirectChat } from './rustCore/authOperation';
import type { DirectChatCall, DirectChatIdentityInfo, DirectChatSealed, DirectChatUnlock } from './rustCore/auth/directChatOps';

type KeyRecord = AccountChatKeyCacheRecord['key'];
type Identity = DirectChatIdentityInfo & { record: KeyRecord };
type Scope = { epoch: number; accountId: string; apiEndpoint: string };

/** Tells the server this client reads OMDM2 envelopes, so it may retire an OMDM1 copy later. */
const CAPABILITY_HEADER = { 'X-OpenMates-Client-Capabilities': 'pq-envelopes-v2' };
/** Rows upgraded per background pass; the rest wait for the next session. */
const UPGRADE_BATCH = 8;

export class DirectChatError extends Error {
  constructor(public readonly code: 'pending' | 'unavailable' | 'cancelled' | 'invalid', message: string, public readonly status?: number) {
    super(message);
    this.name = 'DirectChatError';
  }
}

let cachedIdentity: { scope: Scope; identity: Identity } | null = null;
let pendingIdentity: { scope: Scope; promise: Promise<Identity> } | null = null;
const directChatIds = new Set<string>();
const upgradeAttempted = new Set<string>();
let upgradeScheduledFor: number | null = null;
registerWorkspaceCacheClear(() => {
  cachedIdentity = null;
  pendingIdentity = null;
  upgradeAttempted.clear();
  upgradeScheduledFor = null;
  for (const chatId of directChatIds) chatKeyManager.removeKey(chatId);
  directChatIds.clear();
});

function currentScope(): Scope {
  const accountId = get(userProfile).user_id;
  if (!accountId || !get(authStore).isAuthenticated) {
    throw new DirectChatError('unavailable', 'Sign in to use private messages.');
  }
  return { epoch: getWorkspaceCacheEpoch(), accountId, apiEndpoint: getApiEndpoint('/v1/account/chat-encryption-key') };
}

function assertScope(scope: Scope): void {
  if (getWorkspaceCacheEpoch() !== scope.epoch || get(userProfile).user_id !== scope.accountId ||
      getApiEndpoint('/v1/account/chat-encryption-key') !== scope.apiEndpoint || !get(authStore).isAuthenticated) {
    throw new DirectChatError('cancelled', 'The account changed while opening a private message.');
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(getApiEndpoint(path), {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...CAPABILITY_HEADER },
    ...init,
  });
  if (!response.ok) {
    if (response.status === 404) throw new DirectChatError('pending', 'Secure messaging setup is pending. Ask this member to open OpenMates.', response.status);
    throw new DirectChatError('unavailable', `Private messaging is unavailable (${response.status}).`, response.status);
  }
  return await response.json() as T;
}

/** The Rust core refuses with the fixed code `direct_chat`; anything else means the core is unreachable. */
async function core<T>(call: DirectChatCall): Promise<T> {
  try {
    return await callRustDirectChat<T>(call);
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (code === 'direct_chat') throw new DirectChatError('invalid', 'The private messaging keys could not be verified.');
    throw new DirectChatError('unavailable', 'The private messaging keys are unavailable.');
  }
}

const unlockOf = (master: CryptoKey, scope: Scope, identity: Pick<Identity, 'record'>): DirectChatUnlock =>
  ({ master, accountId: scope.accountId, record: JSON.stringify(identity.record) });

async function currentUnlock(scope: Scope): Promise<{ identity: Identity; unlock: DirectChatUnlock }> {
  const identity = await ensureDirectChatIdentity();
  assertScope(scope);
  const master = await getKeyFromStorage();
  if (!master) throw new DirectChatError('unavailable', 'Unlock your account to use private messages.');
  assertScope(scope);
  return { identity, unlock: unlockOf(master, scope, identity) };
}

/** Complete enrolment in the core's order: identity, then the X-Wing key (409/404 keep OMDM1). */
async function enrolled(master: CryptoKey, scope: Scope): Promise<KeyRecord | null> {
  const path = '/v1/account/chat-encryption-key';
  let { key: record } = await request<{ key: KeyRecord | null }>(path);
  for (let attempt = 0; attempt < 2; attempt++) {
    const bodies = JSON.parse(await core<string>({ action: 'enrolment', master, record: record ? JSON.stringify(record) : null })) as
      { identity: unknown; pq: unknown };
    assertScope(scope);
    if (!bodies.identity && !bodies.pq) return record;
    if (bodies.identity) {
      try {
        ({ key: record } = await request<{ key: KeyRecord }>(path, { method: 'PUT', body: JSON.stringify(bodies.identity) }));
      } catch (error) {
        if (!(error instanceof DirectChatError) || error.status !== 409) throw error;
        ({ key: record } = await request<{ key: KeyRecord }>(path));
        continue;
      }
    }
    if (bodies.pq) {
      try { await request(`${path}/pq`, { method: 'PUT', body: JSON.stringify(bodies.pq) }); }
      catch (error) {
        if (!(error instanceof DirectChatError) || (error.status !== 409 && error.status !== 404)) throw error;
      }
    }
    ({ key: record } = await request<{ key: KeyRecord | null }>(path));
    return record;
  }
  return record;
}

/** Cached record first (offline start); enrolment and the X-Wing upgrade complete in the background of the first online unlock. */
export async function ensureDirectChatIdentity(): Promise<Identity> {
  const scope = currentScope();
  const sameScope = (other: Scope) => other.epoch === scope.epoch && other.accountId === scope.accountId && other.apiEndpoint === scope.apiEndpoint;
  if (cachedIdentity && sameScope(cachedIdentity.scope)) return cachedIdentity.identity;
  if (pendingIdentity && sameScope(pendingIdentity.scope)) return pendingIdentity.promise;
  const promise = (async () => {
    const master = await getKeyFromStorage();
    if (!master) throw new DirectChatError('unavailable', 'Unlock your account to use private messages.');
    assertScope(scope);
    let cached: AccountChatKeyCacheRecord | null = null;
    try { cached = await userDB.getAccountChatKeyCache(() => assertScope(scope)); }
    catch { assertScope(scope); }
    assertScope(scope);
    const usable = cached?.accountId === scope.accountId && cached.apiEndpoint === scope.apiEndpoint ? cached.key : null;
    // An enrolled account (X-Wing key present) needs no network to unlock.
    let record = usable && typeof usable.pq_key_id === 'string' ? usable : null;
    if (!record) {
      try { record = await enrolled(master, scope); }
      catch (error) {
        if (!usable || (error instanceof DirectChatError && error.code !== 'unavailable')) throw error;
        record = usable; // Offline or server down: keep working with the saved record.
      }
      assertScope(scope);
    }
    if (!record) throw new DirectChatError('unavailable', 'Private messaging identity was not saved.');
    const info = await core<DirectChatIdentityInfo>({ action: 'unlock', unlock: unlockOf(master, scope, { record }) });
    assertScope(scope);
    if (record !== usable) {
      try { await userDB.setAccountChatKeyCache({ accountId: scope.accountId, apiEndpoint: scope.apiEndpoint, key: record }, () => assertScope(scope)); }
      catch { assertScope(scope); }
    }
    assertScope(scope);
    const identity: Identity = { ...info, record };
    cachedIdentity = { scope, identity };
    scheduleDirectChatUpgrade(scope);
    return identity;
  })();
  pendingIdentity = { scope, promise };
  try { return await promise; }
  finally { if (pendingIdentity?.promise === promise) pendingIdentity = null; }
}

/** Enrollment starts on normal authenticated unlock, making the public key available while offline. */
export function startDirectChatIdentityEnrollment(): void {
  if (typeof window === 'undefined') return;
  let scheduled = false;
  const schedule = () => {
    if (scheduled || !get(authStore).isAuthenticated || !get(userProfile).user_id) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      void ensureDirectChatIdentity().catch(() => { /* The Message action surfaces recoverable errors. */ });
    });
  };
  authStore.subscribe(schedule);
  userProfile.subscribe(schedule);
}

/** OMDM1 (X25519) or OMDM2 (X-Wing) Direct-chat key envelope. */
export function isDirectChatEnvelope(value: string | null | undefined): boolean {
  return !!value && (value.startsWith('OMDM1.') || value.startsWith('OMDM2.'));
}

export async function unwrapDirectTeamChatKey(teamId: string, chatId: string, envelope: string): Promise<Uint8Array> {
  if (!isDirectChatEnvelope(envelope)) throw new DirectChatError('invalid', 'Private chat key envelope is invalid.');
  const scope = currentScope();
  const team = getActiveTeamContextSnapshot();
  const teamEpoch = team.epoch;
  if (team.teamId !== teamId) throw new DirectChatError('cancelled', 'The active Team changed.');
  const { unlock } = await currentUnlock(scope);
  if (!isActiveTeamContext(teamId, teamEpoch)) throw new DirectChatError('cancelled', 'The active Team changed.');
  const key = await core<Uint8Array>({ action: 'envelope', unlock, teamId, chatId, envelope });
  assertScope(scope);
  if (!isActiveTeamContext(teamId, teamEpoch)) throw new DirectChatError('cancelled', 'The active Team changed.');
  directChatIds.add(chatId);
  return key;
}

/** A direct chat key is never wrapped with the Team key or account master key. */
export async function unwrapTeamOrDirectChatKey(teamId: string, chatId: string, encryptedKey: string, visibility?: string | null): Promise<Uint8Array> {
  if (visibility === 'direct' || isDirectChatEnvelope(encryptedKey)) return unwrapDirectTeamChatKey(teamId, chatId, encryptedKey);
  const { unwrapTeamChatKey } = await import('./teamService');
  return unwrapTeamChatKey(teamId, encryptedKey);
}

export async function createDirectChat(teamId: string, recipientHash: string): Promise<Chat> {
  const scope = currentScope();
  const team = getActiveTeamContextSnapshot();
  const teamEpoch = team.epoch;
  if (team.teamId !== teamId || team.team?.status !== 'active') throw new DirectChatError('cancelled', 'Select an active Team to open a private message.');
  assertScope(scope);
  const { identity, unlock } = await currentUnlock(scope);
  const ownHash = identity.ownHash;
  if (ownHash === recipientHash) throw new DirectChatError('invalid', 'You cannot message yourself.');
  const existing = (await chatDB.getAllChats()).find(chat =>
    chat.team_id === teamId && chat.chat_visibility === 'direct' &&
    chat.participant_user_hashes?.length === 2 &&
    chat.participant_user_hashes.includes(ownHash) && chat.participant_user_hashes.includes(recipientHash) &&
    isDirectChatEnvelope(chat.encrypted_chat_key),
  );
  assertScope(scope);
  if (existing) {
    const key = await unwrapDirectTeamChatKey(teamId, existing.chat_id, existing.encrypted_chat_key!);
    assertScope(scope);
    if (!isActiveTeamContext(teamId, teamEpoch)) throw new DirectChatError('cancelled', 'The active Team changed.');
    chatKeyManager.injectKey(existing.chat_id, key, 'direct_chat');
    return existing;
  }
  const recipient = await request<unknown>(`/v1/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(recipientHash)}/chat-encryption-key`);
  assertScope(scope);
  if (!isActiveTeamContext(teamId, teamEpoch)) throw new DirectChatError('cancelled', 'The active Team changed.');
  const sealed = await core<DirectChatSealed>({ action: 'seal', unlock, teamId, recipientHash, recipient: JSON.stringify(recipient) });
  const { chatId, chatKey: rawKey } = sealed;
  assertScope(scope);
  if (!isActiveTeamContext(teamId, teamEpoch)) throw new DirectChatError('cancelled', 'The active Team changed.');
  const result = await request<{ chat: Chat & { id?: string } }>(`/v1/teams/${encodeURIComponent(teamId)}/direct-chats`, { method: 'POST', body: sealed.body });
  assertScope(scope);
  if (!isActiveTeamContext(teamId, teamEpoch)) throw new DirectChatError('cancelled', 'The active Team changed.');
  const returned = result.chat;
  if (!returned) throw new DirectChatError('invalid', 'The private chat response did not match the requested participants.');
  await core<boolean>({ action: 'verify_created', unlock, teamId, chatId, chat: JSON.stringify(returned), chatKey: rawKey });
  assertScope(scope);
  const sentTitle = (JSON.parse(sealed.body) as { encrypted_title?: string }).encrypted_title;
  const chat: Chat = { ...returned, chat_id: chatId, encrypted_title: returned.encrypted_title ?? sentTitle };
  chatKeyManager.injectKey(chatId, rawKey, 'created');
  directChatIds.add(chatId);
  const writeGuard = () => {
    assertScope(scope);
    if (!isActiveTeamContext(teamId, teamEpoch)) throw new DirectChatError('cancelled', 'The active Team changed.');
  };
  await chatDB.addChat(chat, undefined, { isFromSync: true, writeGuard });
  writeGuard();
  chatListCache.upsertChat(chat);
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(LOCAL_CHAT_LIST_CHANGED_EVENT, { detail: { chat_id: chatId, chat } }));
  return chat;
}

type DirectRow = Chat & { encrypted_chat_key_v2?: string | null };
type UpgradePlan = { step: 'done' } | { step: 'confirm'; chat_id: string } | { step: 'seal'; chat_id: string; own_hash: string; body: unknown };

function upgradeRow(chat: DirectRow): string {
  return JSON.stringify({
    id: chat.chat_id, chat_visibility: chat.chat_visibility, team_id: chat.team_id,
    participant_user_hashes: chat.participant_user_hashes,
    encrypted_chat_key: chat.encrypted_chat_key, encrypted_chat_key_v2: chat.encrypted_chat_key_v2 ?? undefined,
  });
}

/**
 * One chat: the core plans, the page only performs the PUT/POST. The v2 copy is verified to open to the
 * same key BEFORE confirm-v2, so a failure retires nothing (the server keeps the OMDM1 copy).
 */
async function upgradeOne(scope: Scope, unlock: DirectChatUnlock, pqKeyId: string, chat: DirectRow): Promise<void> {
  const teamId = chat.team_id!;
  const row = upgradeRow(chat);
  const plan = await core<UpgradePlan>({ action: 'plan_upgrade', unlock, teamId, row });
  assertScope(scope);
  if (plan.step === 'done') return;
  const chatPath = `/v1/direct-chats/${encodeURIComponent(chat.chat_id)}/key-envelopes`;
  if (plan.step === 'seal') {
    const response = await request<{ chat?: unknown }>(`${chatPath}/${encodeURIComponent(plan.own_hash)}/v2`, { method: 'PUT', body: JSON.stringify(plan.body) });
    assertScope(scope);
    await core<boolean>({ action: 'verify_upgrade', unlock, teamId, v1Row: row, v2Row: JSON.stringify(response.chat ?? response) });
  } else {
    await core<boolean>({ action: 'verify_upgrade', unlock, teamId, v1Row: row, v2Row: row });
  }
  assertScope(scope);
  await request(`${chatPath}/confirm-v2`, { method: 'POST', body: JSON.stringify({ pq_key_id: pqKeyId }) });
}

/** At most UPGRADE_BATCH Direct chats per session, one at a time; every failure just leaves that chat on OMDM1. */
export async function upgradeDirectChatEnvelopes(): Promise<void> {
  const scope = currentScope();
  const { identity, unlock } = await currentUnlock(scope);
  if (!identity.pqKeyId) return;
  const rows = (await chatDB.getAllChats() as DirectRow[]).filter(chat =>
    chat.chat_visibility === 'direct' && !!chat.team_id && chat.participant_user_hashes?.length === 2 &&
    !upgradeAttempted.has(chat.chat_id) && isDirectChatEnvelope(chat.encrypted_chat_key));
  assertScope(scope);
  for (const chat of rows.slice(0, UPGRADE_BATCH)) {
    upgradeAttempted.add(chat.chat_id);
    try { await upgradeOne(scope, unlock, identity.pqKeyId, chat); }
    catch (error) {
      if (error instanceof DirectChatError && error.code === 'cancelled') return;
      if (!(error instanceof DirectChatError)) throw error;
      console.warn('[DirectChat] envelope upgrade skipped for a chat:', error.code, error.status ?? '');
    }
  }
}

/** Idle-time, once per account scope; never blocks the UI and never throws into the unlock path. */
function scheduleDirectChatUpgrade(scope: Scope): void {
  if (typeof window === 'undefined' || upgradeScheduledFor === scope.epoch) return;
  upgradeScheduledFor = scope.epoch;
  const run = () => {
    upgradeDirectChatEnvelopes().catch((error: unknown) => {
      if (!(error instanceof DirectChatError)) console.warn('[DirectChat] envelope upgrade failed');
    });
  };
  const idle = (window as { requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => void }).requestIdleCallback;
  if (idle) idle.call(window, run, { timeout: 30_000 }); else setTimeout(run, 5_000);
}
