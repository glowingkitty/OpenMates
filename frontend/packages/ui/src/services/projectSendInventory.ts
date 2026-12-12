/** Share the existing authorized Project inventory reads within one browser send. */
// figma-visual-proof: not-required. This module only coalesces metadata requests.
import { get } from 'svelte/store';
import { authStore } from '../stores/authStore';
import { userProfile } from '../stores/userProfile';
import {
  beginProjectInventoryRead, getActiveProjectFocus, verifyPersonalProjectInventory,
  type ActiveProjectFocus, type PreparedPersonalProjectInventory,
} from './projectService';
import type { AdmittedProjectFocus } from './preflightAcknowledgement';
import { chatStateCall } from './rustCore/chatState/chatListUnitClient';

type Inventory = ReturnType<typeof beginProjectInventoryRead> & {
  settings?: PreparedPersonalProjectInventory['settings'];
};

/** The worker compares the snapshot, the exact acknowledgement and a current authorized read. */
export async function confirmPreparedProjectInventory(
  chatId: string, admitted: AdmittedProjectFocus, prepared: PreparedPersonalProjectInventory,
): Promise<PreparedPersonalProjectInventory | null> {
  const matches = (current: AdmittedProjectFocus | ActiveProjectFocus | null, revision: string | undefined) =>
    chatStateCall('projectDecide', { op: 'projectPreparedInventoryMatches', input: {
      admitted, prepared: prepared.focus, current,
      prepared_revision: prepared.revision, current_revision: revision,
    } });
  if (admitted.inventory_revision
    && await matches(admitted, admitted.inventory_revision) === true) return prepared;

  const current = await verifyPersonalProjectInventory(chatId, prepared.revision);
  return await matches(current.focus, current.inventory_revision) === true ? prepared : null;
}

function sameActivation(expected: ActiveProjectFocus, current: ActiveProjectFocus | null): boolean {
  return !!expected.activation_id && current?.activation_id === expected.activation_id
    && current.project_id === expected.project_id && current.team_id === expected.team_id
    && current.focus_id === expected.focus_id;
}

/** Each consumer still authorizes its own file reads and checks current revisions. */
export function createProjectSendInventory(chatId: string, prepared?: PreparedPersonalProjectInventory | null) {
  const owner = get(userProfile).user_id;
  let observed = prepared?.focus;
  let inventory: Inventory | undefined = prepared ? {
    project: Promise.resolve(prepared.project),
    contents: Promise.resolve(prepared.contents),
    settings: prepared.settings,
  } : undefined;
  let changed = false;
  let pendingFocus: Promise<ActiveProjectFocus | null> | undefined;
  const isStale = () => changed || !get(authStore).isAuthenticated || get(userProfile).user_id !== owner;

  return {
    isStale,
    /** Share only callers already ready before dispatch. Later checks always read live again. */
    readInitialFreshFocus(): Promise<ActiveProjectFocus | null> {
      if (!prepared) return getActiveProjectFocus(chatId);
      pendingFocus ??= new Promise<void>((ready) => setTimeout(ready, 0)).then(() => {
        pendingFocus = undefined;
        return getActiveProjectFocus(chatId);
      });
      return pendingFocus;
    },
    observe(current: ActiveProjectFocus | null) {
      if (observed && !sameActivation(observed, current)) changed = true;
    },
    read(requestChatId: string, focus: ActiveProjectFocus): Inventory | undefined {
      if (requestChatId !== chatId || !owner || !focus.activation_id || isStale()) return;
      if (observed && !sameActivation(observed, focus)) {
        changed = true;
        return;
      }
      observed ??= focus;
      inventory ??= beginProjectInventoryRead(focus.project_id, focus.team_id);
      return inventory;
    },
  };
}

export type ProjectSendInventory = ReturnType<typeof createProjectSendInventory>;
