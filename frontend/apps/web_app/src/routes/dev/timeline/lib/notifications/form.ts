/**
 * Which of the three forms a notice takes, and which icons it wears (design: notifications.js,
 * `NT`). A chat shows its picture; what can be done or needs explaining is a card with an icon
 * tile; a few words without an action are a small line.
 */
import type { Notification } from '@openmates/ui/src/stores/notificationStore';

export type NoticeForm = 'chat' | 'action' | 'line';
export type Tone = 'plain' | 'ok' | 'warn';

/** Longer than this is no longer "a few words" and needs the width of a card. */
const LINE_MAX = 60;
/** With more text than this beside a button, a phone leaves too narrow a column to read. */
const BESIDE_MAX = 70;
const BUTTON_MAX = 12;

type Look = Pick<
	Notification,
	| 'type'
	| 'title'
	| 'message'
	| 'messageSecondary'
	| 'messageLink'
	| 'isProcessing'
	| 'chatId'
	| 'actionLabel'
	| 'onAction'
	| 'secondaryActionLabel'
	| 'onSecondaryAction'
	| 'keepOnAction'
>;

export const hasPrimary = (n: Look): boolean => Boolean(n.onAction && n.actionLabel);
export const hasSecondary = (n: Look): boolean => Boolean(n.onSecondaryAction && n.secondaryActionLabel);

export function formOf(n: Look): NoticeForm {
	if (n.type === 'chat_message' && n.chatId) return 'chat';
	if (hasPrimary(n) || hasSecondary(n) || n.messageLink || n.isProcessing) return 'action';
	// A lost connection is one state, said in its title; the dots say that it keeps trying.
	if (n.type === 'connection') return 'line';
	if (n.messageSecondary || (n.title && n.message)) return 'action';
	return (n.title || n.message).length <= LINE_MAX ? 'line' : 'action';
}

/** Buttons go below the text when two are offered with much to read, or the text needs the width. */
export function buttonsBelow(n: Look): boolean {
	const text = [n.title, n.message, n.messageSecondary, n.messageLink?.label].join('').length;
	return text > BESIDE_MAX || (n.actionLabel?.length ?? 0) > BUTTON_MAX;
}

const TILE: Record<Notification['type'], [glyph: string, tone: Tone]> = {
	info: ['be', 'plain'],
	success: ['ck', 'ok'],
	warning: ['bg', 'warn'],
	error: ['bg', 'warn'],
	auto_logout: ['ou', 'plain'],
	connection: ['of', 'plain'],
	software_update: ['dw', 'plain'],
	chat_message: ['ch', 'plain'],
	backup_reminder: ['lb', 'plain']
};

export function tileOf(n: Look): { glyph: string; tone: Tone } {
	const [glyph, tone] = TILE[n.type];
	return { glyph, tone };
}

/** Icon of the main button: what it does, as far as the kind of notice tells. */
export function actionGlyph(n: Look): string {
	if (n.type === 'software_update' || n.type === 'error') return 'rf';
	// Staying signed in, and agreeing to something that is then carried out, are a "yes".
	if (n.type === 'auto_logout' || n.keepOnAction) return 'ck';
	return 'ri';
}

/** After a message has left its field: whether it went out. A failure stands at the field, or in a short line for another place. */
export const hasGoneOut = (input: { notSent: string | null; toast: { error?: boolean } | null }): boolean =>
	input.notSent === null && !input.toast?.error;
