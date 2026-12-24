// contract-test-file: tooling
import { describe, expect, it, vi } from 'vitest';
import type { MemoryListEntry } from '@openmates/ui/src/utils/memoryListEntries';
import { groupMemories } from './memoryGroups';

vi.mock('@openmates/ui/src/stores/appSkillsStore', () => ({ appSkillsStore: {} }));
vi.mock('@openmates/ui/src/services/memoryEditorService', () => ({ defaultMemoryEditorService: {} }));
vi.mock('@openmates/ui/src/utils/memoryListEntries', () => ({ memoryListEntries: vi.fn(), sortMemoryEntries: vi.fn() }));

const entry = (title: string, app_id?: string): MemoryListEntry =>
	({ document: { id: title, document: '' }, fields: { title, when_to_use: '', body: '', load_mode: 'auto_include', app_id }, expired: false, index: 0 }) as unknown as MemoryListEntry;

describe('memories by app', () => {
	// contract-test: tooling
	it('puts the largest group first and those without an app last', () => {
		const groups = groupMemories(
			[entry('A'), entry('B'), entry('C'), entry('Window seat', 'travel'), entry('Vegetarian', 'nutrition'), entry('No walnuts', 'nutrition')],
			(app) => app !== 'gone'
		);
		expect(groups.map((g) => [g.app, g.count])).toEqual([['nutrition', 2], ['travel', 1], ['', 3]]);
		expect(groups[2].titles).toEqual(['A', 'B']);
	});
	// contract-test: tooling
	it('counts a memory of an unknown app and one without a title', () => {
		expect(groupMemories([entry('  ', 'gone')], () => false)).toEqual([{ app: '', titles: [], count: 1 }]);
	});
});
