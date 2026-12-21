// figma-visual-proof: not-required. This service prepares Project metadata for transport.
/** Click-scoped Project preparation for one admitted Personal turn. */
import { get } from 'svelte/store';
import { authStore } from '../stores/authStore';
import { getActiveTeamContextSnapshot } from '../stores/teamStore';
import { getWorkspaceCacheIdentity } from './workspaceQueryCache';
import { listFreshProjectsForSend, preparePersonalProjectInventory, type PreparedPersonalProjectInventory } from './projectService';
import { PROJECT_RUST_CORE } from './projectState/decide';
import type { PrivacySendReceipt } from './preparedPrivacyForSend';
import { claimPrewarmedReceipt } from './sendPrivacyPrewarm';
import { claimPrewarmedProjectInventory } from './projectInventoryPrewarm';
import { readPersonalTaskPlanContext, type PreparedTaskPlanContext } from './sendTaskPlanPrewarm';

type ProjectRows = Awaited<ReturnType<typeof listFreshProjectsForSend>>;
type Scope = { workspace: string; teamEpoch: number };
type Entry = Scope & {
  chatId: string;
  draftChatId: string | null;
} & (
  { kind: 'routing'; promise: Promise<ProjectRows>; taskPlan?: PreparedTaskPlanContext }
  | { kind: 'inventory'; prepared: PreparedPersonalProjectInventory | null;
      privacy?: Promise<PrivacySendReceipt | null> }
);
const pending = new Map<string, Entry>();
const MAX_PENDING_READS = 8;

function personalScope(): Scope | null {
  const workspace = getWorkspaceCacheIdentity();
  const team = getActiveTeamContextSnapshot();
  return workspace && get(authStore).isAuthenticated && !team.teamId
    ? { workspace, teamEpoch: team.epoch } : null;
}

/** Start only for the optimistic row whose chat and message IDs survive the send. */
export function beginFreshProjectRoutingForSend(input: {
  chatId: string;
  messageId: string;
  draftChatId: string | null;
  focused?: true;
  inlineUnfocused?: boolean;
  recordPhase: (phase: string) => void;
}): void {
  const scope = personalScope();
  if (!scope) { input.recordPhase('project_read_gate_scope_unavailable'); return; }
  if (input.draftChatId && input.draftChatId !== input.chatId) {
    input.recordPhase('project_read_gate_draft_mismatch');
    return;
  }
  forgetFreshProjectRoutingForSend(input.messageId);
  if (pending.size >= MAX_PENDING_READS) pending.delete(pending.keys().next().value!);
  if (input.focused && PROJECT_RUST_CORE) {
    const entry: Entry & { kind: 'inventory' } = {
      ...scope, kind: 'inventory', chatId: input.chatId, draftChatId: input.draftChatId, prepared: null,
    };
    pending.set(input.messageId, entry);
    // The receipt requested while the user typed serves this send; the sender
    // checks it like any early receipt and requests a fresh one when it is no
    // longer valid. A second click-time request would only queue behind it on
    // the same socket.
    const prewarmed = claimPrewarmedReceipt();
    input.recordPhase(prewarmed ? 'project_privacy_prepare_prewarmed' : 'project_privacy_prepare_begin');
    entry.privacy = observeClickPrivacy(prewarmed ?? import('./preparedPrivacyForSend').then(
      ({ beginPersonalPrivacyForFocusedSend }) => beginPersonalPrivacyForFocusedSend(),
    ), input.recordPhase);
    // A snapshot read while the user typed in this chat is used as is; the
    // server confirms its revision before trusting anything built from it.
    const typed = claimPrewarmedProjectInventory(input.chatId);
    input.recordPhase(typed ? 'project_inventory_prepare_prewarmed' : 'project_inventory_prepare_begin');
    void (typed ?? preparePersonalProjectInventory(input.chatId)).then((prepared) => {
      entry.prepared = prepared;
      input.recordPhase(prepared ? 'project_inventory_prepare_ready' : 'project_inventory_prepare_unavailable');
    }, () => input.recordPhase('project_inventory_prepare_failed'));
    return;
  }
  input.recordPhase('project_read_begin');
  const promise = listFreshProjectsForSend().then((rows) => {
    input.recordPhase('project_read_ready');
    return rows;
  }, (error: unknown) => {
    input.recordPhase('project_read_failed');
    throw error;
  });
  // The ACK may arrive after the read has failed. Preserve that rejection for
  // the admitted turn while observing it immediately to avoid an unhandled one.
  void promise.catch(() => undefined);
  const taskPlan = input.inlineUnfocused ? readPersonalTaskPlanContext(input.chatId) : undefined;
  void taskPlan?.tasks.catch(() => undefined);
  void taskPlan?.plan.catch(() => undefined);
  pending.set(input.messageId, { ...scope, kind: 'routing', chatId: input.chatId,
    draftChatId: input.draftChatId, promise, taskPlan });
}

function observeClickPrivacy(
  receipt: Promise<PrivacySendReceipt | null>, recordPhase: (phase: string) => void,
): Promise<PrivacySendReceipt | null> {
  const privacy = receipt.then((ready) => {
    recordPhase(ready ? 'project_privacy_prepare_ready' : 'project_privacy_prepare_unavailable');
    return ready;
  });
  // The sender receives any refusal for this exact message if it still sends.
  void privacy.catch(() => undefined);
  return privacy;
}

function reserve<K extends Entry['kind']>(chatId: string, messageId: string, kind: K):
  (() => Extract<Entry, { kind: K }> | null) | null {
  const entry = pending.get(messageId);
  if (!entry || entry.kind !== kind) return null;
  pending.delete(messageId);
  if (entry.chatId !== chatId || (entry.draftChatId && entry.draftChatId !== chatId)) return null;
  let consumed = false;
  return () => {
    if (consumed) return null;
    consumed = true;
    const scope = personalScope();
    return scope && entry.workspace === scope.workspace && entry.teamEpoch === scope.teamEpoch
      ? entry as Extract<Entry, { kind: K }> : null;
  };
}

/** Share the click's independent Task and Plan work before the routing reservation moves. */
export function getEarlyPersonalTaskPlanContext(chatId: string, messageId: string): PreparedTaskPlanContext | undefined {
  const entry = pending.get(messageId);
  const scope = personalScope();
  if (entry?.kind === 'routing' && entry.chatId === chatId && scope
      && entry.workspace === scope.workspace && entry.teamEpoch === scope.teamEpoch) {
    return entry.taskPlan;
  }
}

/** Move ownership to the sender and open the result only after its exact ACK. */
export function reserveFreshProjectRoutingForSend(chatId: string, messageId: string): (() => Promise<ProjectRows> | null) | null {
  const take = reserve(chatId, messageId, 'routing');
  return take ? () => take()?.promise ?? null : null;
}

/** The receipt and inventory are independently consumed by the same scoped send. */
export function takeEarlyProjectPrivacy(chatId: string, messageId: string): Promise<PrivacySendReceipt | null> | undefined {
  const entry = pending.get(messageId);
  if (entry?.kind !== 'inventory' || entry.chatId !== chatId) return;
  const privacy = entry.privacy;
  delete entry.privacy;
  const scope = personalScope();
  if (scope && entry.workspace === scope.workspace && entry.teamEpoch === scope.teamEpoch) return privacy;
}

export interface PreparedProjectInventoryReservation {
  readyRevision(): string | undefined;
  take(): PreparedPersonalProjectInventory | null;
}

/** An unfinished read never delays a turn. Only its revision may be sent before the ACK. */
export function reservePreparedProjectInventory(chatId: string, messageId: string): PreparedProjectInventoryReservation | null {
  const entry = pending.get(messageId);
  const take = reserve(chatId, messageId, 'inventory');
  if (entry?.kind !== 'inventory' || !take) return null;
  return {
    readyRevision() {
      const scope = personalScope();
      return scope && entry.workspace === scope.workspace && entry.teamEpoch === scope.teamEpoch
        ? entry.prepared?.revision : undefined;
    },
    take: () => take()?.prepared ?? null,
  };
}

/** Called even when local validation, cancellation or transport fails. */
export function forgetFreshProjectRoutingForSend(messageId: string): void {
  pending.delete(messageId);
}
