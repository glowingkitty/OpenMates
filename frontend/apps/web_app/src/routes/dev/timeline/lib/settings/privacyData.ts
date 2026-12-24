/** What the Privacy page and its card read and save, through the app's own encrypted store. */
import { get } from 'svelte/store';
import { decryptWithMasterKey } from '@openmates/ui/src/services/cryptoService';
import { chatDB } from '@openmates/ui/src/services/db';
import { personalDataStore, type PersonalDataEntry, type PersonalDataType } from '@openmates/ui/src/stores/personalDataStore';

/** The kinds in the order of the drawing, with the address of the current app's "add" page. */
export const KINDS: readonly { type: PersonalDataType; glyph: string; add: string }[] = [
	{ type: 'name', glyph: 'us', add: 'add-name' },
	{ type: 'address', glyph: 'hm2', add: 'add-address' },
	{ type: 'birthday', glyph: 'ck2', add: 'add-birthday' },
	{ type: 'custom', glyph: 'qt', add: 'add-custom' }
];

export const countOf = (entries: readonly PersonalDataEntry[], type: PersonalDataType): number =>
	entries.filter((entry) => entry.type === type).length;

/** With entries the list opens, where each one is still behind the app's own identity check. */
export function kindRoute(entries: readonly PersonalDataEntry[], type: PersonalDataType): string {
	const add = KINDS.find((kind) => kind.type === type)?.add;
	return countOf(entries, type) || !add ? 'privacy/hide-personal-data' : `privacy/hide-personal-data/${add}`;
}

/** The store keeps a failed save to itself and only stops being ready, so that is asked afterwards. */
export async function saveHiding(on: boolean): Promise<void> {
	await personalDataStore.setMasterEnabled(on);
	if (!get(personalDataStore.enhancementReady)) throw new Error('The privacy choice was not saved');
}

/** The location choice as it is really kept, encrypted, on this device; rough is the app's default. */
async function storedRough(): Promise<boolean> {
	const entries = await chatDB.getAllAppSettingsMemoriesEntries();
	const entry = entries.find((one) => one.app_id === 'privacy' && one.item_type === 'location_settings');
	if (!entry) return true;
	const json = await decryptWithMasterKey(entry.encrypted_item_json);
	if (!json) throw new Error('The stored location choice could not be read');
	return JSON.parse(json).impreciseByDefault !== false;
}

/** The store only logs a failed save, so the kept value is read back, and shown if it differs. */
export async function saveRough(on: boolean): Promise<void> {
	await personalDataStore.updateLocationSettings({ impreciseByDefault: on });
	const kept = await storedRough();
	if (kept === on) return;
	await personalDataStore.updateLocationSettings({ impreciseByDefault: kept });
	throw new Error('The location choice was not saved');
}
