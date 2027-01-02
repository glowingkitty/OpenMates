// contract-test-file: tooling
/** A draft that a chat already has: its words reach an empty field once; typed words are never covered. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
	getChat: vi.fn(),
	sendDeleteDraft: vi.fn(),
	open: undefined as string | undefined,
	kept: new Map<string, string>(),
	written: [] as string[]
}));
vi.mock('@repo/ui', () => ({ chatDB: { getChat: h.getChat }, chatSyncService: { sendDeleteDraft: h.sendDeleteDraft } }));
vi.mock('@openmates/ui/src/services/cryptoService', () => ({ decryptWithMasterKey: vi.fn() }));
vi.mock('./drafts', () => ({
	readOpen: () => h.open,
	wordsOf: (place: string) => h.kept.get(place) ?? '',
	keepWords: (place: string, html: string) => h.kept.set(place, html),
	// As the real one: nothing happens while no field is open for the place.
	writeOpen: (_place: string, html: string) => (h.open === undefined ? 0 : h.written.push(html))
}));

const { clearStoredDraft, forgetRestored, htmlOfWords, restoreStoredDraft, wordsOfDraft } = await import('./storedDraft');

const says = (text: string | null) => vi.fn(async () => text);

beforeEach(() => {
	vi.clearAllMocks();
	forgetRestored();
	h.open = undefined;
	h.kept.clear();
	h.written.length = 0;
});

describe('the words of a stored draft', () => {
	it('are the text, and nothing is read as markup', async () => {
		expect(await wordsOfDraft('enc', says('  Buy <b>milk</b>\nand eggs '))).toBe('Buy <b>milk</b>\nand eggs');
		expect(htmlOfWords('a < b & c\nd')).toBe('a &lt; b &amp; c<br>d');
	});
	it('are left alone when the draft holds a file or a result', async () => {
		expect(await wordsOfDraft('enc', says('Look at [!](embed:abc)'))).toBeNull();
		expect(await wordsOfDraft(null, says('x'))).toBeNull();
		expect(await wordsOfDraft('enc', says('   '))).toBeNull();
	});
});

describe('opening a card with a stored draft', () => {
	it('puts the words into an empty field, once', async () => {
		h.open = '<br>';
		expect(await restoreStoredDraft('c1', 'enc', says('Call the plumber'))).toBe(true);
		expect(h.kept.get('c1')).toBe('Call the plumber');
		expect(h.written).toEqual(['Call the plumber']);
		expect(await restoreStoredDraft('c1', 'enc', says('Call the plumber'))).toBe(false);
	});
	it('keeps the words of a closed field for when it opens', async () => {
		expect(await restoreStoredDraft('c2', 'enc', says('Later'))).toBe(true);
		expect(h.kept.get('c2')).toBe('Later');
		expect(h.written).toEqual([]);
	});
	it('never goes over words already typed', async () => {
		h.open = 'my own words';
		expect(await restoreStoredDraft('c3', 'enc', says('stored'))).toBe(false);
		h.kept.set('c4', 'typed before');
		expect(await restoreStoredDraft('c4', 'enc', says('stored'))).toBe(false);
		expect(h.written).toEqual([]);
		expect(h.kept.get('c4')).toBe('typed before');
	});
	it('does nothing for the one conversation or a chat without a draft', async () => {
		expect(await restoreStoredDraft('', 'enc', says('x'))).toBe(false);
		h.getChat.mockResolvedValue({ id: 'c5' });
		expect(await restoreStoredDraft('c5', undefined, says('x'))).toBe(false);
	});
});

describe('sending', () => {
	it('clears the stored draft through the existing service', async () => {
		h.getChat.mockResolvedValue({ id: 'c6', encrypted_draft_md: 'enc' });
		await clearStoredDraft('c6');
		expect(h.sendDeleteDraft).toHaveBeenCalledWith('c6');
	});
	it('asks for nothing when the chat has no stored draft', async () => {
		h.getChat.mockResolvedValue({ id: 'c7', encrypted_draft_md: null });
		await clearStoredDraft('c7');
		expect(h.sendDeleteDraft).not.toHaveBeenCalled();
	});
});
