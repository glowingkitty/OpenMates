/**
 * Saves settings the way the current app's own pages do, through the same stores and endpoints
 * (SettingsFont, SettingsLanguage, SettingsAI). Each function throws when the server did not take
 * the value, so the row can say so; a value that was only shown is put back first.
 */
import { get } from 'svelte/store';
import { apiEndpoints, getApiUrl } from '@openmates/ui/src/config/api';
import { setAppLanguagePreference } from '@openmates/ui/src/i18n/setup';
import { setUiFont, type UiFont } from '@openmates/ui/src/stores/uiFont';
import { updateProfile, userProfile } from '@openmates/ui/src/stores/userProfile';
import { contentCache } from '@openmates/ui/src/utils/contentCache';

async function post(path: string, body: Record<string, unknown>): Promise<void> {
	const response = await fetch(getApiUrl() + path, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
		body: JSON.stringify(body),
		credentials: 'include'
	});
	if (!response.ok) throw new Error(`HTTP ${response.status}`);
}

export async function saveFont(font: UiFont): Promise<void> {
	await setUiFont(font, true);
	updateProfile({ ui_font: font });
}

/** `auto` follows the device and is kept on this device only, as today. */
export async function saveLanguage(choice: string): Promise<void> {
	const language = await setAppLanguagePreference(choice);
	contentCache.clear();
	if (choice === 'auto') return;
	updateProfile({ language });
	await post(apiEndpoints.settings.user.language, { language });
}

export type AiSwitch = 'follow_up_suggestions_enabled' | 'recommendations_enabled';

export async function saveAiSwitch(field: AiSwitch, on: boolean): Promise<void> {
	const before = get(userProfile)[field];
	updateProfile({ [field]: on });
	try {
		await post(apiEndpoints.settings.aiModelDefaults, { [field]: on });
	} catch (error) {
		updateProfile({ [field]: before });
		throw error;
	}
}

/** The model that talks in calls; it counts on every device. */
export async function saveCallModel(model: string): Promise<void> {
	const before = get(userProfile).default_ai_model_voice_call;
	updateProfile({ default_ai_model_voice_call: model });
	try {
		await post(apiEndpoints.settings.aiModelDefaults, { default_ai_model_voice_call: model });
	} catch (error) {
		updateProfile({ default_ai_model_voice_call: before });
		throw error;
	}
}

/** Kept on this device, as today. */
export function saveEuServers(on: boolean): void {
	updateProfile({ server_region_preference: on ? 'eu' : 'global' });
}
