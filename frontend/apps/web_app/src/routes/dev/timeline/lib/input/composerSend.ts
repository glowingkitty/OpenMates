/**
 * Sends words, pictures and files into a chat through the current app's own composer path,
 * so nothing about sending is re-implemented here: `processFiles` encrypts and uploads the
 * files, `handleSend` detects and replaces personal data, waits for the privacy settings,
 * saves the message locally, encrypts it with the chat key and sends it (and creates the chat
 * when the id is new). The content is put into a separate, invisible editor, the same way the
 * current app submits a wiki question; the visible draft of the current app is not touched.
 */
import type { Editor as EditorType } from '@openmates/ui/node_modules/@tiptap/core/dist/index.js';
import { get } from 'svelte/store';
import { userProfile, type Message } from '@repo/ui';

/** Text and files in the order they sit in the field. */
export type Part = string | File;

export interface SendHooks {
	/** The message as the existing path saved it, before the server has answered. */
	onLocalMessage?: (message: Message) => void;
	onRejected?: (messageId: string) => void;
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
	if (get(userProfile).user_id) return Promise.resolve();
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

export async function sendParts(chatId: string, parts: Part[], hooks: SendHooks = {}): Promise<void> {
	const [{ Editor }, { getEditorExtensions }, { handleSend }, { processFiles }] = await Promise.all([
		import('@openmates/ui/node_modules/@tiptap/core/dist/index.js'),
		import('@openmates/ui/src/components/enter_message/editorConfig'),
		import('@openmates/ui/src/components/enter_message/handlers/sendHandlers'),
		import('@openmates/ui/src/components/enter_message/fileHandlers')
	]);
	const editor = new Editor({
		extensions: getEditorExtensions(),
		content: { type: 'doc', content: [{ type: 'paragraph' }] }
	});
	try {
		for (const part of parts) {
			if (typeof part === 'string') {
				appendText(editor, part);
				continue;
			}
			const before = embedStates(editor).length;
			await processFiles([part], editor, true);
			if (embedStates(editor).length === before) throw new Error(`${part.name} cannot be added`);
		}
		await uploadsDone(editor);
		await accountLoaded();
		const accepted = await handleSend(
			editor,
			(type, detail) => {
				if (type === 'sendMessage') hooks.onLocalMessage?.(detail?.message as Message);
				if (type === 'sendMessageRejected') hooks.onRejected?.(String(detail?.messageId));
			},
			() => {},
			chatId,
			new Set(),
			false,
			() => false,
			undefined,
			undefined,
			{ preserveDraft: true }
		);
		if (accepted !== true) {
			console.error(`[timeline/input] the send path stopped at: ${lastSendSteps()}`);
			throw new Error('The message was not sent');
		}
	} finally {
		setTimeout(() => editor.destroy(), DESTROY_DELAY_MS);
	}
}
