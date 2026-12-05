import { writable } from 'svelte/store';

export interface ProjectCreationMachine {
  id: string;
  label: string;
}

export interface ProjectCreationLocation {
  chatId: string;
  requestId: string;
  name: string;
  machines: ProjectCreationMachine[];
  countdownSeconds: number;
  selected?: string;
  choose?: (destination: string) => void;
}

/** Presentation state for pending creation notices in the owning chat. */
export const projectCreationLocations = writable<Record<string, ProjectCreationLocation>>({});
