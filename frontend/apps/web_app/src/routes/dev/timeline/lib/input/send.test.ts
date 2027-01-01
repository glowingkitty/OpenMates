// contract-test-file: tooling
import { beforeEach, expect, test, vi } from 'vitest';

const nav = vi.hoisted(() => ({ drawer: false, open: null as { kind: string; id: string } | null, typing: true, freshCardId: null as string | null }));
const input = vi.hoisted(() => ({
	attachments: [] as { id: string; file: File; url?: string }[],
	onTheWay: [] as string[],
	notSent: null as string | null,
	overResult: false,
	about: null as { cardId: string; embedId: string; type: string; app: string } | { cardId: string; mention: string } | null,
	plusOpen: false,
	modelOpen: false
}));
const sendPartsToCard = vi.hoisted(() => vi.fn());
const showToast = vi.hoisted(() => vi.fn());
const say = vi.hoisted(() => vi.fn());
const drawingSent = vi.hoisted(() => vi.fn());
vi.mock('../core/nav.svelte', () => ({ nav }));
vi.mock('./inputState.svelte', () => ({ input, showToast }));
vi.mock('../shell/visitor.svelte', () => ({ visitor: { here: false }, NeedsAccountError: class extends Error {} }));
vi.mock('./dictation.svelte', () => ({ dictation: { active: false } }));
vi.mock('../card/api', () => ({ sendPartsToCard }));
vi.mock('../card/peers', () => ({ loadConversation: async () => ({ say }) }));
vi.mock('../draw/handoff', () => ({ drawingSent }));
vi.mock('../draw/ink.svelte', () => ({ ink: { handedOff: false } }));
vi.mock('./privateDetails.svelte', () => ({ sendingWords: () => () => {} }));
vi.mock('./modelChoice', () => ({ routeText: (words: string) => words }));
vi.mock('./composerSend', () => ({ CannotAddError: class extends Error {}, sendParts: vi.fn() }));

import { draftPlace, fieldOpened, keepWords, moveFiles, wordsOf } from './drafts';
import { submit } from './send';

/** The field as Composer.svelte keeps it: one element that changes its words with the place. */
let html = '';
let place = '';
let closed = (): void => {};
function openField(): void {
	place = draftPlace();
	html = wordsOf(place);
	closed = fieldOpened({ place: () => place, read: () => html, write: (next) => (html = next) });
}
function closeField(): void {
	closed();
	keepWords(place, html);
}
function goTo(id: string): void {
	nav.open = { kind: 'card', id };
	moveFiles();
	keepWords(place, html);
	place = id;
	html = wordsOf(id);
}
/** A message that is being checked until the test lets it go. */
function underWay(): { left: () => void; refused: () => void } {
	const ends = { left: (): void => {}, refused: (): void => {} };
	sendPartsToCard.mockImplementationOnce(
		() =>
			new Promise<void>((resolve, reject) => {
				ends.left = resolve;
				ends.refused = () => reject(new Error('not sent'));
			})
	);
	return ends;
}
const send = (): Promise<boolean> => submit([html], { html, files: input.attachments.map((a) => a.id) });
const started = (times: number): Promise<void> => vi.waitFor(() => expect(sendPartsToCard).toHaveBeenCalledTimes(times));

beforeEach(() => {
	vi.clearAllMocks();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	closed();
	Object.assign(input, { attachments: [], onTheWay: [], notSent: null, about: null, overResult: false });
	nav.drawer = false;
	nav.open = { kind: 'card', id: crypto.randomUUID() };
	moveFiles();
	openField();
});

test('the words stay until the message has left, and it cannot be sent twice', async () => {
	const first = underWay();
	html = 'A question';
	const sent = send();
	await started(1);
	expect(html).toBe('A question');
	expect(await send()).toBe(false);
	expect(sendPartsToCard).toHaveBeenCalledTimes(1);
	first.left();
	expect(await sent).toBe(true);
	expect(html).toBe('');
	expect(input.onTheWay).toEqual([]);
});

test('what was typed meanwhile stays, and only that', async () => {
	const first = underWay();
	html = 'A question?';
	const sent = send();
	await started(1);
	html += ' And one more';
	first.left();
	expect(await sent).toBe(false);
	expect(html).toBe('And one more');
});

test('words in an open card go into its chat as they are, also when they name another card', async () => {
	const { id } = nav.open!;
	html = 'Back to Einstein, when was he born?';
	expect(await send()).toBe(true);
	expect(sendPartsToCard).toHaveBeenCalledExactlyOnceWith(id, ['Back to Einstein, when was he born?']);
	expect(say).not.toHaveBeenCalled();
});

test('words on the timeline go to the conversation, which finds their card', async () => {
	closeField();
	nav.open = null;
	openField();
	html = 'Back to Einstein, when was he born?';
	expect(await send()).toBe(true);
	expect(say).toHaveBeenCalledExactlyOnceWith('Back to Einstein, when was he born?', []);
	expect(sendPartsToCard).not.toHaveBeenCalled();
});

test('another card can send while the first is being checked, and keeps its own words', async () => {
	const [first, second] = [underWay(), underWay()];
	const from = place;
	html = 'For the first card';
	const sent = send();
	await started(1);
	const other = crypto.randomUUID();
	goTo(other);
	html = 'For the second card';
	const sentOther = send();
	await started(2);
	first.left();
	expect(await sent).toBe(true);
	expect(html).toBe('For the second card');
	expect(wordsOf(from)).toBe('');
	expect(input.onTheWay).toEqual([other]);
	second.left();
	expect(await sentOther).toBe(true);
	expect(html).toBe('');
});

test('a field that was closed and opened again does not keep the sent words', async () => {
	const first = underWay();
	html = 'A question';
	const sent = send();
	await started(1);
	closeField();
	openField();
	expect(html).toBe('A question');
	first.left();
	await sent;
	expect(html).toBe('');
	closeField();
	expect(wordsOf(place)).toBe('');
});

test('a refused message keeps all its words, with the line above the field', async () => {
	const first = underWay();
	html = 'A question';
	const sent = send();
	await started(1);
	html += '. More';
	first.refused();
	expect(await sent).toBe(false);
	expect(html).toBe('A question. More');
	expect(input.notSent).toBe('');
	expect(input.onTheWay).toEqual([]);
});

test('refused after the field was closed: the words wait and a short message says so', async () => {
	const first = underWay();
	html = 'A question';
	const sent = send();
	await started(1);
	closeField();
	first.refused();
	await sent;
	expect(wordsOf(place)).toBe('A question');
	expect(input.notSent).toBeNull();
	expect(showToast).toHaveBeenCalledTimes(1);
});

test('only the sent files leave the draft', async () => {
	const file = (id: string) => ({ id, file: new File(['x'], `${id}.txt`) });
	input.attachments = [file('one')];
	const first = underWay();
	html = 'With a file';
	const sent = send();
	await started(1);
	input.attachments = [...input.attachments, file('two')];
	first.left();
	await sent;
	expect(input.attachments.map((a) => a.id)).toEqual(['two']);
});

test('a drawing that lands in the field while its message is leaving is not left behind with the words', async () => {
	const first = underWay();
	html = '<img data-att="one" style="opacity: 0;"> Make this brighter';
	const sent = send();
	await started(1);
	html = '<img data-att="one" style=""> Make this brighter';
	first.left();
	expect(await sent).toBe(true);
	expect(html).toBe('');
});

/** The place in front changes while the field is open (Composer.svelte follows it). */
function follow(): void {
	moveFiles();
	keepWords(place, html);
	place = draftPlace();
	html = wordsOf(place);
}

test('a card is open and the conversation closed: the words go into the card', async () => {
	html = 'For the card';
	expect(await send()).toBe(true);
	expect(sendPartsToCard).toHaveBeenCalledWith(nav.open?.id, ['For the card']);
	expect(say).not.toHaveBeenCalled();
	expect(drawingSent).toHaveBeenCalledTimes(1);
});

test('the conversation is opened over a card: the words go into the conversation, without a notice about the card', async () => {
	input.overResult = true;
	nav.drawer = true;
	follow();
	html = 'For the conversation';
	expect(await send()).toBe(true);
	expect(say).toHaveBeenCalledWith('For the conversation', []);
	expect(sendPartsToCard).not.toHaveBeenCalled();
	expect(showToast).not.toHaveBeenCalled();
	expect(drawingSent, 'the strokes on the result stay').not.toHaveBeenCalled();
});

test('no card is open: the words go to say(), with the conversation open or closed', async () => {
	nav.open = null;
	for (const drawer of [false, true]) {
		nav.drawer = drawer;
		follow();
		html = 'A question';
		expect(await send()).toBe(true);
	}
	expect(say).toHaveBeenCalledTimes(2);
	expect(sendPartsToCard).not.toHaveBeenCalled();
});

test('words and files waiting for a card do not follow into the conversation, and are there again after it', async () => {
	html = 'Half a question for the card';
	input.attachments = [{ id: 'one', file: new File(['x'], 'one.txt') }];
	nav.drawer = true;
	follow();
	expect(html).toBe('');
	expect(input.attachments).toEqual([]);
	html = 'For the conversation';
	await send();
	nav.drawer = false;
	follow();
	expect(html).toBe('Half a question for the card');
	expect(input.attachments.map((a) => a.id)).toEqual(['one']);
});

const aboutIn = (cardId: string) => ({ cardId, embedId: crypto.randomUUID(), type: 'website', app: 'web' });

test('a question about a result names it once, the next question does not', async () => {
	const about = (input.about = aboutIn(place));
	html = 'Which one is open late?';
	await send();
	expect(sendPartsToCard).toHaveBeenLastCalledWith(place, ['Which one is open late?', about]);
	html = 'Thank you';
	await send();
	expect(sendPartsToCard).toHaveBeenLastCalledWith(place, ['Thank you']);
});

test('a question about an article names it in front of the words, once', async () => {
	input.about = { cardId: place, mention: '@wikipedia:en:Ada_Lovelace' };
	html = 'What did she write?';
	await send();
	expect(sendPartsToCard).toHaveBeenLastCalledWith(place, ['@wikipedia:en:Ada_Lovelace What did she write?']);
	html = 'Thank you';
	await send();
	expect(sendPartsToCard).toHaveBeenLastCalledWith(place, ['Thank you']);
});

test('refused, then sent again: the result still goes along, once', async () => {
	const first = underWay();
	const about = (input.about = aboutIn(place));
	html = 'Which one is open late?';
	const sent = send();
	await started(1);
	first.refused();
	expect(await sent).toBe(false);
	expect(input.about).toEqual(about);
	expect(await send()).toBe(true);
	expect(sendPartsToCard).toHaveBeenLastCalledWith(place, ['Which one is open late?', about]);
	expect(input.about).toBeNull();
});

test('the result belongs to the press and to its chat', async () => {
	const about = (input.about = aboutIn(place));
	const from = place;
	html = 'Which one is open late?';
	const sent = send();
	// The result is closed and another one is asked about while this message is still on its way.
	const next = (input.about = aboutIn(from));
	await sent;
	expect(sendPartsToCard).toHaveBeenLastCalledWith(from, ['Which one is open late?', about]);
	expect(input.about).toEqual(next);
	goTo(crypto.randomUUID());
	html = 'Something else';
	await send();
	expect(sendPartsToCard).toHaveBeenLastCalledWith(place, ['Something else']);
});

test('a result that was closed before sending does not go along', async () => {
	input.about = aboutIn(place);
	input.about = null;
	html = 'Something else';
	await send();
	expect(sendPartsToCard).toHaveBeenLastCalledWith(place, ['Something else']);
});
