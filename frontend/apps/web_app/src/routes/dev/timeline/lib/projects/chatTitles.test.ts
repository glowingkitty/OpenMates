// contract-test-file: tooling
/** Titles are asked for once, together, one request at a time, and never after the project was left. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ getChat: vi.fn(), hydrate: vi.fn(), title: vi.fn() }));
vi.mock('@repo/ui', () => ({ chatDB: { getChat: h.getChat }, chatSyncService: { hydrateSidebarChats: h.hydrate } }));
vi.mock('@openmates/ui/src/services/projectChatPreviewService', () => ({ loadProjectChatPresentation: h.title }));

import { ChatTitles } from './chatTitles';

const chats = (...ids: string[]) => ids.map((id) => ({ id, fallback: `Name of ${id}` }));
const device = new Set<string>();
let titles: ChatTitles;

beforeEach(() => {
	vi.useFakeTimers();
	device.clear();
	h.getChat.mockReset().mockImplementation(async (id: string) => (device.has(id) ? { chat_id: id } : null));
	h.hydrate.mockReset().mockImplementation(async (ids: string[]) => ids.filter((id) => id !== 'gone').forEach((id) => device.add(id)));
	h.title.mockReset().mockImplementation(async (id: string) => ({ title: `Title ${id}` }));
	titles = new ChatTitles();
});
afterEach(() => vi.useRealTimers());
const settle = () => vi.advanceTimersByTimeAsync(500);

it('asks for all missing chats in one request and for each only once', async () => {
	device.add('a');
	titles.want(chats('a', 'b', 'c'));
	await settle();
	expect(h.hydrate.mock.calls).toEqual([[['b', 'c']]]);
	expect(['a', 'b', 'c'].map((id) => titles.of(id))).toEqual(['Title a', 'Title b', 'Title c']);
	titles.want(chats('b', 'c'));
	await settle();
	expect(h.hydrate).toHaveBeenCalledTimes(1);
});

it('cards that only pass by are not asked for', async () => {
	titles.want(chats('a'));
	titles.want(chats('b'));
	titles.want(chats('c'));
	await settle();
	expect(h.hydrate.mock.calls).toEqual([[['c']]]);
});

it('one request at a time; what is on the screen then comes next', async () => {
	let answer = (): void => undefined;
	h.hydrate.mockImplementationOnce(() => new Promise<void>((done) => (answer = done)));
	titles.want(chats('a'));
	await settle();
	titles.want(chats('b'));
	await settle();
	titles.want(chats('c'));
	await settle();
	expect(h.hydrate).toHaveBeenCalledTimes(1);
	answer();
	await settle();
	expect(h.hydrate.mock.calls.slice(1)).toEqual([[['c']]]);
});

it('a chat without a readable title has the name kept in the project', async () => {
	const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
	h.title.mockImplementation(async (id: string) => {
		if (id === 'broken') throw new Error('no key');
		return { title: null };
	});
	titles.want(chats('gone', 'broken', 'untitled'));
	await settle();
	expect(['gone', 'broken', 'untitled'].map((id) => titles.of(id))).toEqual(['Name of gone', 'Name of broken', 'Name of untitled']);
	expect(h.hydrate).toHaveBeenCalledTimes(1);
	logged.mockRestore();
});

it('nothing is asked for after the project was left', async () => {
	titles.want(chats('a'));
	titles.stop();
	titles.want(chats('b'));
	await settle();
	expect(h.hydrate).not.toHaveBeenCalled();
});
