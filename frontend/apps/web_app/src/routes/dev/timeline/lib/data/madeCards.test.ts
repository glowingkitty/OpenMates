// contract-test-file: tooling
/** The card of a chat that made something: its question until there is a real picture, which then comes without a reload. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TimelineCard } from '../core/types';
import type { KeptPicture } from './pictureStore';

const h = vi.hoisted(() => ({
	kept: new Map<string, unknown>(),
	events: new EventTarget(),
	embed: { key: 'code-application', status: 'finished', shot: false },
	question: 'Build me a focus timer'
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
	resultPicture: async () => ({ layout: h.embed.key === 'docs-doc' ? 'document' : 'app', heading: 'Welcome letter' })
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
			{ role: 'assistant', content: 'It counts 25 minutes.' }
		]
	}),
	ownMessages: async () => ({ messages: ['Hello', h.question], whole: true }),
	queued: (run: () => Promise<unknown>) => run()
}));
vi.mock('./firstMessage', () => ({ firstMessage: async () => 'Hello', firstOf: (all: string[]) => all[0] ?? '' }));
vi.mock('./newAnswerPicture', () => ({ answerPictureComing: () => undefined }));
vi.mock('./pictureStore', () => ({
	answerThere: async () => true,
	forgetPicture: async () => undefined,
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

describe('the card of something that was made', () => {
	beforeEach(() => {
		vi.stubGlobal('IntersectionObserver', Near);
		vi.stubGlobal('document', {});
		vi.stubGlobal('devicePixelRatio', 1);
		vi.stubGlobal('Image', class { src = ''; decode = async () => undefined; });
		h.kept.clear();
		h.embed = { key: 'code-application', status: 'finished', shot: false };
	});
	afterEach(() => vi.unstubAllGlobals());

	it('keeps the question of an app until its picture is stored, which then stands there without a reload', async () => {
		const picture = await visit();
		await vi.waitFor(() => expect(h.kept.get('timer')).toMatchObject({ message: h.question, awaits: true }));
		h.embed.shot = true;
		arrives();
		await vi.waitFor(() => expect(picture()).toMatchObject({ kind: 'app', url: 'data:image/png;base64,AA' }));
	});

	it('finds the picture that was stored while no page was open', async () => {
		h.kept.set('timer', { message: h.question, awaits: true });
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
});
