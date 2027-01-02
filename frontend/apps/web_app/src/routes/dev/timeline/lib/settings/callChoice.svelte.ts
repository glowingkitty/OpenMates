/**
 * Whether the chosen model really talks in this account's calls. The server decides it per account
 * (`call_engine_program`, fast_voice_settings.py); unknown or not reached counts as no, so the choice
 * is never offered without an effect.
 */
import { apiEndpoints, getApiUrl } from '@openmates/ui/src/config/api';

export const callChoice = $state({ known: false, counts: false });

export async function loadCallChoice(): Promise<void> {
	try {
		const response = await fetch(getApiUrl() + apiEndpoints.apps.metadata, { credentials: 'include' });
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		callChoice.counts = ((await response.json()) as { call_model_choice?: unknown }).call_model_choice === true;
	} catch (error) {
		callChoice.counts = false;
		console.warn('[timeline/settings] whether the model for calls can be chosen is not known:', error);
	} finally {
		callChoice.known = true;
	}
}
