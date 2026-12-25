/**
 * Keeps notices of the app off the screen while the reason for them is being dealt with. The
 * existing send path says "your message was not sent" when its check was interrupted; while the
 * timeline runs that check again by itself, nobody should read it and then see the message go out.
 * A notice is taken away in the same step in which the store gets it, so it is never drawn, and it
 * makes no sound. This ends by itself when the page is left or a send takes far too long, so that
 * a later, real error is always seen and heard.
 */
import { get } from 'svelte/store';
import { notificationStore } from '@openmates/ui/src/stores/notificationStore';

const KEY = 'timeline-check-again';
/** Longer than any check; a send that never settles must not keep later errors quiet. */
export const LONGEST_MS = 60_000;

/** The page that is open. */
export const here = (): string => (typeof location === 'undefined' ? '' : location.pathname);

export interface Quiet {
	/** Texts that were kept off the screen, each as often as it came. */
	taken: () => string[];
	/** Notices are shown again from here on. */
	end: () => void;
}

/** `longest`: null for sentences that nobody should read on this page at all; the caller ends it with the page. */
export function keepQuiet(texts: readonly string[], longest: number | null = LONGEST_MS): Quiet {
	const taken: string[] = [];
	let working = false;
	let begun = false;
	let ended = false;
	const place = here();
	const look = (): void => {
		if (working || ended) return;
		// The store decides about the sound after this, so ending here is in time for this notice.
		if (here() !== place) return end();
		working = true;
		try {
			// The store's present state: a subscriber can be called with one that has already been replaced.
			const found = get(notificationStore).notifications.filter((n) => !n.isExiting && texts.includes(n.message));
			for (const { id, message } of found) {
				// Naming the notice is the store's way to remove it at once, without its closing movement.
				if (notificationStore.error(message, undefined, undefined, KEY) !== id) notificationStore.removeNotification(id);
				notificationStore.removeNotificationsByDedupeKey(KEY);
				// What stood there before belongs to an earlier message.
				if (begun) taken.push(message);
			}
		} finally {
			working = false;
		}
	};
	// Before the first look: the store plays the sound only after its subscribers have run.
	const sound = notificationStore.muteSoundFor(texts);
	const limit = longest === null ? undefined : setTimeout(end, longest);
	function end(): void {
		ended = true;
		clearTimeout(limit);
		sound();
	}
	const stop = notificationStore.subscribe(look);
	begun = true;
	return {
		taken: () => [...taken],
		end: () => {
			stop();
			end();
		}
	};
}

/** Runs `work` with these notices kept away, and says which came. They are back afterwards, also after an error. */
export async function quietly<T>(texts: readonly string[], work: () => Promise<T>): Promise<{ result: T; said: string[] }> {
	const quiet = keepQuiet(texts);
	try {
		const result = await work();
		return { result, said: quiet.taken() };
	} finally {
		quiet.end();
	}
}
