/**
 * The preview of an app that has just been made. The one place that could start it without a tap, when
 * an answer that made an app has just been finished on this device; an older chat never comes here.
 * It is switched off: a start uses the person's credits. All checks (consent, credits, one start per
 * app) are the existing service's own.
 */
import {
	autoStartCreatedApplicationPreview,
	subscribeApplicationPreviewSession
} from '@openmates/ui/src/services/applicationPreviewService';

/** Off: an app is started by its own button only. */
const STARTS: boolean = false;

export function startOwnPreview(chatId: string, answerId: string, markdown: string): void {
	if (!STARTS) return;
	autoStartCreatedApplicationPreview(chatId, answerId, markdown).catch((error: unknown) =>
		console.error('[timeline/chat] the preview of a new app could not be started', error)
	);
}

/** Tells whether a preview of this app is on its way, now and with every change; returns the stop function. */
export const watchPreview = (chatId: string, embedId: string, onChange: (comes: boolean) => void): (() => void) =>
	subscribeApplicationPreviewSession(chatId, embedId, ({ status }) => onChange(['queued', 'starting', 'running'].includes(status)));
