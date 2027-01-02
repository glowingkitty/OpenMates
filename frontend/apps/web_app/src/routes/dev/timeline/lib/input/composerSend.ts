/**
 * Sends words, pictures and files into a chat through the current app's own composer path,
 * so nothing about sending is re-implemented here: `processFiles` encrypts and uploads the
 * files, `handleSend` detects and replaces personal data (what the person shares this time is
 * handed to it as its exceptions, privateDetails.svelte.ts), waits for the privacy settings,
 * saves the message locally, encrypts it with the chat key and sends it (and creates the chat
 * when the id is new). The content is put into a separate, invisible editor, the same way the
 * current app submits a wiki question; the visible draft of the current app is not touched.
 */
import type { Editor as EditorType } from '@openmates/ui/node_modules/@tiptap/core/dist/index.js';
import { get } from 'svelte/store';
import { chatSyncService } from '@repo/ui';
import { localAgentOf, sendToLocalAgent } from '@openmates/ui/src/services/localAgentChat';
import { NeedsAccountError, visitor } from '../shell/visitor.svelte';
import { notificationStore, text, userProfile, type Message } from '@repo/ui';
import { nav } from '../core/nav.svelte';
import { signInConfirmed } from '../shell/confirmed';
import { getActiveTeamContextSnapshot, isActiveTeamContext } from '@openmates/ui/src/stores/teamStore';
import { PATIENCE_MS, sendUntilChecked, type SendTry } from './checkAgain';
import './finishedBefore';
import '../chat/refused.svelte';
import { sharedIds } from './privateDetails.svelte';
import { warmPersonalPrivacyForSend } from '@openmates/ui/src/services/preparedPrivacyForSend';
import { requestReceiptAtSend } from '@openmates/ui/src/services/sendPrivacyPrewarm';
import type { About } from './inputState.svelte';
import { quietly } from './quietNotices';
import { afresh, settingsReady, tellChecking, watchSettings } from './settingsRest';
import { S } from './strings';
import { waitAtMost } from './waitsBehind';

/** The send path refused the message without a reason of its own to show. */
export class NotSentError extends Error {
	constructor() {
		super('The message was not sent');
		this.name = 'NotSentError';
	}
}

/** A file of the message is none that a chat can take; trying again would not help. */
export class CannotAddError extends Error {
	constructor(name: string) {
		super(S.cannotAdd(name));
		this.name = 'CannotAddError';
	}
}

/** Text and files in the order they sit in the field; a result the message is about stands behind them. */
export type Part = string | File | About;

export interface SendHooks {
	/** The message as the existing path saved it, before the server has answered. */
	onLocalMessage?: (message: Message) => void;
	onRejected?: (messageId: string) => void;
	/** Whether whoever sent the words off is still signed in; without it, that is noted once the files are uploaded. */
	sameSender?: () => boolean;
}

interface EmbedState {
	status: string;
	ready: boolean;
	error: string | null;
}

const UPLOAD_TIMEOUT_MS = 120_000;
const ACCOUNT_TIMEOUT_MS = 20_000;
/** The upload helpers refocus the editor 50 ms after inserting; it must still exist then. */
const DESTROY_DELAY_MS = 200;

function embedStates(editor: EditorType): EmbedState[] {
	const states: EmbedState[] = [];
	editor.state.doc.descendants((node) => {
		if (node.type.name !== 'embed') return;
		const status = String(node.attrs.status ?? '');
		states.push({
			status,
			ready: status === 'finished' && Boolean(node.attrs.contentRef || node.attrs.uploadEmbedId),
			error: status === 'error' ? String(node.attrs.uploadError || 'The upload failed') : null
		});
	});
	return states;
}

/** Resolves when every file of the message is uploaded; rejects with the upload's own error. */
function uploadsDone(editor: EditorType): Promise<void> {
	return new Promise((resolve, reject) => {
		const finish = (error?: Error): void => {
			clearTimeout(timer);
			editor.off('transaction', check);
			if (error) reject(error);
			else resolve();
		};
		const check = (): void => {
			const states = embedStates(editor);
			const failed = states.find((s) => s.error);
			if (failed) finish(new Error(failed.error ?? undefined));
			else if (states.every((s) => s.ready)) finish();
		};
		const timer = setTimeout(() => finish(new Error('The upload took too long')), UPLOAD_TIMEOUT_MS);
		editor.on('transaction', check);
		check();
	});
}

/**
 * The existing send path stops when the account's id arrives while it runs (it compares the
 * id before and after), so words sent right after opening the page wait for that id first.
 */
function accountLoaded(): Promise<void> {
	if (visitor.here || get(userProfile).user_id) return Promise.resolve();
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			off();
			reject(new Error('Your account is still loading'));
		}, ACCOUNT_TIMEOUT_MS);
		const off = userProfile.subscribe((profile) => {
			if (!profile.user_id) return;
			clearTimeout(timer);
			// The first call can come before `off` is assigned, but not with an id: checked above.
			off();
			resolve();
		});
	});
}

/** Steps of the send path's last run, as it recorded them itself; names only, no content. */
function sendSteps(): string[] {
	const debug = (window as Window & { __openmatesLastSendDebug?: { details?: { stepsBeforeRelease?: string[] } } })
		.__openmatesLastSendDebug;
	return debug?.details?.stepsBeforeRelease ?? [];
}

/** What the send path shows when its check did not finish: the settings changed, or the check failed. */
const UNFINISHED_CHECK = ['common.try_again', 'enter_message.pii.enhanced_scan_failed'];
/**
 * What it shows for a message it took back, for one that waited too long as well. Whoever sends on the
 * timeline says that at the place itself, so this notice would only lie over the cards.
 */
const TAKEN_BACK = 'enter_message.send_failed';

/**
 * The existing send path refuses a message whose personal-data check did not finish, and asks
 * the person to try again. Mostly this is the first sync after a page load: it reloads the
 * privacy settings, which outdates or aborts a running check. This runs that next try for them:
 * the whole path again, with the complete check under the settings that apply then. All of this
 * must hold, else the refusal stays: the path said that its check did not finish; the check has
 * not completed, so nothing was handed over for sending and there is nothing for the person to
 * decide; no message was saved; account and team are the same. Settings that arrived during a try
 * are the reason to check again, so that try does not count; there is an end to it all the same.
 * The app's notice "not sent" is not seen while this goes on: the field says it when no try follows.
 */
async function sendWithFinishedCheck(send: () => Promise<boolean>, leftField: () => boolean, sameSender: () => boolean): Promise<boolean> {
	const once = async (): Promise<SendTry> => {
		const settings = watchSettings();
		const takenBack = get(text)(TAKEN_BACK);
		const { result: accepted, said: all } = await quietly([...UNFINISHED_CHECK.map((key) => get(text)(key)), takenBack], send).finally(settings.end);
		const said = all.filter((words) => words !== takenBack);
		const steps = sendSteps();
		const nothingSent = !leftField() && steps[0] === 'send_guard_acquired' && !steps.includes('pii_detection_complete');
		const unfinished = !accepted && said.length > 0 && nothingSent;
		if (!accepted && !unfinished) for (const message of new Set(said)) notificationStore.error(message);
		return { accepted, unfinished, moved: settings.moved() };
	};
	return sendUntilChecked(once, {
		ready: settingsReady,
		sameSender,
		afresh,
		note: () => console.info('[timeline/input] the privacy check did not finish')
	});
}

/** The last steps of the existing send path, for the log; step names only, no content. */
function lastSendSteps(): string {
	const debug = (
		window as Window & { __openmatesLastSendDebug?: { step?: string; details?: { reason?: string; stepsBeforeRelease?: unknown } } }
	).__openmatesLastSendDebug;
	const steps = debug?.details?.stepsBeforeRelease;
	return steps ? JSON.stringify(steps).slice(-240) : [debug?.step, debug?.details?.reason].filter(Boolean).join(' ') || 'unknown step';
}

/** Adds text at the end: a blank line starts a paragraph, a single line break stays one. */
function appendText(editor: EditorType, text: string): void {
	text.split(/\n{2,}/).forEach((paragraph, i) => {
		const inline = paragraph
			.split('\n')
			.flatMap((line, j) => [
				...(j > 0 ? [{ type: 'hardBreak' }] : []),
				...(line ? [{ type: 'text', text: line }] : [])
			]);
		const end = editor.state.doc.content.size;
		if (i > 0) editor.commands.insertContentAt(end, { type: 'paragraph', content: inline });
		else if (inline.length > 0) editor.commands.insertContentAt(end - 1, inline);
	});
}

/** Names a result that is already stored, the way the current app does for a follow-up question. */
function appendAbout(editor: EditorType, { embedId, type, app }: About): void {
	const attrs = { id: embedId, type, status: 'finished', contentRef: `embed:${embedId}`, referenceOnly: true, app_id: app };
	editor.commands.insertContentAt(editor.state.doc.content.size, { type: 'paragraph', content: [{ type: 'embed', attrs }] });
}

/** Tells later whether account and team are still those of now. */
function senderNow(): () => boolean {
	const user = get(userProfile).user_id;
	const team = getActiveTeamContextSnapshot();
	return () => get(userProfile).user_id === user && isActiveTeamContext(team.teamId, team.epoch);
}

/** The send path takes one message at a time and refuses a second one; that one waits here instead. */
let before: Promise<unknown> = Promise.resolve();
function inTurn<T>(send: () => Promise<T>): Promise<T> {
	const mine = before.then(send, send);
	before = mine;
	return mine;
}

/** What the send path says to a visitor whose free questions are used up; here the field says it. */
const USED_UP = 'chat.anonymous_free_usage.daily_credits_exhausted';

/**
 * For a visitor the send path returns only when the whole answer is there. The question is out as
 * soon as its answer begins; a refusal comes before that, or as the end of `sending`.
 */
async function untilAnswered(chatId: () => string | null, sending: () => Promise<boolean>): Promise<boolean> {
	let began = (): void => {};
	const answering = new Promise<true>((resolve) => (began = () => resolve(true)));
	const look = (e: Event): void => {
		const detail = (e as CustomEvent<{ chat_id?: string }>).detail;
		if (detail?.chat_id && detail.chat_id === chatId()) began();
	};
	const signs = ['aiTypingStarted', 'aiMessageChunk'];
	for (const sign of signs) chatSyncService.addEventListener(sign, look);
	const whole = quietly([get(text)(USED_UP)], sending)
		.then(({ result, said }) => {
			if (!result && said.length > 0) throw new NeedsAccountError(get(text)('enter_message.guest_access_usage_limit'));
			return result;
		})
		.finally(() => {
			for (const sign of signs) chatSyncService.removeEventListener(sign, look);
		});
	// After its answer began, the chat itself shows what became of it.
	whole.catch((error: unknown) => console.info('[timeline/input] the question ended with', error instanceof Error ? error.name : 'unknown'));
	return Promise.race([whole, answering]);
}

/** An agent on the person's own computer takes words; its files are the ones in its folder. */
export function wordsOnly(parts: Part[]): string {
	const other = parts.find((part) => typeof part !== 'string');
	if (other) throw new CannotAddError(other instanceof File ? other.name : S.thisResult);
	// The chosen model only routes to OpenMates models (modelChoice.ts); the agent uses its own.
	return parts.join('\n\n').replace(/^@(?:ai-model|best-model):\S+\s*/, '');
}

const sendModules = () =>
	Promise.all([
		import('@openmates/ui/node_modules/@tiptap/core/dist/index.js'),
		import('@openmates/ui/src/components/enter_message/editorConfig'),
		import('@openmates/ui/src/components/enter_message/handlers/sendHandlers'),
		import('@openmates/ui/src/components/enter_message/fileHandlers')
	]);

/**
 * The field opened: loads what the first message of a visit needs, so that its sending does not wait
 * for it. Nothing of what is typed is read, and the settings are still asked for at the press.
 */
export function getReadyToSend(): void {
	sendModules().catch((error: unknown) => console.warn('[timeline/input] sending is loaded at the press instead', error));
	if (visitor.here) return;
	warmPersonalPrivacyForSend();
	// It answers null instead of failing.
	void chatSyncService.beginEmptyConnectedAccountLookup();
}

export async function sendParts(chatId: string, parts: Part[], hooks: SendHooks = {}): Promise<void> {
	if (visitor.here && parts.some((part) => typeof part !== 'string')) throw new NeedsAccountError(get(text)('enter_message.guest_access_file_requires_account'));
	if (await localAgentOf(chatId)) {
		// The agent on the person's own computer answers this chat; no OpenMates model is asked.
		await sendToLocalAgent(chatId, wordsOnly(parts));
		return;
	}
	const [{ Editor }, { getEditorExtensions }, { handleSend }, { processFiles }] = await sendModules();
	const editor = new Editor({
		extensions: getEditorExtensions(),
		content: { type: 'doc', content: [{ type: 'paragraph' }] }
	});
	let over: Promise<unknown> = Promise.resolve();
	try {
		// The cards show before the server has confirmed the sign-in; words and files wait for it.
		if (!(await signInConfirmed())) throw new NotSentError();
		for (const part of parts) {
			// A file is uploaded for the account that is active at that moment.
			if (hooks.sameSender?.() === false) throw new NotSentError();
			if (typeof part === 'string') {
				appendText(editor, part);
				continue;
			}
			if (!(part instanceof File)) {
				appendAbout(editor, part);
				continue;
			}
			const before = embedStates(editor).length;
			await processFiles([part], editor, true);
			if (embedStates(editor).length === before) throw new CannotAddError(part.name);
		}
		await uploadsDone(editor);
		await accountLoaded();
		const sameSender = hooks.sameSender ?? senderNow();
		let sentIn: string | null = null;
		const go = (): Promise<boolean> => inTurn(() => {
			// It was written by whoever was signed in when it was sent, not by who is after the wait.
			if (!sameSender()) throw new NotSentError();
			let leftField = false;
			const checked = tellChecking();
			const until = Date.now() + PATIENCE_MS;
			let settled = (): void => {};
			let shared = new Set<string>();
			const send = async (): Promise<boolean> =>
				(await handleSend(
					editor,
					(type, detail) => {
						if (type === 'sendMessage') {
							leftField = true;
							checked();
							const message = detail?.message as Message;
							sentIn = message.chat_id;
							settled = waitAtMost(until, chatId, message.message_id);
							hooks.onLocalMessage?.(message);
						}
						if (type === 'sendMessageRejected') hooks.onRejected?.(String(detail?.messageId));
					},
					() => {},
					chatId,
					shared,
					false,
					() => false,
					undefined,
					undefined,
					{ preserveDraft: true, knownPeopleStayVisible: !nav.inCall }
				)) === true;
			const whole = async (): Promise<boolean> => {
				// The settings on the server are asked for at the press, while the words are being checked here.
				if (!visitor.here) requestReceiptAtSend();
				shared = await sharedIds(editor, parts.filter((part) => typeof part === 'string'));
				return sendWithFinishedCheck(send, () => leftField, sameSender);
			};
			return whole().finally(() => {
				checked();
				settled();
			});
		});
		const accepted = await (visitor.here
			? untilAnswered(() => sentIn, () => {
					const sending = go();
					over = sending.catch(() => {});
					return sending;
				})
			: go());
		if (!accepted) {
			console.error(`[timeline/input] the send path stopped at: ${lastSendSteps()}`);
			throw new NotSentError();
		}
	} finally {
		void over.then(() => setTimeout(() => editor.destroy(), DESTROY_DELAY_MS));
	}
}
