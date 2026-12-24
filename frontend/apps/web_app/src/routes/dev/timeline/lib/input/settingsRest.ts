/**
 * The privacy settings while a message is being checked. After a page load they are read several
 * times in a row, and each time the detector starts over and drops the check that is running. This
 * waits for them, notices when they moved during a check, and tells the person when a check takes
 * longer. It decides nothing about personal data.
 */
import { get } from 'svelte/store';
import { personalDataStore } from '@repo/ui';
import { composerTextPresence } from '@openmates/ui/src/services/sendPrivacyPrewarm';
import { SettingsLoadingError } from './checkAgain';
import { input } from './inputState.svelte';

/** The settings are read again several times in a row after a page load; this long without a change is rest. */
const REST_MS = 150;
/** Most checks are over sooner; a line that only flashes up would disturb. */
const TELL_AFTER_MS = 600;

/** Resolves when the privacy settings of this account are there; rejects when they do not come in time. */
export async function settingsReady(withinMs: number): Promise<void> {
	if (get(personalDataStore.enhancementReady)) return;
	let late: ReturnType<typeof setTimeout> | undefined;
	try {
		await Promise.race([
			personalDataStore.waitForEnhancementReady(),
			new Promise<never>((_, reject) => (late = setTimeout(() => reject(new SettingsLoadingError()), withinMs)))
		]);
	} finally {
		clearTimeout(late);
	}
}

/** Calls `moved` for every change of the settings from now on; the returned function ends that. */
function onSettings(moved: () => void): () => void {
	let begun = false;
	// A store calls a new subscriber at once with what it holds already.
	const later = (): void => {
		if (begun) moved();
	};
	const offs = [personalDataStore.enhancementReady.subscribe(later), personalDataStore.settings.subscribe(later)];
	begun = true;
	return () => {
		for (const off of offs) off();
	};
}

/** Whether the settings changed or arrived again since this was called. Call `end` when done. */
export function watchSettings(): { moved: () => boolean; end: () => void } {
	let changed = false;
	const end = onSettings(() => (changed = true));
	return { moved: () => changed, end };
}

/**
 * Before a new try. The app keeps the result of a check for the same words, also a failed one, and
 * would hand it back at once; an empty field is its signal to drop it. Then the settings come to
 * rest; if they never do, this ends after the given time.
 */
export function afresh(withinMs: number): Promise<void> {
	composerTextPresence(false);
	return new Promise((resolve) => {
		const done = (): void => {
			off();
			clearTimeout(rest);
			clearTimeout(late);
			resolve();
		};
		const late = setTimeout(done, withinMs);
		let rest = setTimeout(done, REST_MS);
		const off = onSettings(() => {
			clearTimeout(rest);
			rest = setTimeout(done, REST_MS);
		});
	});
}

/** The field says that the message is being checked, once that takes a moment; the returned function ends it. */
export function tellChecking(): () => void {
	const tell = setTimeout(() => (input.checking = true), TELL_AFTER_MS);
	return () => {
		clearTimeout(tell);
		input.checking = false;
	};
}
