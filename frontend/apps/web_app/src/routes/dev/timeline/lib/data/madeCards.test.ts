// contract-test-file: tooling
/** The card of a chat that made something: the beginning of its answer until there is a real picture, which then comes without a reload. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TimelineCard } from '../core/types';
import type { KeptPicture } from './pictureStore';

const h = vi.hoisted(() => ({
	kept: new Map<string, unknown>(),
	events: new EventTarget(),
	embed: { key: 'code-application', status: 'finished', shot: false },
	question: 'Build me a focus timer',
	/** Whether a picture for the answer is asked for, and how that ends. */
	coming: undefined as Promise<boolean> | undefined,
	/** When the answer was written, in seconds. */
	at: undefined as number | undefined,
	id: undefined as string | undefined
}));

vi.mock('@repo/ui', () => ({
	chatDB: { getChat: async () => ({ messages_v: 4 }), getMessageWindowForChat: async () => ({ messages: [] }) },
	chatSyncService: h.events
}));
vi.mock('@openmates/ui/src/components/chatHistoryFocusMerge', () => ({ isRawChatErrorMessage: () => false }));
vi.mock('@openmates/ui/src/components/embeds/images/imageEmbedCrypto', () => ({ createImageUrlOwner: () => ({ destroy: () => undefined }) }));
vi.mock('@openmates/ui/src/services/embedResolver', () => ({
	resolveEmbed: async () => ({ status: h.embed.status }),
	resolveEmbedForOpen: async () => null
}));
vi.mock('@openmates/ui/src/utils/imageProxy', () => ({ MAX_WIDTH_PREVIEW_THUMBNAIL: 520, proxyImage: (url: string) => url }));
vi.mock('../card/result', () => {
	const open = async () => ({ embedId: 'made', key: h.embed.key, kind: h.embed.key === 'docs-doc' ? 'text' : 'app', title: 'Focus timer', content: {} });
	return {
		answersNewestFirst: async function* (messages: { role: string; content: string }[]) {
			const message = messages.findLast((m) => m.role === 'assistant');
			if (message && h.embed.status === 'finished') yield { message, embeds: [await open()] };
		},
		embedIdsOf: () => ['made'],
		isVisual: () => false,
		openEmbed: open,
		wordsOf: (text: string) => text
	};
});
vi.mock('../pictures/results/infoOfAnswer', () => ({ infoOfAnswer: async () => undefined }));
vi.mock('../pictures/real/realPicture', () => ({ loadPicture: async () => (h.embed.shot ? { url: 'data:image/png;base64,AA', own: false } : undefined) }));
vi.mock('../pictures/results/resultPicture', () => ({
	resultPicture: async () => ({ layout: { 'docs-doc': 'document', 'sheets-sheet': 'table' }[h.embed.key] ?? 'app', rows: [{ cells: ['Basmati'] }], heading: 'Welcome letter' })
}));
vi.mock('./accountScope', () => ({ onAccountChange: () => undefined }));
vi.mock('./cardPhoto', () => ({ copyOf: async () => undefined, photoThere: async () => false }));
vi.mock('./cards.svelte', () => ({ chatLook: () => undefined, messageWith: () => undefined }));
vi.mock('./chatContent', () => ({
	hiddenNames: async () => (text: string) => text,
	latestMessages: async () => ({
		version: 4,
		messages: [
			{ role: 'user', content: 'Hello' },
			{ role: 'assistant', content: 'Hello, what can I do?' },
			{ role: 'user', content: h.question },
			{ role: 'assistant', content: 'It counts 25 minutes.', at: h.at, id: h.id }
		]
	}),
	ownMessages: async () => ({ messages: ['Hello', h.question], whole: true }),
	queued: (run: () => Promise<unknown>) => run()
}));
vi.mock('./firstMessage', () => ({ firstMessage: async () => 'Hello', firstOf: (all: string[]) => all[0] ?? '' }));
vi.mock('./olderPicture', () => ({ olderPictureComing: () => undefined, olderWanted: () => false, onOlderMade: () => undefined }));
vi.mock('./newAnswerPicture', () => ({ answerPictureComing: () => h.coming }));
vi.mock('./pictureStore', () => ({
	eachKept: async () => undefined,
	keepPhoto: async () => undefined,
	keepPicture: async (id: string, _version: number, picture: KeptPicture) => void h.kept.set(id, picture),
	keepTint: async () => undefined,
	keptPicture: async (id: string) => (h.kept.has(id) ? { picture: h.kept.get(id), current: true } : undefined),
	onPhotoGone: () => undefined
}));

class Near {
	constructor(private readonly tell: (changes: { target: unknown; isIntersecting: boolean }[]) => void) {}
	observe(target: unknown): void {
		this.tell([{ target, isIntersecting: true }]);
	}
	unobserve(): void {}
}
const card = { id: 'timer', chatId: 'timer', source: 'chat', state: 'done', title: 'Focus timer', time: 1 } as TimelineCard;
const arrives = (): boolean => h.events.dispatchEvent(new CustomEvent('embedUpdated', { detail: { chat_id: 'timer' } }));

async function visit() {
	vi.resetModules();
	const { nearScreen, pictureOf, messageOf } = await import('./cardPictures.svelte');
	nearScreen({ parentElement: null } as HTMLElement, card);
	await vi.waitFor(() => expect(messageOf(card)).toBe(h.question));
	expect(pictureOf(card), 'neither the name of the app nor words of the answer').toBeUndefined();
	return () => pictureOf(card);
}

/** What the card shows of the answer while the app has no picture. */
const BEGINS = { layout: 'answer', heading: 'It counts 25 minutes' };

async function look() {
	vi.resetModules();
	const { nearScreen, pictureOf } = await import('./cardPictures.svelte');
	nearScreen({ parentElement: null } as HTMLElement, card);
	return () => pictureOf(card);
}

describe('the card of something that was made', () => {
	beforeEach(() => {
		vi.stubGlobal('IntersectionObserver', Near);
		vi.stubGlobal('document', {});
		vi.stubGlobal('devicePixelRatio', 1);
		vi.stubGlobal('Image', class { src = ''; decode = async () => undefined; });
		h.kept.clear();
		h.coming = undefined;
		h.at = undefined;
		h.id = undefined;
		h.embed = { key: 'code-application', status: 'finished', shot: false };
	});
	afterEach(() => vi.unstubAllGlobals());

	it('begins the answer of an app until its picture is stored, which then stands there without a reload', async () => {
		const picture = await look();
		await vi.waitFor(() => expect(picture()?.drawn).toMatchObject(BEGINS));
		await vi.waitFor(() => expect(h.kept.get('timer')).toMatchObject({ drawn: BEGINS, awaits: true }));
		h.embed.shot = true;
		arrives();
		await vi.waitFor(() => expect(picture()).toMatchObject({ kind: 'app', url: 'data:image/png;base64,AA' }));
	});

	it('finds the picture that was stored while no page was open', async () => {
		h.kept.set('timer', { drawn: BEGINS, awaits: true });
		h.embed.shot = true;
		vi.resetModules();
		const { nearScreen, pictureOf } = await import('./cardPictures.svelte');
		nearScreen({ parentElement: null } as HTMLElement, card);
		await vi.waitFor(() => expect(pictureOf(card)?.kind).toBe('app'));
	});

	it('keeps the question while a document is still being made, and then shows the document', async () => {
		h.embed = { key: 'docs-doc', status: 'processing', shot: false };
		const picture = await visit();
		h.embed.status = 'finished';
		arrives();
		await vi.waitFor(() => expect(picture()?.drawn).toMatchObject({ layout: 'document', heading: 'Welcome letter' }));
	});

	it('is still worked on while its picture is made after the answer ended', async () => {
		h.embed = { key: 'docs-doc', status: 'processing', shot: false };
		vi.resetModules();
		const { nearScreen, pictureOf, isAtWork } = await import('./cardPictures.svelte');
		const near = nearScreen({ parentElement: null } as HTMLElement, { ...card, state: 'running' });
		await new Promise((resolve) => setTimeout(resolve, 20));
		near.update(card);
		await vi.waitFor(() => expect(isAtWork(card)).toBe(true));
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(isAtWork(card), 'as long as neither the answer nor its picture is there').toBe(true);
		h.embed.status = 'finished';
		arrives();
		await vi.waitFor(() => expect(pictureOf(card)?.drawn).toMatchObject({ layout: 'document' }));
		await vi.waitFor(() => expect(isAtWork(card)).toBe(false));
	});

	it('never looks done for a moment between the end of the answer and its picture', async () => {
		vi.resetModules();
		const { nearScreen, isAtWork, pictureOf } = await import('./cardPictures.svelte');
		const near = nearScreen({ parentElement: null } as HTMLElement, { ...card, state: 'running' });
		await new Promise((resolve) => setTimeout(resolve, 20));
		near.update(card);
		expect(isAtWork(card), 'at once, before anything was read').toBe(true);
		await vi.waitFor(() => expect(isAtWork(card)).toBe(false));
		expect(pictureOf(card)?.drawn, 'done together with its picture').toMatchObject(BEGINS);
	});

	it('is not worked on when the page opens on something that was never finished', async () => {
		h.embed = { key: 'docs-doc', status: 'processing', shot: false };
		await visit();
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect((await import('./cardPictures.svelte')).isAtWork(card)).toBe(false);
	});

	it.each(['sheets-sheet', 'web-website', 'app:web:search', 'app:news:search'])('asks for a picture first when the answer has only %s besides its words', async (key) => {
		h.embed = { key, status: 'finished', shot: false };
		let end: (made: boolean) => void = () => undefined;
		h.coming = new Promise((resolve) => (end = resolve));
		vi.resetModules();
		const { nearScreen, pictureOf, questionNow } = await import('./cardPictures.svelte');
		nearScreen({ parentElement: null } as HTMLElement, card);
		await vi.waitFor(() => expect(questionNow(card)).toBe(h.question));
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(pictureOf(card)?.drawn, 'the question stands there meanwhile').toBeUndefined();
		h.coming = undefined;
		end(false);
		await vi.waitFor(() => expect(pictureOf(card)?.drawn, 'drawn only when no picture comes').toBeDefined());
	});

	it('begins an answer from before a reload while its picture is on its way, never the question', async () => {
		h.embed = { key: 'web-website', status: 'finished', shot: false };
		h.at = 1;
		let end: (made: boolean) => void = () => undefined;
		h.coming = new Promise((resolve) => (end = resolve));
		vi.resetModules();
		const { nearScreen, pictureOf, questionNow } = await import('./cardPictures.svelte');
		nearScreen({ parentElement: null } as HTMLElement, card);
		await vi.waitFor(() => expect(pictureOf(card)?.drawn, 'what the device draws by itself').toMatchObject({ layout: 'number', heading: 'It counts' }));
		expect(questionNow(card)).toBeUndefined();
		expect(h.kept.get('timer'), 'looked for again after another reload').toMatchObject({ awaits: true });
		h.coming = undefined;
		h.kept.set('timer', { drawn: { layout: 'results', heading: 'Made' }, answer: undefined });
		end(true);
		await vi.waitFor(() => expect(pictureOf(card)?.drawn?.heading).toBe('Made'));
	});

	it.each(['docs-doc', 'code-code', 'app:maps:search'])('asks for none when the answer has %s', async (key) => {
		h.embed = { key, status: 'finished', shot: false };
		h.coming = new Promise(() => undefined);
		vi.resetModules();
		const { nearScreen, pictureOf } = await import('./cardPictures.svelte');
		nearScreen({ parentElement: null } as HTMLElement, card);
		await vi.waitFor(() => expect(pictureOf(card)?.drawn).toBeDefined());
	});

	it('asks first for the picture an agent on the own computer wrote, also when it ran a command', async () => {
		h.embed = { key: 'code-code', status: 'finished', shot: false };
		h.id = 'local-agent-run-answer';
		let end: (made: boolean) => void = () => undefined;
		h.coming = new Promise((resolve) => (end = resolve));
		vi.resetModules();
		const { nearScreen, pictureOf, questionNow } = await import('./cardPictures.svelte');
		nearScreen({ parentElement: null } as HTMLElement, card);
		await vi.waitFor(() => expect(questionNow(card)).toBe(h.question));
		expect(pictureOf(card)?.drawn, 'not the command').toBeUndefined();
		h.coming = undefined;
		h.kept.set('timer', { drawn: { layout: 'results', heading: 'Made' }, answer: h.id });
		end(true);
		await vi.waitFor(() => expect(pictureOf(card)?.drawn?.heading).toBe('Made'));
	});
});
