// contract-test-file: tooling
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PersonalDataEntry } from '@openmates/ui/src/stores/personalDataStore';

const store = vi.hoisted(() => ({
	ready: true,
	connection: (_state: { status: string }): void => {},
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
vi.mock('@openmates/ui/src/stores/websocketStatusStore', () => ({
	websocketStatus: {
		subscribe: (run: (state: { status: string }) => void) => {
			store.connection = run;
			return () => {};
		}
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
		vi.useFakeTimers();
		store.ready = true;
		store.connection({ status: 'connected' });
		vi.advanceTimersByTime(1_000);
		store.setMasterEnabled.mockClear();
		store.updateLocationSettings.mockClear();
		store.kept = [];
	});
	afterEach(() => {
		store.connection({ status: 'disconnected' });
		vi.useRealTimers();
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
	it('changes nothing while the connection comes and goes, and saves once it holds', async () => {
		store.connection({ status: 'disconnected' });
		const saving = saveHiding(false);
		store.connection({ status: 'connected' });
		await vi.advanceTimersByTimeAsync(700);
		store.connection({ status: 'reconnecting' });
		await vi.advanceTimersByTimeAsync(100);
		store.connection({ status: 'connected' });
		await vi.advanceTimersByTimeAsync(900);
		expect(store.setMasterEnabled).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(200);
		await saving;
		expect(store.setMasterEnabled).toHaveBeenCalledWith(false);
	});

	// contract-test: tooling
	it('gives up without a change when no connection comes', async () => {
		store.connection({ status: 'disconnected' });
		const refused = expect(saveHiding(false)).rejects.toThrow('no connection');
		await vi.advanceTimersByTimeAsync(10_100);
		await refused;
		expect(store.setMasterEnabled).not.toHaveBeenCalled();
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
