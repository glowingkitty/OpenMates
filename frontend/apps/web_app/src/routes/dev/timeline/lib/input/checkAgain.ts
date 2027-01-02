/**
 * Runs the check for personal data until it has really finished. Right after a page load the
 * privacy settings are still being read, and each time they arrive the detector starts over and
 * drops the check that is running. That is a reason to check again, not to refuse the message.
 * Every new try is a complete check of the same words under the settings that apply then; nothing
 * is taken over from a try that failed. No text and no settings are looked at here.
 */

/** The check did not finish; the words are still in the field and nothing was sent. */
export class UnfinishedCheckError extends Error {
	constructor() {
		super('The privacy check did not finish');
		this.name = 'UnfinishedCheckError';
	}
}

/** The settings were being read when they were needed. */
export class SettingsLoadingError extends Error {
	constructor() {
		super('The privacy settings are still loading');
		this.name = 'SettingsLoadingError';
	}
}

/** The account or the team changed while the message waited, so it is not sent for the new one. */
export class SenderChangedError extends Error {
	constructor() {
		super('The account or the team changed before the message was sent');
		this.name = 'SenderChangedError';
	}
}

/** Beyond this the person is told; a check that is running is never cut off by it. */
export const PATIENCE_MS = 30_000;
/** Tries that failed for another reason than new settings. */
export const MAX_FAILURES = 3;

const INTERRUPTED = ['WebPIIResetError', 'PrivacySendContextChangedError', 'SettingsLoadingError'];

/** The settings changed or arrived during the check, so its result would not have counted. */
export const interrupted = (error: unknown): boolean =>
	error instanceof Error && (INTERRUPTED.includes(error.name) || error.message === 'Private data detection was reset');

export interface Conditions {
	/** Resolves when the settings are there; rejects when they are not within this time. */
	ready: (withinMs: number) => Promise<void>;
	/** Drops what is stored of the failed try and resolves when the settings rest, or after this time. */
	afresh: (withinMs: number) => Promise<void>;
	/** Called for every try that did not finish. */
	note: (error: unknown) => void;
}

export async function untilFinished<T>(check: () => Promise<T>, { ready, afresh, note }: Conditions): Promise<T> {
	const end = Date.now() + PATIENCE_MS;
	let failures = 0;
	for (;;) {
		try {
			await ready(Math.max(0, end - Date.now()));
			return await check();
		} catch (error) {
			note(error);
			if (!interrupted(error)) failures++;
			await afresh(Math.max(0, end - Date.now()));
			if (failures === MAX_FAILURES || Date.now() >= end) throw new UnfinishedCheckError();
		}
	}
}

/** How one run of the whole send path ended. */
export interface SendTry {
	accepted: boolean;
	/** The path itself said that its check did not finish, and nothing was handed over for sending. */
	unfinished: boolean;
	/** Settings arrived during this run. */
	moved: boolean;
}

export interface SendConditions extends Omit<Conditions, 'note'> {
	/** The account and the team are still those the message was written for. */
	sameSender: () => boolean;
	note: () => void;
}

/**
 * Runs the send path, check included, until its check has finished. True when the message went out,
 * false when the path refused it for another reason. Who sends is compared directly before every
 * run, because the path itself takes the account and the team that are active at that moment.
 */
export async function sendUntilChecked(send: () => Promise<SendTry>, conditions: SendConditions): Promise<boolean> {
	const { ready, afresh, sameSender, note } = conditions;
	const end = Date.now() + PATIENCE_MS;
	const left = (): number => Math.max(0, end - Date.now());
	for (let failures = 0; ; ) {
		await ready(left());
		if (!sameSender()) throw new SenderChangedError();
		const { accepted, unfinished, moved } = await send();
		if (accepted) return true;
		if (!unfinished) return false;
		note();
		if (!moved) failures++;
		if (failures === MAX_FAILURES) throw new UnfinishedCheckError();
		await afresh(left());
		if (left() === 0) throw new UnfinishedCheckError();
	}
}
