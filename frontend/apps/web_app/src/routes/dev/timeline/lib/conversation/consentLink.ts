/**
 * Bridge to the back end's consent module (chat B, `data/consent.svelte.ts`; messages in
 * docs/plans/timeline-interface/wire-contract.md, section 3). The module is looked up at
 * build time, so this area builds without it. A missing module and a back end that is not
 * live both mean "not available" (`null`): the answer then stays on this device.
 */
export interface ConsentRecord {
	state: 'unknown' | 'granted' | 'declined';
	/** The conversation the answer belongs to; the consent is valid only there. */
	orchestratorChatId: string | null;
	decidedAt: number | null;
}

interface ConsentModule {
	/** `null`: switched off for this account. */
	readConsent(): Promise<ConsentRecord | null>;
	/** `null`: nothing was stored. */
	setConsent(decision: 'granted' | 'declined', orchestratorChatId: string): Promise<ConsentRecord | null>;
	/** Changes made on another device or in the settings; `null`: off or not known, which counts as no. */
	onConsentChanged(listener: (record: ConsentRecord | null) => void): () => void;
}

const modules = import.meta.glob<ConsentModule>('../data/consent.svelte.ts');

async function load(): Promise<ConsentModule | null> {
	const loader = Object.values(modules)[0];
	return loader ? loader() : null;
}

export async function readConsent(): Promise<ConsentRecord | null> {
	const module = await load();
	return module ? module.readConsent() : null;
}

/** Stores the answer; `null` when the back end did not store it. */
export async function sendConsent(
	decision: 'granted' | 'declined',
	orchestratorChatId: string
): Promise<ConsentRecord | null> {
	const module = await load();
	return module ? module.setConsent(decision, orchestratorChatId) : null;
}

export async function watchConsent(listener: (record: ConsentRecord | null) => void): Promise<void> {
	(await load())?.onConsentChanged(listener);
}
