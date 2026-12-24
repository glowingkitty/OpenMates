/**
 * The one-time consent of the orchestrator conversation: "May I know which chats you have,
 * and write in them when you ask me to?"
 *
 * The decision belongs on the server, per user, because the server enforces it
 * (docs/plans/timeline-interface/wire-contract.md, section 3). That part is not live yet, so
 * both calls answer `null` ("not available for this account"). A decision is never assumed:
 * anything but `granted` means the conversation knows no other chat and writes into none.
 */

/** The decision as the server stores it. */
export interface ConsentRecord {
	state: 'unknown' | 'granted' | 'declined';
	/** The only conversation the consent is valid in; null before a decision. */
	orchestratorChatId: string | null;
	/** Time of the decision in ms; null before a decision. */
	decidedAt: number | null;
}

/** Reads the stored decision of the signed-in user; `null` while the server part is off. */
export async function readConsent(): Promise<ConsentRecord | null> {
	return null;
}

/**
 * Stores the decision for the one conversation; declining also revokes an earlier consent.
 * `null` means nothing was stored because the server part is off: never show it as saved.
 */
export async function setConsent(
	_decision: 'granted' | 'declined',
	_orchestratorChatId: string
): Promise<ConsentRecord | null> {
	return null;
}

/**
 * Calls the listener when the decision changes, also on another device. Returns the function
 * that stops listening. While the server part is off there are no changes to report.
 */
export function onConsentChanged(_listener: (record: ConsentRecord) => void): () => void {
	return () => {};
}
