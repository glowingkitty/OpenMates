/** Share the existing authorized Project inventory reads within one browser send. */
// figma-visual-proof: not-required. This module only coalesces metadata requests.
import { get } from 'svelte/store';
import { authStore } from '../stores/authStore';
import { userProfile } from '../stores/userProfile';
import { beginProjectInventoryRead, type ActiveProjectFocus } from './projectService';

type Inventory = ReturnType<typeof beginProjectInventoryRead>;

function sameActivation(expected: ActiveProjectFocus, current: ActiveProjectFocus | null): boolean {
  return !!expected.activation_id && current?.activation_id === expected.activation_id
    && current.project_id === expected.project_id && current.team_id === expected.team_id
    && current.focus_id === expected.focus_id;
}

/** Each consumer still authorizes its own file reads and checks current revisions. */
export function createProjectSendInventory(chatId: string) {
  const owner = get(userProfile).user_id;
  let observed: ActiveProjectFocus | undefined;
  let inventory: Inventory | undefined;
  let changed = false;
  const isStale = () => changed || !get(authStore).isAuthenticated || get(userProfile).user_id !== owner;

  return {
    isStale,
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
