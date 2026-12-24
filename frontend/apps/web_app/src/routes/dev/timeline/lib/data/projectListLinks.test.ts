// contract-test-file: tooling
/** The one read for all project links: complete or not known, and refused only once. */
import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { storageArchiveFetch } = vi.hoisted(() => ({ storageArchiveFetch: vi.fn() }));
// The app's real hash function; unit tests do not know the package by its name.
vi.mock('@openmates/ui/src/message_parsing/utils', () => import('../../../../../../../../packages/ui/src/message_parsing/utils'));
vi.mock('@openmates/ui/src/config/api', () => ({ storageArchiveFetch, getApiEndpoint: (path: string) => path }));

const answer = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status });
const link = (chat: string) => ({ hashed_project_id: 'p', target_id_hash: chat });

describe('readChatLinks', () => {
	beforeEach(() => {
		vi.resetModules();
		storageArchiveFetch.mockReset();
	});

	// contract-test: tooling
	it('reads all pages, for a team with its id', async () => {
		storageArchiveFetch
			.mockResolvedValueOnce(answer(200, { links: [link('a')], next_cursor: 'x:1' }))
			.mockResolvedValueOnce(answer(200, { links: [link('b')], next_cursor: null }));
		const { readChatLinks } = await import('./projectListLinks');
		expect(await readChatLinks('club')).toEqual([link('a'), link('b')]);
		expect(storageArchiveFetch.mock.calls.map(([url]) => url)).toEqual([
			'/v1/projects/chat-links?team_id=club',
			'/v1/projects/chat-links?team_id=club&cursor=x%3A1'
		]);
	});

	// contract-test: tooling
	it.each([404, 503])('status %i means not known, and it is not asked again', async (status) => {
		storageArchiveFetch.mockResolvedValue(answer(status, { detail: 'no' }));
		const { readChatLinks } = await import('./projectListLinks');
		expect(await readChatLinks(null)).toBeNull();
		expect(await readChatLinks(null)).toBeNull();
		expect(storageArchiveFetch).toHaveBeenCalledTimes(1);
	});

	// contract-test: tooling
	it('never gives a part of the links when a later page fails', async () => {
		storageArchiveFetch
			.mockResolvedValueOnce(answer(200, { links: [link('a')], next_cursor: 'x' }))
			.mockRejectedValueOnce(new Error('offline'));
		const { readChatLinks } = await import('./projectListLinks');
		expect(await readChatLinks(null)).toBeNull();
	});

	// contract-test: tooling
	it('hashes ids as the server does', async () => {
		const { hashId, knownHash } = await import('./projectListLinks');
		expect(knownHash('chat-1')).toBeUndefined();
		const hash = createHash('sha256').update('chat-1').digest('hex');
		expect(await hashId('chat-1')).toBe(hash);
		expect(knownHash('chat-1')).toBe(hash);
	});
});
