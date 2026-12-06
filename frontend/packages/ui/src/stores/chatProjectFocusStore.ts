/**
 * The Project the open chat works on (its Project focus), or null.
 * ActiveChat sets it once the focused Project is resolved; message renderers read it,
 * e.g. to show a reply that wrote more than 5 Project files as the Projects folder tile.
 */
import { writable } from 'svelte/store';

export interface ChatProjectFocus {
  chatId: string;
  projectId: string;
  name: string;
}

export const chatProjectFocusStore = writable<ChatProjectFocus | null>(null);
