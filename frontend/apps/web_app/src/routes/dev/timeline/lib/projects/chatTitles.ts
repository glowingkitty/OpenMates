/**
 * Titles of a project's chats the timeline does not know yet, read with the app's own services.
 * Only the drawn cards ask, all of them together in one request and one request at a time. A chat is
 * asked for once; one that left the screen before its turn is asked for when it comes back.
 */
import { SvelteMap } from 'svelte/reactivity';
import { chatDB, chatSyncService } from '@repo/ui';
import { loadProjectChatPresentation } from '@openmates/ui/src/services/projectChatPreviewService';

/** While someone scrolls fast, cards that only pass by are not asked for. */
const SETTLE_MS = 120;

export interface NamedChat {
	id: string;
	/** What stands on the card when the chat has no readable title. */
	fallback: string;
}

export class ChatTitles {
	private readonly known = new SvelteMap<string, string>();
	private readonly asked = new Set<string>();
	private wanted: NamedChat[] = [];
	private timer: ReturnType<typeof setTimeout> | undefined;
	private busy = false;
	private stopped = false;

	/** The title of a chat; undefined until it is there. */
	of(id: string): string | undefined {
		return this.known.get(id);
	}

	/** The chats on the screen whose titles are not known. Replaces what was wanted before. */
	want(chats: NamedChat[]): void {
		this.wanted = chats.filter(({ id }) => !this.asked.has(id));
		clearTimeout(this.timer);
		if (this.wanted.length && !this.stopped) this.timer = setTimeout(() => void this.next(), SETTLE_MS);
	}

	/** The project was left: nothing more is asked for. */
	stop(): void {
		this.stopped = true;
		this.wanted = [];
		clearTimeout(this.timer);
	}

	private async next(): Promise<void> {
		if (this.busy || this.stopped || !this.wanted.length) return;
		const chats = this.wanted;
		this.wanted = [];
		for (const { id } of chats) this.asked.add(id);
		this.busy = true;
		try {
			await this.read(chats);
		} finally {
			this.busy = false;
			void this.next();
		}
	}

	private async read(chats: NamedChat[]): Promise<void> {
		const here = await Promise.all(chats.map(({ id }) => chatDB.getChat(id)));
		const missing = chats.filter((_, i) => !here[i]).map(({ id }) => id);
		try {
			if (missing.length) await chatSyncService.hydrateSidebarChats(missing);
		} catch (error) {
			console.error('[timeline/project] Chats could not be read:', error);
		}
		await Promise.all(
			chats.map(async ({ id, fallback }) => {
				let title: string | null | undefined;
				try {
					// One the server does not have either is not asked for again.
					if (await chatDB.getChat(id)) title = (await loadProjectChatPresentation(id))?.title;
				} catch (error) {
					console.error('[timeline/project] Chat title failed:', error);
				}
				if (!this.stopped) this.known.set(id, title || fallback);
			})
		);
	}
}
