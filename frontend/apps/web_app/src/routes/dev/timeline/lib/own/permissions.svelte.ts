/**
 * Real switches of "What it may do on its own" (area E). Each row is a kind of help the user
 * said yes (or no) to once, read from where that decision really lives:
 * - workflows that run by themselves (the workflow store; switch = workflow on/off),
 * - running code on the cloud computer (the account's E2B decision in the Rust client core).
 * Nothing is invented: a row only shows when its source exists and holds a decision. The
 * conversation's consent to know and write in chats is left out until the server stores it.
 */
import {
	readE2bConsent,
	writeE2bConsent,
	E2B_CONSENT_RUST_ENABLED
} from '@openmates/ui/src/services/rustCore/e2bConsent/e2bConsentClient';
import type { E2bDecision } from '@openmates/ui/src/services/rustCore/e2bConsent/e2bConsentProtocol';
import { S } from './strings';

export const own = $state<{ code: E2bDecision | null; codeReady: boolean; error: string | null }>({
	code: null,
	codeReady: false,
	error: null
});

export async function loadCode(): Promise<void> {
	if (!E2B_CONSENT_RUST_ENABLED) {
		own.codeReady = true;
		return;
	}
	try {
		own.code = (await readE2bConsent()).decision;
	} catch (e) {
		console.error('[timeline own] could not read the cloud code decision', e);
		own.error = S.codeUnread;
	} finally {
		own.codeReady = true;
	}
}

export async function setCode(on: boolean): Promise<boolean> {
	try {
		own.code = (await writeE2bConsent(on ? 'allowed' : 'declined')).decision;
		own.error = null;
		return true;
	} catch (e) {
		console.error('[timeline own] could not change the cloud code decision', e);
		own.error = S.failed;
		return false;
	}
}
