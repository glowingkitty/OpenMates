// contract-test-file: tooling
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PersonalDataEntry } from '@openmates/ui/src/stores/personalDataStore';

const store = vi.hoisted(() => ({
	ready: true,
	setMasterEnabled: vi.fn(async () => {}),
	updateLocationSettings: vi.fn(async () => {}),
	kept: [] as { app_id: string; item_type: string; encrypted_item_json: string }[]
}));
vi.mock('@openmates/ui/src/services/cryptoService', () => ({ decryptWithMasterKey: async (json: string) => json || null }));
vi.mock('@openmates/ui/src/services/db', () => ({ chatDB: { getAllAppSettingsMemoriesEntries: async () => store.kept } }));
vi.mock('@openmates/ui/src/stores/personalDataStore', () => ({
	personalDataStore: {
		setMasterEnabled: store.setMasterEnabled,
		updateLocationSettings: store.updateLocationSettings,
		enhancementReady: { subscribe: (run: (ready: boolean) => void) => (run(store.ready), () => {}) }
	}
}));
import { countOf, kindRoute, saveHiding, saveRough } from './privacyData';

const entry = (id: string, type: PersonalDataEntry['type']): PersonalDataEntry => ({
	id,
	type,
	title: 'Example',
	textToHide: 'Example',
	replaceWith: 'EXAMPLE',
	enabled: true,
	createdAt: 0,
	updatedAt: 0
});

describe('privacyData', () => {
	beforeEach(() => {
		store.ready = true;
		store.setMasterEnabled.mockClear();
		store.updateLocationSettings.mockClear();
		store.kept = [];
	});

	// contract-test: tooling
	it('counts each kind for itself', () => {
		const entries = [entry('1', 'name'), entry('2', 'name'), entry('3', 'custom')];
		expect([countOf(entries, 'name'), countOf(entries, 'address'), countOf(entries, 'custom')]).toEqual([2, 0, 1]);
	});

	// contract-test: tooling
	it('opens the list when there is something, otherwise the page to add the first', () => {
		expect(kindRoute([entry('1', 'name')], 'name')).toBe('privacy/hide-personal-data');
		expect(kindRoute([entry('1', 'name')], 'birthday')).toBe('privacy/hide-personal-data/add-birthday');
	});

	// contract-test: tooling
	it('says so when the choice was not saved', async () => {
		await expect(saveHiding(false)).resolves.toBeUndefined();
		expect(store.setMasterEnabled).toHaveBeenCalledWith(false);
		store.ready = false;
		await expect(saveHiding(true)).rejects.toThrow('not saved');
	});

	// contract-test: tooling
	it('believes the location choice only when it is really kept', async () => {
		const keep = (impreciseByDefault: boolean) => [{ app_id: 'privacy', item_type: 'location_settings', encrypted_item_json: JSON.stringify({ impreciseByDefault }) }];
		store.kept = keep(false);
		await expect(saveRough(false)).resolves.toBeUndefined();
		store.kept = keep(true);
		await expect(saveRough(false)).rejects.toThrow('not saved');
		expect(store.updateLocationSettings).toHaveBeenLastCalledWith({ impreciseByDefault: true });
	});

	// contract-test: tooling
	it('a first location choice that was not kept goes back to the default', async () => {
		await expect(saveRough(false)).rejects.toThrow('not saved');
		expect(store.updateLocationSettings).toHaveBeenLastCalledWith({ impreciseByDefault: true });
	});
});
