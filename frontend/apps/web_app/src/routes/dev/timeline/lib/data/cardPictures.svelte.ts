/**
 * The pictures of the timeline's cards. Every chat has one, by the newest answer that
 * has a result: what that answer made itself (pictures/made.ts), as its real picture (pictures/real) or
 * drawn (pictures/results); else the template picture of what it found (pictures/info), its real
 * visual, an image its result brings along (pictures/foundImage) or that result drawn. An answer
 * with none of these stands there with its beginning, as a message of OpenMates (pictures/answer).
 * The person's own message stands only in a chat without a finished answer. The title of a chat is
 * never its picture: it stands below it.
 *
 * While an answer is made, the card shows the question as the person's message (`questionNow`), and
 * goes on doing so while this device asks for a picture for the answer (newAnswerPicture.ts).
 *
 * Only cards within two screens of the view are looked at; what a card still waits for is dropped
 * when it leaves. Messages and embeds the device lacks are asked through the one slow queue of
 * chatContent.ts, never from here. A finished picture is kept encrypted (pictureStore.ts) for its
 * version of the chat, so it is made once; a photo or web page picture with a small copy.
 */
import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import { chatDB, chatSyncService } from '@repo/ui';
import { isRawChatErrorMessage } from '@openmates/ui/src/components/chatHistoryFocusMerge';
import { createImageUrlOwner } from '@openmates/ui/src/components/embeds/images/imageEmbedCrypto';
import { resolveEmbed, resolveEmbedForOpen } from '@openmates/ui/src/services/embedResolver';
import type { AIMessageUpdatePayload } from '@openmates/ui/src/types/chat';
import { MAX_WIDTH_PREVIEW_THUMBNAIL, proxyImage } from '@openmates/ui/src/utils/imageProxy';
import { answersNewestFirst, embedIdsOf, isVisual, openEmbed, wordsOf, type AnswerMessage, type EmbedReader, type OpenedEmbed } from '../card/result';
import { writtenEmbeds } from '../chat/words';
import { askPictures } from '../core/screenOf';
import type { CardPicture, DrawnPicture, TimelineCard } from '../core/types';
import { beginning, cardAnswer, saidBy } from '../pictures/answer/cardAnswer';
import { imageAddress, imageSource } from '../pictures/foundImage';
import { APP, isMade, isOfTheWords, madeFirst, STITCHES } from '../pictures/made';
import { loadPicture, type LoadedPicture, type PictureOwner } from '../pictures/real/realPicture';
import { childIds } from '../pictures/results/fields';
import { infoOfAnswer } from '../pictures/results/infoOfAnswer';
import { resultPicture } from '../pictures/results/resultPicture';
import { onAccountChange } from './accountScope';
import { copyOf, photoThere } from './cardPhoto';
import { chatLook, messageWith } from './cards.svelte';
import { hiddenNames, latestMessages, ownMessages, queued } from './chatContent';
import { firstMessage, firstOf } from './firstMessage';
import { isAgentAnswer } from './agentAnswer';
import { answerPictureComing } from './newAnswerPicture';
import { olderPictureComing, olderWanted, onOlderMade } from './olderPicture';
import { isLater } from './answerGone';
import { eachKept, keepPhoto, keepPicture, keepTint, keptPicture, onPhotoGone, type KeptPicture } from './pictureStore';

/** Distance to the view from which on a card is looked at: two screens. */
const NEAR = '200% 0px';
/** Pictures of cards that left and are held for the way back. */
const KEEP_AWAY = 24;
/** Messages already on this device that are searched for a real visual. */
const WINDOW = 30;
/** When this page was opened, in seconds. */
const OPENED = Date.now() / 1000;
/** Embeds one search may ask the server for; further ones are read from this device only. */
const ASK_EMBEDS = 8;
/** Registry name of a search for pictures. */
const IMAGE_SEARCH = 'app:images:search';
/** Entries of a result that are searched for an image. */
const FOUND = 6;
/** Cards still near after everything was thrown away are looked at again. */
const AFTER_CLEAR_MS = 1000;
/** A kept visual that takes longer than this to load lets the first message be read meanwhile. */
const SLOW_MS = 1500;
/** A picture that has not come by then is left for a later look; the answer is drawn meanwhile. */
const COMES_MS = 8000;
/** Newest messages in which the question is looked for that is being answered. */
const LAST = 4;
/** Failed looks at one state of a chat before it is left alone. */
const TRIES = 3;

interface Entry {
	chatId: string;
	card: TimelineCard;
	pointer: string | undefined;
	running: boolean;
	/** Changes with every new activity of the chat; then the picture is looked for again. */
	state: string;
	/** Elements of this chat's card near the view (timeline, list of the line, project pages). */
	near: Set<HTMLElement>;
	/** The state that was fully looked at. */
	settled: string | null;
	/** Something was missing or unfinished; news of the chat starts the search again. */
	open: boolean;
	tries: number;
	busy: AbortController | null;
	/** Something arrived during the search. */
	again: boolean;
	/** A finished answer arrived that no search has read yet. */
	answered: boolean;
	owner: PictureOwner | null;
	loaded: LoadedPicture | null;
	/** When this chat was last seen being answered on this page. */
	ranAt?: number;
}

type Drawn = Omit<DrawnPicture, 'tint'>;

/** A picture on a card; one from outside names where it is from. */
export type ShownPicture = CardPicture & { source?: string };

const shown = new SvelteMap<string, ShownPicture>();
/** What is drawn for a chat without a real visual. Only a few words each, so they stay. */
const drawn = new SvelteMap<string, Drawn>();
/** The person's first message, for a chat without a picture of its own. */
const firstWords = new SvelteMap<string, string>();
/** The question of a chat that is being answered now, or whose picture is on its way. */
const questions = new SvelteMap<string, string>();
/** Chats that no longer count as being answered while their result is still made, or their answer is not here yet. */
const unfinished = new SvelteSet<string>();
/** The last words of an answer reach this device at most this long after its chat stopped. */
const LATE_MS = 15_000;
/** Chats whose picture is on its way. */
const awaited = new Set<string>();
/** Chats that have neither a picture nor a message with words. */
const wordless = new SvelteSet<string>();
/** Whether the last message of a chat is the person's own, once its messages were read here. */
const lastOwn = new SvelteMap<string, boolean>();
/** Chats whose picture is not kept here and has to be made first; then it comes in softly. */
const unkept = new SvelteSet<string>();
/** Addresses that came with a card (ideas) and that the browser could draw. */
const ready = new SvelteSet<string>();
/** Cards near the view whose picture came with the card. */
const nearReady = new Map<HTMLElement, string>();
const entries = new Map<string, Entry>();
/** Chats whose cards left the view, oldest first; their pictures are still held. */
let away: string[] = [];
let generation = 0;

/** Seed of every chat's colour, decided with its first picture. It never changes in front of the eyes. */
const tints = new Map<string, string>();

/** Seed of a card's colour as far as it is known now: its project, else the chat's category, else the chat. */
const tintOf = (card: TimelineCard): string => card.project?.id ?? chatLook(card.id)?.category ?? card.chatId ?? card.id;

/** The seed for the next visit: a project or category that became known after the colour was decided counts then. */
function nextTint(card: TimelineCard, chatId: string): string {
	const decided = tints.get(chatId);
	return card.project || !decided || decided === chatId ? tintOf(card) : decided;
}

/** The picture of a card, once it is here. Reads only: looking is started by `nearScreen`. */
export function pictureOf(card: TimelineCard): ShownPicture | undefined {
	if (card.picture?.url && ready.has(card.picture.url)) return card.picture;
	if (card.picture?.drawn) return card.picture;
	if (!card.chatId) return undefined;
	const real = shown.get(card.chatId);
	if (real) return real;
	const words = drawn.get(card.chatId);
	if (!words) return undefined;
	return { kind: 'text', drawn: { ...words, tint: tints.get(card.chatId) ?? tintOf(card) } };
}


/**
 * The question a card shows now instead of the picture its chat already has: while the answer is made
 * and until its own picture is there (owner, 25 Dec). Returning nothing here leaves the old picture.
 */
export const questionNow = (card: TimelineCard): string | undefined => (card.chatId ? questions.get(card.chatId) : undefined);

/** Whether a card has a picture to show large, not only the beginning of an answer as a message. */
export function hasPicture(card: TimelineCard): boolean {
	const picture = pictureOf(card);
	return !!picture?.url || (!!picture?.drawn && picture.drawn.layout !== 'answer');
}
askPictures((card) => questionNow(card) === undefined && hasPicture(card));

/**
 * True while a card that counts as done shows neither the answer nor its picture: it is not finished
 * for the person yet. A question that was never answered, or that the server refused, is not worked on.
 */
export const isAtWork = ({ chatId, state, refused }: TimelineCard): boolean =>
	state === 'done' && !refused && !!chatId && (unfinished.has(chatId) || (questions.has(chatId) && lastOwn.get(chatId) !== true));

/** The person's first message, while the chat has no picture of its own. A new chat brings it along. */
export const messageOf = (card: TimelineCard): string | undefined =>
	card.chatId && !pictureOf(card) ? (firstWords.get(card.chatId) ?? messageWith(card.chatId)) : undefined;

/** True when a card's picture was not kept and is made on this visit. */
export const isMadeNow = (chatId: string): boolean => unkept.has(chatId);

/** True when a chat has neither a picture nor a message with words. */
export const isWordless = (chatId: string): boolean => wordless.has(chatId);

/** True when the chat ends with the person's own message, false when it is answered, undefined until known and when the answer failed. */
export const lastIsQuestion = (chatId: string): boolean | undefined => lastOwn.get(chatId);

const stateOf = (card: TimelineCard): string => `${card.time}:${card.state === 'running'}:${card.picture?.embedId ?? ''}`;

function release(e: Entry): void {
	if (e.loaded?.own) URL.revokeObjectURL(e.loaded.url);
	e.owner?.destroy();
	e.loaded = null;
	e.owner = null;
}

/** The kept copy of a photo, until its chat has another picture. */
function showCopy(chatId: string, { kind, embedId, source, copy }: Extract<KeptPicture, { real: unknown }>['real']): void {
	shown.set(chatId, { kind, embedId, url: copy, ...(source ? { source } : {}) });
}
/** The copy a card shows of this photo, if it is one. */
function copyShown(chatId: string, embedId: string): string | undefined {
	const now = shown.get(chatId);
	return now?.embedId === embedId && now.url?.startsWith('data:') ? now.url : undefined;
}

/** What was kept stands on a card from its first moment on; the look at the chat then checks it. */
function showKept(chatId: string, kept: KeptPicture): void {
	if (shown.has(chatId) || drawn.has(chatId) || firstWords.has(chatId) || ('real' in kept && !kept.real.copy)) return;
	if (kept.tint && !tints.has(chatId)) tints.set(chatId, kept.tint);
	if ('real' in kept) showCopy(chatId, kept.real);
	else if ('drawn' in kept) drawn.set(chatId, kept.drawn);
	else firstWords.set(chatId, kept.message);
}
const readKept = (): void => {
	eachKept(showKept).catch((error) => console.warn('[timeline] The kept card pictures could not be read ahead', error));
};
// Beside the list of chats, not after it.
if (typeof indexedDB !== 'undefined') readKept();

/** Nothing of an account stays when it signs out or the workspace changes. */
function clearAll(): void {
	generation += 1;
	for (const e of entries.values()) {
		e.busy?.abort();
		release(e);
		e.settled = null;
		e.answered = false;
		e.tries = 0;
	}
	shown.clear();
	drawn.clear();
	firstWords.clear();
	questions.clear();
	unfinished.clear();
	awaited.clear();
	wordless.clear();
	lastOwn.clear();
	unkept.clear();
	tints.clear();
	ready.clear();
	away = [];
	// The same call also comes when the keys of an account that signs in have just been set up.
	setTimeout(() => {
		entries.forEach(ask);
		new Set(nearReady.values()).forEach((url) => void check(url));
	}, AFTER_CLEAR_MS);
}

/** The page learned whose it is: what is shown stays, and a look that was under way starts again. */
function lookAgain(): void {
	generation += 1;
	readKept();
	for (const e of entries.values()) {
		if (!e.busy) continue;
		e.busy.abort();
		ask(e);
	}
	new Set(nearReady.values()).forEach((url) => void check(url));
}
onAccountChange(clearAll, lookAgain);

/** False while one of the chat's cards is on the screen. */
const outOfSight = (e: Entry): boolean =>
	![...e.near].some((node) => {
		const { top, bottom, left, right, width } = node.getBoundingClientRect();
		if (width === 0 || bottom <= 0 || top >= innerHeight || right <= 0 || left >= innerWidth) return false;
		// The closed list of the line lies over the timeline and is only transparent.
		return node.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) ?? true;
	});

function ask(e: Entry): void {
	if (e.near.size === 0 || (e.settled === e.state && !e.answered)) return;
	if (e.busy) {
		e.again = true;
		return;
	}
	const busy = new AbortController();
	e.busy = busy;
	e.again = false;
	void look(e, busy.signal).finally(() => {
		e.busy = null;
		if (e.again) ask(e);
	});
}

/** True when the browser can really draw the address, so a broken picture never takes the place; undefined when it does not come. */
async function drawable(url: string): Promise<boolean | undefined> {
	const image = new Image();
	image.src = url;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<undefined>((resolve) => {
		timer = setTimeout(() => resolve(undefined), COMES_MS);
	});
	try {
		return await Promise.race([image.decode().then(() => true), late]);
	} catch {
		// The reason is not told by the browser; the caller reports it.
		return false;
	} finally {
		clearTimeout(timer);
	}
}

/**
 * A web picture is fetched once, here, so that its copy needs no second request. Where the browser
 * does not let it be read it is shown from its address.
 */
async function fetched(picture: LoadedPicture): Promise<LoadedPicture> {
	if (/^(blob|data):/.test(picture.url)) return picture;
	try {
		const response = await fetch(picture.url, { signal: AbortSignal.timeout(COMES_MS) });
		return { url: URL.createObjectURL(await response.blob()), own: true };
	} catch (error) {
		if (error instanceof DOMException && error.name === 'TimeoutError') throw error;
		return picture;
	}
}

/** A picture that came with its card: until it can be drawn, the card keeps its symbol. */
async function check(url: string): Promise<void> {
	if (ready.has(url)) return;
	const gen = generation;
	if (!(await drawable(url))) {
		console.warn('[timeline] The picture that came with a card could not be drawn');
		return;
	}
	if (gen === generation) ready.add(url);
}

/** Pages and diagrams drawn from their own source need no request and no turn in the queue. A stitch pattern has a stored picture. */
const madeHere = (embed: OpenedEmbed): boolean => typeof embed.content.code === 'string' || (embed.kind === 'chart' && embed.key !== STITCHES);

const says = (p: Drawn | null | undefined): p is Drawn => !!p && !!(p.info || p.heading || p.rows?.length || p.figure || p.code);

/** Beginning of the server's own sentence for an answer that failed (preprocessing_history.py). */
const FAILED = 'The AI service encountered an error while processing your request.';
/** What stands in place of an answer that failed is no answer: it never becomes a picture. */
const failed = (content: string): boolean => isRawChatErrorMessage(content) || content.trimStart().startsWith(FAILED);

type Real = { embed: OpenedEmbed; loaded: LoadedPicture; owner: PictureOwner };

/** One look at one state of a chat. */
async function look(e: Entry, signal: AbortSignal): Promise<void> {
	const { chatId, state } = e;
	const gen = generation;
	const gone = (): boolean => signal.aborted || gen !== generation;
	/** Something could not be read, or is still being made. */
	let missing = false;
	/** What was made has no picture yet: one may come without a new message. */
	let later = false;
	let asked = 0;
	/** The card goes on showing the question. */
	let asks = e.running;
	/** The question that is being answered is not on this device yet. */
	let early = false;
	/** Results that are still being made. */
	const making = new Set<string>();
	const { answered } = e;
	if (e.running) e.ranAt = Date.now();
	// The cards on the screen get their pictures first, also after scrolling.
	const canWait = (): boolean => outOfSight(e);
	e.answered = false;

	const read: EmbedReader = async (id) => {
		let embed = await resolveEmbed(id, { chatId, localOnly: true });
		if (!embed && asked++ < ASK_EMBEDS) {
			embed = (await queued(() => resolveEmbedForOpen(id, { chatId }), signal, canWait)) ?? null;
			missing ||= !embed;
		}
		missing ||= embed?.status === 'processing';
		if (embed?.status === 'processing') making.add(id);
		return embed;
	};

	const load = async (embed: OpenedEmbed): Promise<Real | undefined> => {
		const owner = createImageUrlOwner();
		const run = async (): Promise<Real | undefined> => {
			const address = imageAddress(embed.content);
			const found = address && proxyImage(address, MAX_WIDTH_PREVIEW_THUMBNAIL);
			const picture = (await loadPicture(embed, owner)) ?? (found ? { url: found, own: false } : undefined);
			const loaded = picture && (await fetched(picture));
			const draws = loaded && (await drawable(loaded.url));
			if (loaded && draws) return { embed, loaded, owner };
			missing ||= !!loaded && draws === undefined;
			if (loaded?.own) URL.revokeObjectURL(loaded.url);
			if (loaded) console.warn(`[timeline] A card's picture could not be drawn (${embed.kind})`);
			return undefined;
		};
		let real: Real | undefined;
		try {
			real = await (madeHere(embed) ? run() : queued(run, signal, canWait));
		} catch (error) {
			missing = true;
			console.warn(`[timeline] A card's picture did not load (${embed.kind})`, error);
		}
		if (!real) owner.destroy();
		return real;
	};

	/** Shows a finished real visual; what was held before goes. */
	const showReal = (real: Real): void => {
		// The same photo stands there already.
		if (copyShown(chatId, real.embed.embedId)) return drop(real);
		release(e);
		e.owner = real.owner;
		e.loaded = real.loaded;
		const source = imageSource(real.embed.content);
		shown.set(chatId, {
			kind: real.embed.kind,
			embedId: real.embed.embedId,
			url: real.loaded.url,
			...(source ? { source } : {})
		});
		wordless.delete(chatId);
		if (e.near.size === 0) left(e);
	};
	/** Keeps a small copy of the photo now on the card, once what is `saved` of the chat names it. */
	const keepCopy = async ({ embed, loaded }: Real, saved: Promise<void>): Promise<void> => {
		const { embedId, kind } = embed;
		const areas = [...e.near];
		if (areas.length === 0) return;
		const pixels = Math.min(devicePixelRatio, 2);
		const size = (side: 'clientWidth' | 'clientHeight'): number => Math.max(...areas.map((area) => area[side])) * pixels;
		const copy =
			copyShown(chatId, embedId) ?? (await copyOf(loaded.url, size('clientWidth'), size('clientHeight'), ['text', 'web_page', 'app'].includes(kind)));
		if (!copy || gone() || !(await photoThere(chatId, embedId))) return;
		await saved;
		const source = imageSource(embed.content);
		if (!gone()) await keepPhoto(chatId, embedId, { copy, ...(source ? { source } : {}) });
	};
	const copyLater = (real: Real, saved: Promise<void>): void => {
		keepCopy(real, saved).catch((error) => console.warn('[timeline] The copy of a photo could not be kept', error));
	};
	const showDrawn = (picture: Drawn): void => {
		drawn.set(chatId, picture);
		wordless.delete(chatId);
		shown.delete(chatId);
		release(e);
	};
	const showMessage = (words: string): void => {
		if (firstWords.get(chatId) !== words) firstWords.set(chatId, words);
		wordless.delete(chatId);
	};
	/** Shows the first message as soon as this device has it; whatever picture comes takes its place. */
	const showFirst = async (): Promise<void> => {
		const words = await firstMessage(chatId);
		if (words && !gone()) showMessage(words);
	};
	const settle = (): void => {
		e.settled = state;
		e.open = missing || early || later;
		e.tries = 0;
	};
	/** The newest message of the person takes the place of the picture. */
	const showQuestion = async (): Promise<void> => {
		const words = firstOf((await ownMessages(chatId)).messages.toReversed());
		if (words && !gone()) questions.set(chatId, words);
	};

	const search = async (): Promise<void> => {
		const version = Number((await chatDB.getChat(chatId))?.messages_v ?? 0);
		const found = await keptPicture(chatId, version);
		// The question that was kept is no picture of the answer that has just come.
		const before = found && { ...found, current: found.current && !(answered && found.picture.unanswered) };
		if (gone()) return;
		if (!before?.current) unkept.add(chatId);
		if (!tints.has(chatId)) tints.set(chatId, before?.picture.tint ?? tintOf(e.card));
		if (e.running) {
			early = (await localMessages(chatId, LAST)).findLast((m) => !m.streaming)?.role !== 'user';
			if (!early) await showQuestion();
			if (gone()) return;
			if (shown.has(chatId) || drawn.has(chatId)) return settle();
		}

		// While another answer is written, the picture the chat had stays.
		const kept = before && (before.current || (e.running && !('message' in before.picture))) ? before.picture : undefined;
		if (kept && before?.current) {
			asks ||= kept.unanswered === true;
			if (kept.failed) lastOwn.delete(chatId);
			else lastOwn.set(chatId, kept.unanswered === true);
			if (kept.tint !== nextTint(e.card, chatId)) tintLater(e);
		}
		if (kept && 'message' in kept) {
			showMessage(kept.message);
			drawn.delete(chatId);
			shown.delete(chatId);
			release(e);
			return settle();
		} else if (kept && 'drawn' in kept) {
			showDrawn(kept.drawn);
			// The picture of an app may have been stored since then.
			// Nor was the server asked yet for one of an answer that is only drawn from its words.
			if (e.running || (!kept.awaits && (kept.answer || !olderWanted(chatId)))) return settle();
		} else if (kept) {
			setTimeout(() => {
				if (gone() || shown.has(chatId)) return;
				unkept.add(chatId);
				showFirst().catch((error) => console.warn('[timeline] The first message of a chat could not be read', error));
			}, SLOW_MS);
		}
		/** Shows a visual whose embed is known. */
		const showAgain = async (id: string): Promise<boolean> => {
			const embed = await openEmbed(id, read);
			const real = embed && (await load(embed));
			if (!real) return false;
			if (gone()) {
				drop(real);
				return false;
			}
			showReal(real);
			if (before?.current) copyLater(real, Promise.resolve());
			return true;
		};
		// A copy of exactly this version needs nothing loaded, only its photo still there.
		if (kept && 'real' in kept && before?.current && kept.real.copy && (!e.pointer || e.pointer === kept.real.embedId)) {
			if (!shown.has(chatId)) showCopy(chatId, kept.real);
			const there = copyShown(chatId, kept.real.embedId) && (await openEmbed(kept.real.embedId, read));
			if (gone()) return;
			if (there) return settle();
			shown.delete(chatId);
		}
		const pointers = [e.pointer, kept && 'real' in kept ? kept.real.embedId : undefined];
		for (const id of new Set(pointers.filter((p): p is string => !!p))) {
			if (await showAgain(id)) return settle();
			if (gone()) return;
		}

		unkept.add(chatId);
		if (!shown.has(chatId) && !drawn.has(chatId) && !firstWords.has(chatId)) await showFirst();
		if (gone()) return;
		// A chat that has just begun has nothing else yet; its finished answer is another state of the card.
		if (e.running && firstWords.has(chatId) && !(await localMessages(chatId, WINDOW)).some((m) => m.role === 'assistant' && !m.streaming)) return settle();
		const latest = await latestMessages(chatId, signal, canWait);
		if (gone()) return;
		if (!latest) {
			missing = true;
			asks = true;
			if (!firstWords.has(chatId)) wordless.add(chatId);
			return;
		}
		const last = latest.messages.at(-1);
		const unanswered = last?.role === 'user';
		asks ||= unanswered;
		const noAnswer = last?.role === 'assistant' && failed(last.content);
		if (e.running || noAnswer) lastOwn.delete(chatId);
		else if (last) lastOwn.set(chatId, unanswered);
		const keep = async (picture: KeptPicture): Promise<void> => {
			if (missing || e.running || latest.version <= 0) return;
			const tint = nextTint(e.card, chatId);
			await keepPicture(chatId, latest.version, { ...picture, tint, ...(unanswered ? { unanswered } : {}), ...(noAnswer ? { failed: noAnswer } : {}) }).catch((error) =>
				console.warn('[timeline] A card picture could not be kept', error)
			);
		};

		const keepReal = (real: Real): void => {
			copyLater(real, keep({ real: { embedId: real.embed.embedId, kind: real.embed.kind } }));
		};

		/** Shows the first image the result or one of its entries brings along. */
		const showFound = async (found: OpenedEmbed): Promise<boolean> => {
			const from = [found];
			for (const id of childIds(found.content).slice(0, FOUND)) {
				const child = await openEmbed(id, read);
				if (gone()) return false;
				if (child) from.push(child);
			}
			for (const embed of from) {
				if (!imageAddress(embed.content)) continue;
				const real = await load(embed);
				if (!real) continue;
				if (gone()) {
					drop(real);
					return false;
				}
				showReal(real);
				keepReal(real);
				return true;
			}
			return false;
		};

		const named = await hiddenNames(chatId);
		const newest = latest.messages.findLast((m) => m.role === 'assistant' && !m.streaming && !failed(m.content));
		// What was asked for the newest answer stays its picture while the chat goes on.
		const had = before?.picture;
		// An answer that is missing here may still come with the sync; if it was deleted, its picture goes then (pictureStore.ts).
		if (had && 'drawn' in had && had.answer && !isLater(had, newest)) {
			showDrawn(had.drawn);
			if (had.answer === newest?.id) void keep({ drawn: had.drawn, answer: had.answer, answerAt: newest.at });
			else later = true;
			if (!missing) settle();
			return;
		}
		/**
		 * True while a picture for the new answer is on its way: until then the question stands there. An
		 * answer that was there before this page was opened begins on the card meanwhile.
		 */
		const waits = async (): Promise<boolean> => {
			const coming = e.running || noAnswer ? undefined : answerPictureComing(chatId, latest.messages, named, nextTint(e.card, chatId));
			if (!coming) {
				if (e.running || noAnswer || !newest?.id) return false;
				// It may have come after this look had read what is kept: then the words must not take its place.
				const now = (await keptPicture(chatId, latest.version))?.picture;
				if (gone()) return true;
				if (!now || !('drawn' in now) || now.answer !== newest.id) return false;
				showDrawn(now.drawn);
				if (!missing) settle();
				return true;
			}
			const begins = !answered && newest && (newest.at ?? Infinity) < OPENED ? cardAnswer([wordsOf(named(newest.content))].filter(Boolean), chatId) : undefined;
			if (says(begins)) {
				useDrawn(begins, true);
				lookAfter(chatId, coming);
				return true;
			}
			asks = true;
			await showQuestion();
			if (gone()) return true;
			settle();
			lookAfter(chatId, coming);
			return true;
		};
		/** A drawing stands for the chat, unless a visual that failed to load now keeps its place; it is tried again. */
		const useDrawn = (picture: Drawn, awaits = false): void => {
			if (!(missing && shown.has(chatId))) showDrawn(picture);
			void keep({ drawn: picture, ...(awaits ? { awaits } : {}) });
			if (!missing) settle();
		};
		/** What it makes has no picture yet: the question stays while it is being made, then the answer begins on the card until one is there. */
		const waitFor = async (messages: AnswerMessage[], answer: AnswerMessage): Promise<void> => {
			later = true;
			const begins = making.size > 0 ? undefined : beginning(wordsOf(named(answer.content)), chatId);
			if (begins) return useDrawn(begins, true);
			const asked = messages.slice(0, messages.indexOf(answer)).findLast((m) => m.role === 'user');
			const words = (asked && firstOf([named(asked.content)])) || firstWords.get(chatId) || firstOf((await ownMessages(chatId, signal, canWait)).messages);
			if (gone()) return;
			if (words) {
				showMessage(words);
				void keep({ message: words });
			} else wordless.add(chatId);
			// A stored picture that did not load now keeps its place; it is tried again.
			if (missing && making.size === 0) return;
			drawn.delete(chatId);
			shown.delete(chatId);
			release(e);
			settle();
		};
		// Nothing older stands for a chat whose newest answer is still making something.
		if (newest) {
			for (const id of embedIdsOf(newest)) await read(id);
			if (gone()) return;
			if (making.size > 0) return waitFor(latest.messages, newest);
		}
		// An answer of words has nothing of its own to show, also with a table or pages it read; what older answers found is not its picture.
		// An agent on the person's own computer writes its picture itself: that one goes before a command or file it names.
		if (newest && (isAgentAnswer(newest.id) || !(await showsItself(newest, read)))) {
			if (await waits()) return;
			// The card stays as it is until the picture of an older answer is here.
			const older = gone() || e.running || noAnswer ? undefined : olderPictureComing(chatId, latest.messages, () => e.near.size > 0, named, nextTint(e.card, chatId));
			if (older) lookAfter(chatId, older);
		}
		if (gone()) return;

		const seen = new Set<string>();
		const older = await localMessages(chatId, WINDOW);
		for (const messages of [latest.messages, older]) {
			for await (const { message, embeds } of answersNewestFirst(messages.filter((m) => !failed(m.content)), read)) {
				if (gone()) return;
				const fresh = embeds.filter(({ embedId }) => !seen.has(embedId));
				for (const { embedId } of fresh) seen.add(embedId);
				const made = fresh.some(isMade);
				if (!made && messages === latest.messages && writtenEmbeds(message.content).length === 0) {
					const info = await infoOfAnswer(message, read, named);
					if (gone()) return;
					if (info) return useDrawn({ layout: 'results', info });
				}
				let result: OpenedEmbed | undefined;
				for (const embed of madeFirst(fresh)) {
					if (result && isMade(result)) break;
					if (embed.key === IMAGE_SEARCH) {
						// Pictures that were looked for are a visual like any other.
						if (await showFound(embed)) return settle();
						if (gone()) return;
					}
					const real = isVisual(embed) || embed.key === APP ? await load(embed) : undefined;
					if (gone()) return real && drop(real);
					if (real) {
						showReal(real);
						keepReal(real);
						return settle();
					}
					// Only what was made, or found in the last few messages, still stands for the chat.
					if (!isVisual(embed) && (isMade(embed) || messages === latest.messages)) result ??= embed;
				}
				if (!result) continue;
				if (result.key === APP) return waitFor(messages, message);
				if (!isMade(result) && (await showFound(result))) return settle();
				if (gone()) return;
				const drawing = await resultPicture(result, chatId, read, named);
				if (gone()) return;
				if (!says(drawing)) continue;
				return useDrawn(drawing);
			}
		}

		if (await waits()) return;

		// Newest first. What an answer that failed left behind is no answer.
		const answers = [...older, ...latest.messages]
			.filter((m) => m.role === 'assistant' && !m.streaming && !failed(m.content))
			.map((m) => wordsOf(named(m.content)))
			.filter(Boolean)
			.reverse();
		// After a mere "You are welcome" the picture the chat had says more; it was made for the answer before.
		const thanks = !!newest && !saidBy(wordsOf(named(newest.content)), chatId);
		const picture = cardAnswer(answers, chatId);
		if (thanks && had && 'drawn' in had) {
			showDrawn(had.drawn);
			void keep({ drawn: had.drawn, ...(had.answer ? { answer: had.answer, answerAt: had.answerAt } : {}) });
		} else if (had && 'real' in had && (await showAgain(had.real.embedId))) {
			void keep({ real: had.real });
		} else if (gone()) {
			return;
		} else if (says(picture)) {
			return useDrawn(picture);
		} else {
			const words = firstOf((await ownMessages(chatId, signal, canWait)).messages);
			if (gone()) return;
			if (words) {
				showMessage(words);
				if (!missing) {
					// The picture it had was deleted.
					shown.delete(chatId);
					release(e);
				}
				void keep({ message: words });
			} else wordless.add(chatId);
		}
		if (!missing) settle();
	};

	try {
		await search();
		if (gone()) return;
		if (!asks) questions.delete(chatId);
		const late = lastOwn.get(chatId) === true ? (e.ranAt ?? 0) + LATE_MS - Date.now() : 0;
		if (!e.running && e.ranAt && (making.size > 0 || late > 0)) unfinished.add(chatId);
		// A search that began while the chat still ran says nothing about its end: the next one does.
		else if (e.running || e.state === state) unfinished.delete(chatId);
		if (!e.running && late > 0) setTimeout(() => gen === generation && making.size === 0 && lastOwn.get(chatId) === true && unfinished.delete(chatId), late);
	} catch (error) {
		missing = true;
		if (gone()) return;
		unfinished.delete(chatId);
		unkept.add(chatId);
		if (!firstWords.has(chatId)) wordless.add(chatId);
		console.warn('[timeline] Looking for a card picture failed', error);
	}
	if (e.settled === state) return;
	e.answered ||= answered;
	if (gone()) return;
	if (++e.tries >= TRIES) {
		settle();
		e.answered = false;
		if (!e.running) questions.delete(chatId);
	}
}

/** The answer has a picture of its own: something it made, or a result that says more than its words. */
async function showsItself(answer: AnswerMessage, read: EmbedReader): Promise<boolean> {
	const embeds: OpenedEmbed[] = [];
	for await (const one of answersNewestFirst([answer], read)) embeds.push(...one.embeds);
	if (!embeds.every(isOfTheWords)) return true;
	// Something in its words cannot be read here yet.
	return writtenEmbeds(answer.content).some((id) => !embeds.some(({ embedId }) => embedId === id));
}

/** The chat is looked at again once the picture on its way is here, or none comes. */
function lookAfter(chatId: string, coming: Promise<unknown>): void {
	if (awaited.has(chatId)) return;
	awaited.add(chatId);
	const gen = generation;
	coming
		.catch((error) => console.warn('[timeline] The picture of an answer could not be kept', error))
		.then(() => {
			if (gen !== generation) return;
			awaited.delete(chatId);
			const e = entries.get(chatId);
			if (!e) return;
			e.settled = null;
			ask(e);
		});
}

/** The project of a chat became known, or another one: its kept picture has that colour at the next visit. */
function tintLater(e: Entry): void {
	keepTint(e.chatId, nextTint(e.card, e.chatId)).catch((error) => console.warn('[timeline] The colour of a card could not be kept', error));
}

function drop(real: Real): void {
	if (real.loaded.own) URL.revokeObjectURL(real.loaded.url);
	real.owner.destroy();
}

/** The newest messages this device already holds, oldest first. */
async function localMessages(chatId: string, limit: number): Promise<AnswerMessage[]> {
	const { messages } = await chatDB.getMessageWindowForChat(chatId, { direction: 'latest', limit });
	return [...messages]
		.sort((a, b) => a.created_at - b.created_at)
		.flatMap((m) =>
			(m.role === 'assistant' || m.role === 'user') && typeof m.content === 'string' && m.content
				? [{ role: m.role, content: m.content, streaming: m.status === 'streaming' }]
				: []
		);
}

/** The card left: its picture stays for a while, the oldest ones go. */
function left(e: Entry): void {
	e.busy?.abort();
	away = [...away.filter((id) => id !== e.chatId), e.chatId];
	while (away.length > KEEP_AWAY) {
		const old = entries.get(away.shift() ?? '');
		if (!old || old.near.size > 0) continue;
		release(old);
		shown.delete(old.chatId);
		old.settled = null;
		if (!old.busy) entries.delete(old.chatId);
	}
}

/** Something of a chat arrived on this device: a card near the view may find its picture now. */
function arrived(event: Event): void {
	const detail = (event as CustomEvent<{ chat_id?: string; newMessage?: { role: string; status?: string } } | undefined>).detail;
	const e = detail?.chat_id ? entries.get(detail.chat_id) : undefined;
	if (!e) return;
	if (e.open || (e.running && !firstWords.has(e.chatId))) e.settled = null;
	// The card can be done before its answer is here, and an answer within the same second changes nothing on the card.
	if (detail?.newMessage?.role === 'assistant' && detail.newMessage.status !== 'streaming') e.answered = true;
	ask(e);
}

/** A photo or a message was deleted: a copy goes from the card at once, and the chat is looked at again. */
onPhotoGone((chatId) => {
	drawn.delete(chatId);
	if (shown.get(chatId)?.url?.startsWith('data:')) shown.delete(chatId);
	const e = entries.get(chatId);
	if (!e) return;
	e.settled = null;
	ask(e);
});

/** Cards that were settled before the server said that it makes pictures of older chats. */
onOlderMade(() => {
	for (const e of entries.values()) {
		if (e.running) continue;
		e.settled = null;
		ask(e);
	}
});

let listening = false;
function listen(): void {
	if (listening) return;
	listening = true;
	for (const name of ['embedUpdated', 'chatUpdated']) chatSyncService.addEventListener(name, arrived);
	chatSyncService.addEventListener('aiMessageChunk', (event) => {
		if (import.meta.env.VITE_TIMELINE_CARDS !== '1') return;
		const chunk = (event as CustomEvent<AIMessageUpdatePayload>).detail;
		import('./checkAhead').then(({ checkAhead }) => checkAhead(chunk)).catch((error) => console.warn('[timeline] The early check could not be loaded', error));
	});
}

const observers = new WeakMap<Element | Document, IntersectionObserver>();
const onNear = new WeakMap<Element, (near: boolean) => void>();

/** The margin only counts for the element that scrolls, so each one has its own watcher. */
function observerFor(node: HTMLElement): IntersectionObserver {
	let root: HTMLElement | null = node.parentElement;
	while (root && !/auto|scroll/.test(getComputedStyle(root).overflowY)) root = root.parentElement;
	const at = root ?? document;
	let observer = observers.get(at);
	if (!observer) {
		observer = new IntersectionObserver(
			(changes) => {
				for (const c of changes) onNear.get(c.target)?.(c.isIntersecting);
			},
			{ root: at, rootMargin: NEAR }
		);
		observers.set(at, observer);
	}
	return observer;
}

/** Action for a card's element: looks for the picture while the element is near the view. */
export function nearScreen(
	node: HTMLElement,
	card: TimelineCard
): { update(card: TimelineCard): void; destroy(): void } {
	listen();
	let now = card;
	let near = false;

	const enter = (): void => {
		const url = now.picture?.url;
		if (url) {
			nearReady.set(node, url);
			void check(url);
			return;
		}
		nearReady.delete(node);
		if (!now.chatId || now.picture?.drawn) return;
		let e = entries.get(now.chatId);
		if (!e) {
			e = {
				chatId: now.chatId,
				card: now,
				pointer: undefined,
				running: false,
				state: '',
				near: new Set(),
				settled: null,
				open: false,
				tries: 0,
				busy: null,
				again: false,
				answered: false,
				owner: null,
				loaded: null
			};
			entries.set(now.chatId, e);
		}
		e.card = now;
		e.near.add(node);
		away = away.filter((id) => id !== now.chatId);
		if (e.state !== stateOf(now)) e.tries = 0;
		e.state = stateOf(now);
		// Just stopped: worked on until the search below knows whether its answer and picture are here.
		if (e.running && now.state === 'done') unfinished.add(now.chatId);
		e.running = now.state === 'running';
		e.pointer = now.picture?.embedId;
		ask(e);
	};
	const leave = (): void => {
		nearReady.delete(node);
		const e = now.chatId ? entries.get(now.chatId) : undefined;
		if (e?.near.delete(node) && e.near.size === 0) left(e);
	};

	const observer = observerFor(node);
	onNear.set(node, (is) => {
		near = is;
		if (is) enter();
		else leave();
	});
	observer.observe(node);

	return {
		update(next) {
			const same =
				next.chatId === now.chatId && next.picture?.url === now.picture?.url && stateOf(next) === stateOf(now);
			if (next.chatId !== now.chatId) leave();
			const filed = next.chatId === now.chatId && next.project?.id !== now.project?.id;
			now = next;
			const e = next.chatId ? entries.get(next.chatId) : undefined;
			if (e) e.card = next;
			if (e && filed && e.settled) tintLater(e);
			if (near && !same) enter();
		},
		destroy() {
			observer.unobserve(node);
			onNear.delete(node);
			leave();
		}
	};
}
