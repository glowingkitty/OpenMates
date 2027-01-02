/** The person's memories, grouped by the app they belong to. Read and decrypted on this device. */
import { appSkillsStore } from '@openmates/ui/src/stores/appSkillsStore';
import { defaultMemoryEditorService } from '@openmates/ui/src/services/memoryEditorService';
import { memoryListEntries, sortMemoryEntries, type MemoryListEntry } from '@openmates/ui/src/utils/memoryListEntries';

export interface MemoryGroup {
	/** Id of the app; '' for memories that belong to none. */
	app: string;
	titles: string[];
	count: number;
}

/** Newest first; memories whose time is over are left out, as the AI no longer gets them. */
export async function loadMemories(): Promise<MemoryListEntry[]> {
	const documents = await defaultMemoryEditorService.list('personal', null);
	return sortMemoryEntries(memoryListEntries(documents).filter((entry) => !entry.expired), 'modified');
}

/** Largest group first, the one without an app last; each names its two newest memories. */
export function groupMemories(entries: readonly MemoryListEntry[], known: (app: string) => boolean = isApp): MemoryGroup[] {
	const groups = new Map<string, MemoryGroup>();
	for (const { fields } of entries) {
		const app = fields.app_id && known(fields.app_id) ? fields.app_id : '';
		const group = groups.get(app) ?? { app, titles: [], count: 0 };
		group.count += 1;
		if (group.titles.length < 2 && fields.title.trim()) group.titles.push(fields.title.trim());
		groups.set(app, group);
	}
	return [...groups.values()].sort((a, b) => Number(!a.app) - Number(!b.app) || b.count - a.count);
}

const isApp = (app: string): boolean => app in appSkillsStore.getState().apps;
