/**
 * startScreenSlot.ts — decides what the single row below the start-screen row shows
 * (TASK-8596, owner 22 Dec): the Apple app beta card or the next upcoming event or
 * appointment, never both stacked.
 *
 * The app card goes first while it is offered and not closed, except that an event or
 * appointment starting within 24 hours takes the slot, so the app hint never hides
 * something due today. Once that has passed, the app card comes back unless closed.
 *
 * Spec: specifications/features/continue-carousel (continue-carousel.app-beta-card)
 */

/** An upcoming item starting within this many milliseconds takes the slot from the app card. */
export const START_SLOT_DUE_SOON_MS = 24 * 60 * 60 * 1000;

export type StartSlot = 'app' | 'upcoming' | null;

/** The next upcoming event or appointment as the slot shows it. */
export interface StartSlotUpcoming {
  title: string;
  timeLabel: string;
  appId: string;
  icon: string | null;
  category: string | null;
  /** Start time (ms since epoch), or null when unknown. */
  startsAt: number | null;
  onActivate: () => void;
}

export interface StartSlotInput {
  /** The app card is offered on this device and has not been closed. */
  appOffered: boolean;
  /** An upcoming event or appointment exists. */
  hasUpcoming: boolean;
  /** When it starts (ms since epoch), or null when unknown. */
  upcomingStartsAt: number | null;
  now: number;
}

export function chooseStartSlot({ appOffered, hasUpcoming, upcomingStartsAt, now }: StartSlotInput): StartSlot {
  if (!appOffered) return hasUpcoming ? 'upcoming' : null;
  const dueSoon = hasUpcoming && upcomingStartsAt !== null && upcomingStartsAt - now <= START_SLOT_DUE_SOON_MS;
  return dueSoon ? 'upcoming' : 'app';
}
