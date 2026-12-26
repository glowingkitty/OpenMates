// contract-test-file: tooling
/** Cards of one project have one colour: at once when the project is known with the first picture, else from the next visit on. The question stands there until the picture asked for a new answer is here. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TimelineCard } from '../core/types';
import type { KeptPicture } from './pictureStore';

const h = vi.hoisted(() => ({ kept: new Map<string, unknown>(), categories: new Map<string, string>(), there: true, gone: (_: string): void => undefined, answer: '', current: true, coming: undefined as Promise<boolean> | undefined, older: undefined as Promise<boolean> | undefined, olderAsked: 0 }));

vi.mock('@repo/ui', () => ({
	chatDB: { getChat: async () => ({ messages_v: 1 }), getMessageWindowForChat: async () => ({ messages: [] }) },
	chatSyncService: new EventTarget()
}));
vi.mock('@openmates/ui/src/components/chatHistoryFocusMerge', () => ({ isRawChatErrorMessage: () => false }));
vi.mock('@openmates/ui/src/components/embeds/images/imageEmbedCrypto', () => ({ createImageUrlOwner: () => ({ destroy: () => undefined }) }));
vi.mock('@openmates/ui/src/services/embedResolver', () => ({ resolveEmbed: async () => null, resolveEmbedForOpen: async () => null }));
vi.mock('@openmates/ui/src/utils/imageProxy', () => ({ MAX_WIDTH_PREVIEW_THUMBNAIL: 520, proxyImage: (url: string) => url }));
vi.mock('../card/result', () => ({
	answersNewestFirst: async function* () {},
	embedIdsOf: () => [],
	isVisual: () => false,
	openEmbed: async () => undefined,
	wordsOf: (text: string) => text
}));
vi.mock('../pictures/results/infoOfAnswer', () => ({ infoOfAnswer: async () => undefined }));
vi.mock('../pictures/real/realPicture', () => ({ loadPicture: async () => undefined }));
vi.mock('../pictures/results/resultPicture', () => ({ resultPicture: async () => undefined }));
vi.mock('./accountScope', () => ({ onAccountChange: () => undefined }));
vi.mock('./cardPhoto', () => ({ copyOf: async () => undefined, photoThere: async () => false }));
vi.mock('./cards.svelte', () => ({ chatLook: (id: string) => ({ category: h.categories.get(id) }), messageWith: () => undefined }));
vi.mock('./chatContent', () => ({
	hiddenNames: async () => (text: string) => text,
	latestMessages: async () => ({
		version: 1,
		messages: [{ role: 'user', content: 'What do I need?' }, ...(h.there ? [{ role: 'assistant', content: h.answer || '- White paint\n- Red tiles\n- An oak worktop', id: h.answer ? 'later' : 'answer', at: h.answer ? 4_000_000_200 : 4_000_000_100 }] : [])]
	}),
	ownMessages: async () => ({ messages: ['What do I need?'], whole: true }),
	queued: (run: () => Promise<unknown>) => run()
}));
vi.mock('./olderPicture', () => ({ olderPictureComing: () => (h.older && h.olderAsked++, h.older), olderWanted: () => !!h.older, onOlderMade: () => undefined }));
vi.mock('./newAnswerPicture', () => ({
	answerPictureComing: () => h.coming
}));
vi.mock('./firstMessage', () => ({ firstMessage: async () => 'What do I need?', firstOf: (all: string[]) => all[0] ?? '' }));
vi.mock('./pictureStore', () => ({
	eachKept: async (show: (id: string, picture: KeptPicture) => void) => h.kept.forEach((picture, id) => show(id, picture as KeptPicture)),
	keepPhoto: async () => undefined,
	keepPicture: async (id: string, _version: number, picture: KeptPicture) => void h.kept.set(id, picture),
	keepTint: async (id: string, tint: string) => void h.kept.set(id, { ...(h.kept.get(id) as KeptPicture), tint }),
	keptPicture: async (id: string) => (h.kept.has(id) ? { picture: h.kept.get(id), current: h.current } : undefined),
	onPhotoGone: (run: (id: string) => void) => void (h.gone = run)
}));

/** Every card is near the screen. */
class Near {
	constructor(private readonly tell: (changes: { target: unknown; isIntersecting: boolean }[]) => void) {}
	observe(target: unknown): void {
		this.tell([{ target, isIntersecting: true }]);
	}
	unobserve(): void {}
}

const KITCHEN = { id: 'project-kitchen', name: 'Kitchen renovation' };
const GARDEN = { id: 'project-garden', name: 'Garden plan' };
const card = (chatId: string, project?: { id: string; name: string }): TimelineCard =>
	({ id: chatId, chatId, source: 'chat', state: 'done', title: `Title of ${chatId}`, time: 1, ...(project ? { project } : {}) }) as TimelineCard;

/** A page load: nothing of the one before is left but what was kept. */
async function visit() {
	vi.resetModules();
	const { nearScreen, pictureOf } = await import('./cardPictures.svelte');
	const { lookOf } = await import('../pictures/tint');
	const hueOf = (one: TimelineCard): number => {
		const drawn = pictureOf(one)?.drawn;
		if (!drawn) throw new Error(`No drawn picture of ${one.id}`);
		return lookOf(drawn, one.chatId).hue;
	};
	const show = (one: TimelineCard) => nearScreen({ parentElement: null } as HTMLElement, one);
	return { hueOf, show, drawn: (one: TimelineCard) => vi.waitFor(() => expect(pictureOf(one)?.drawn?.layout).toBe('answer')) };
}

describe('the colour of a card', () => {
	beforeEach(() => {
		vi.stubGlobal('IntersectionObserver', Near);
		vi.stubGlobal('document', {});
		// What was kept is read as soon as the page loads, where there is a database.
		vi.stubGlobal('indexedDB', {});
		h.kept.clear();
		h.categories = new Map([['paint', 'design'], ['tiles', 'finance'], ['herbs', 'science']]);
	});

	afterEach(() => vi.unstubAllGlobals());

	it('is the one of its project, for every chat of it', async () => {
		const cards = [card('paint', KITCHEN), card('tiles', KITCHEN), card('herbs', GARDEN)];
		const { hueOf, show, drawn } = await visit();
		cards.forEach(show);
		for (const one of cards) await drawn(one);
		expect(hueOf(cards[0])).toBe(hueOf(cards[1]));
		expect(hueOf(cards[2]), 'another project, another colour').not.toBe(hueOf(cards[0]));
	});

	it('stays while the person looks when the project becomes known later, and is the one of the project at the next visit', async () => {
		const [paint, tiles] = [card('paint'), card('tiles')];
		const first = await visit();
		const watched = [paint, tiles].map(first.show);
		for (const one of [paint, tiles]) await first.drawn(one);
		await vi.waitFor(() => expect(h.kept.size).toBe(2));
		await new Promise((done) => setTimeout(done, 20));
		const before = [paint, tiles].map(first.hueOf);
		expect(before[0], 'two categories').not.toBe(before[1]);

		const filed = [card('paint', KITCHEN), card('tiles', KITCHEN)];
		watched.forEach((watch, i) => watch.update(filed[i]));
		expect(filed.map(first.hueOf)).toEqual(before);

		const next = await visit();
		for (const one of filed) await next.drawn(one);
		expect(next.hueOf(filed[0])).toBe(next.hueOf(filed[1]));
	});
});

describe('the picture asked for a new answer', () => {
	const info = { template: 'fact', about: 'The kitchen', answer: 'Oak' };
	const made = { drawn: { layout: 'results', info }, answer: 'answer', answerAt: 4_000_000_100, tint: 'x' } as unknown as KeptPicture;

	beforeEach(() => {
		vi.stubGlobal('IntersectionObserver', Near);
		vi.stubGlobal('document', {});
		vi.stubGlobal('indexedDB', {});
		h.kept.clear();
		h.there = true;
		h.answer = '';
		h.coming = undefined;
		h.older = undefined;
		h.olderAsked = 0;
	});
	afterEach(() => vi.unstubAllGlobals());

	const waiting = (): ((kept: boolean) => void) => {
		let end!: (kept: boolean) => void;
		h.coming = new Promise((resolve) => {
			end = (kept) => {
				h.coming = undefined;
				resolve(kept);
			};
		});
		return end;
	};

	it('comes to the card without a simple one before it: until then the question stands there', async () => {
		const end = waiting();
		const one = card('paint');
		const { show } = await visit();
		show(one);
		const { isAtWork, messageOf, pictureOf, questionNow } = await import('./cardPictures.svelte');
		await vi.waitFor(() => expect(questionNow(one)).toBe('What do I need?'));
		expect(isAtWork(one), 'not finished for the person yet').toBe(true);
		expect(messageOf(one)).toBe('What do I need?');
		expect(pictureOf(one), 'the answer is not shown first').toBeUndefined();
		h.kept.set('paint', made);
		end(true);
		await vi.waitFor(() => expect(pictureOf(one)?.drawn?.info).toEqual(info));
		await vi.waitFor(() => expect(questionNow(one)).toBeUndefined());
		expect(isAtWork(one)).toBe(false);
	});

	it('leaves the beginning of the answer when none can be made', async () => {
		const end = waiting();
		const one = card('paint');
		const { show, drawn } = await visit();
		show(one);
		const { questionNow } = await import('./cardPictures.svelte');
		await vi.waitFor(() => expect(questionNow(one)).toBe('What do I need?'));
		end(false);
		await drawn(one);
		await vi.waitFor(() => expect(questionNow(one)).toBeUndefined());
	});

	it.each([
		['stays after a mere thank-you', 'You are welcome!', info, undefined],
		['makes room for the beginning of the next answer', 'Take two cans of paint for the wall.', undefined, 'Take two cans of paint for the wall']
	])('%s', async (_, answer, shown, heading) => {
		h.kept.set('paint', made);
		h.current = false;
		h.answer = answer;
		const one = card('paint');
		const { show } = await visit();
		show(one);
		const { pictureOf } = await import('./cardPictures.svelte');
		await vi.waitFor(() => expect(h.kept.get('paint'), 'kept anew').not.toBe(made));
		expect(pictureOf(one)?.drawn?.info).toEqual(shown);
		expect(pictureOf(one)?.drawn?.heading).toBe(heading);
		h.current = true;
	});

	it('stays while its answer is missing on this device, and after it has arrived', async () => {
		h.kept.set('paint', made);
		h.current = false;
		h.there = false;
		const one = card('paint');
		const first = await visit();
		first.show(one);
		const { pictureOf } = await import('./cardPictures.svelte');
		await new Promise((done) => setTimeout(done, 30));
		expect(pictureOf(one)?.drawn?.info).toEqual(info);
		expect(h.kept.get('paint'), 'nothing takes its place').toBe(made);

		h.there = true;
		const next = await visit();
		next.show(one);
		await vi.waitFor(() => expect(h.kept.get('paint'), 'kept for the new version').not.toBe(made));
		expect((await import('./cardPictures.svelte')).pictureOf(one)?.drawn?.info).toEqual(info);
		expect(h.kept.get('paint')).toMatchObject({ answer: 'answer', answerAt: 4_000_000_100 });
		h.current = true;
	});

	it('comes later for an older answer, and the card stays as it is until then', async () => {
		const own = { drawn: { layout: 'answer', heading: 'White paint' }, tint: 'x' } as unknown as KeptPicture;
		h.kept.set('paint', own);
		let end!: (kept: boolean) => void;
		h.older = new Promise((resolve) => (end = resolve));
		const one = card('paint');
		const { show, drawn } = await visit();
		show(one);
		const { pictureOf, questionNow } = await import('./cardPictures.svelte');
		await vi.waitFor(() => expect(h.olderAsked).toBe(1));
		await drawn(one);
		expect(questionNow(one), 'the question does not come back').toBeUndefined();
		h.older = undefined;
		h.kept.set('paint', made);
		end(true);
		await vi.waitFor(() => expect(pictureOf(one)?.drawn?.info).toEqual(info));
	});

	it('is not asked for again for an older answer that has one', async () => {
		h.kept.set('paint', made);
		h.older = Promise.resolve(false);
		const one = card('paint');
		const { show } = await visit();
		show(one);
		const { pictureOf } = await import('./cardPictures.svelte');
		await vi.waitFor(() => expect(pictureOf(one)?.drawn?.info).toEqual(info));
		await new Promise((done) => setTimeout(done, 30));
		expect(h.olderAsked).toBe(0);
	});

	it('is gone, also from the screen, when its answer was deleted', async () => {
		h.kept.set('paint', made);
		const one = card('paint');
		const { show, drawn } = await visit();
		show(one);
		const { pictureOf } = await import('./cardPictures.svelte');
		await vi.waitFor(() => expect(pictureOf(one)?.drawn?.info).toEqual(info));
		h.kept.delete('paint');
		h.answer = 'Take two cans of paint for the wall.';
		h.gone('paint');
		await drawn(one);
		expect(pictureOf(one)?.drawn?.info).toBeUndefined();
	});
});
