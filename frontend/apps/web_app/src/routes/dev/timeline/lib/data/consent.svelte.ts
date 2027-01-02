/**
 * The one-time consent of the orchestrator conversation: "May I know which chats you have,
 * and write in them when you ask me to?"
 *
 * The decision is stored and enforced on the server (docs/plans/timeline-interface/
 * wire-contract.md, section 3). `null` means the server part is off for this account: nothing
 * was read or stored, never show it as saved. Anything but `granted` means the conversation
 * knows no other chat and writes into none. Each device asks once itself: a device never takes
 * a grant on the server's word alone.
 */
import {
	onOrchestratorConsent,
	readOrchestratorConsent,
	setOrchestratorConsent,
	type OrchestratorConsent
} from '@openmates/ui/src/services/orchestratorConversation';

/** The decision; `orchestratorChatId` is the only conversation it is valid in. */
export type ConsentRecord = OrchestratorConsent;

/** Reads the stored decision of the signed-in user. */
export const readConsent: () => Promise<ConsentRecord | null> = readOrchestratorConsent;

/** Stores the decision for the one conversation; declining also revokes an earlier consent. */
export const setConsent: (
	decision: 'granted' | 'declined',
	orchestratorChatId: string
) => Promise<ConsentRecord | null> = setOrchestratorConsent;

/**
 * Calls the listener when the decision changes, also on another device; `null` when the server part
 * is off or cannot say. Returns the stop function.
 */
export const onConsentChanged: (listener: (record: ConsentRecord | null) => void) => () => void =
	onOrchestratorConsent;
