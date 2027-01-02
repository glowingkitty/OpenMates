/**
 * Which chat belongs to which project, for the whole account or team in one paged read
 * (GET /v1/projects/chat-links). The server knows no plain ids here: both sides are SHA-256, so
 * the ids known on this device are hashed and compared.
 *
 * The read sits behind a switch of the server. Refused, switched off or failed means "not known",
 * never "no links": the caller goes on as without it. It is then not asked again on this page load.
 */
import { getApiEndpoint, storageArchiveFetch } from '@openmates/ui/src/config/api';
import { computeSHA256 } from '@openmates/ui/src/message_parsing/utils';

export interface ChatLink {
	hashed_project_id: string;
	target_id_hash: string;
}
interface Page {
	links: ChatLink[];
	next_cursor: string | null;
}

/** 5000 links each; far above any account, so a server that never ends the list is stopped. */
const MOST_PAGES = 40;

let refused = false;

async function page(teamId: string | null, cursor: string | null): Promise<Page> {
	const query = new URLSearchParams();
	if (teamId) query.set('team_id', teamId);
	if (cursor) query.set('cursor', cursor);
	const asked = query.size > 0 ? `?${query}` : '';
	const response = await storageArchiveFetch(getApiEndpoint(`/v1/projects/chat-links${asked}`), { credentials: 'include' });
	if (!response.ok) throw new Error(`status ${response.status}`);
	const answer = (await response.json()) as Page;
	if (!Array.isArray(answer.links)) throw new Error('an answer without links');
	return answer;
}

/** All links of the account or team, or null when they are not known. Never a part of them. */
export async function readChatLinks(teamId: string | null): Promise<ChatLink[] | null> {
	if (refused) return null;
	try {
		const links: ChatLink[] = [];
		let cursor: string | null = null;
		for (let i = 0; i < MOST_PAGES; i += 1) {
			const answer: Page = await page(teamId, cursor);
			links.push(...answer.links);
			cursor = answer.next_cursor;
			if (!cursor) return links;
		}
		throw new Error('the list does not end');
	} catch (error) {
		refused = true;
		// Expected while the switch is off; the message holds no id.
		console.debug('[timeline] project links in one read are not available:', error instanceof Error ? error.message : error);
		return null;
	}
}

const hashes = new Map<string, string>();

/** The hash of an id that was hashed before; undefined until `hashId` ran for it. */
export const knownHash = (id: string): string | undefined => hashes.get(id);

export async function hashId(id: string): Promise<string> {
	const known = hashes.get(id);
	if (known) return known;
	const hash = await computeSHA256(id);
	hashes.set(id, hash);
	return hash;
}
