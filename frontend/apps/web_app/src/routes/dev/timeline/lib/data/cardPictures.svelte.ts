/**
 * The pictures of the timeline's cards. Every chat has one, chosen in this order: its newest real
 * visual (pictures/real), else an image its newest result brings along (pictures/foundImage), else
 * that result drawn (pictures/results), else its latest answer drawn (pictures/answer), else its question. Right after sending, the message itself stands there
 * until the answer is finished; a short follow-up ("thanks") leaves the picture as it is.
 *
 * Only cards within two screens of the view are looked at; what a card still waits for is dropped
 * when it leaves. Messages and embeds the device lacks are asked through the one slow queue of
 * chatContent.ts, never from here. A finished picture is kept encrypted (pictureStore.ts) for its
 * version of the chat, so it is made once.
 */
import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import { chatDB, chatSyncService } from '@repo/ui';
import { createImageUrlOwner } from '@openmates/ui/src/components/embeds/images/imageEmbedCrypto';
import { resolveEmbed, resolveEmbedForOpen } from '@openmates/ui/src/services/embedResolver';
import { MAX_WIDTH_PREVIEW_THUMBNAIL, proxyImage } from '@openmates/ui/src/utils/imageProxy';
import { registerWorkspaceCacheClear } from '@openmates/ui/src/services/workspaceCacheLifecycle';
import { embedsNewestFirst, isVisual, openEmbed, wordsOf, type AnswerMessage, type EmbedReader, type OpenedEmbed } from '../card/result';
import type { CardPicture, DrawnPicture, TimelineCard } from '../core/types';
import { answerPicture, questionPicture } from '../pictures/answer/answerPicture';
import { wordCount } from '../pictures/answer/words';
import { imageAddress, imageSource } from '../pictures/foundImage';
import { loadPicture, type LoadedPicture, type PictureOwner } from '../pictures/real/realPicture';
import { childIds } from '../pictures/results/fields';
import { resultPicture } from '../pictures/results/resultPicture';
import { chatLook } from './cards.svelte';
import { latestMessages, queued } from './chatContent';
import { keepPicture, keptPicture, type KeptPicture } from './pictureStore';

/** Distance to the view from which on a card is looked at: two screens. */
const NEAR = '200% 0px';
/** Pictures of cards that left and are held for the way back. */
const KEEP_AWAY = 24;
/** Messages already on this device that are searched for a real visual. */
const WINDOW = 30;
/** Embeds one search may ask the server for; further ones are read from this device only. */
const ASK_EMBEDS = 8;
/** Registry name of a search for pictures. */
const IMAGE_SEARCH = 'app:images:search';
/** Entries of a result that are searched for an image. */
const FOUND = 6;
/** Cards still near after everything was thrown away are looked at again. */
const AFTER_CLEAR_MS = 1000;
/** Failed looks at one state of a chat before it is left alone. */
const TRIES = 3;
/** A message shorter than this ("thanks a lot") does not take the place of a picture. */
const FEW_WORDS = 4;

interface Entry {
	chatId: string;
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
	owner: PictureOwner | null;
	loaded: LoadedPicture | null;
}

type Drawn = Omit<DrawnPicture, 'tint'>;

/** A picture on a card; one from outside names where it is from. */
export type ShownPicture = CardPicture & { source?: string };

const shown = new SvelteMap<string, ShownPicture>();
/** What is drawn for a chat without a real visual. Only a few words each, so they stay. */
const drawn = new SvelteMap<string, Drawn>();
/** The message just sent, until its answer is finished. */
const sent = new SvelteMap<string, Drawn>();
/** Whether the last message of a chat is the person's own, once its messages were read here. */
const lastOwn = new SvelteMap<string, boolean>();
/** Addresses that came with a card (ideas) and that the browser could draw. */
const ready = new SvelteSet<string>();
/** Cards near the view whose picture came with the card. */
const nearReady = new Map<HTMLElement, string>();
const entries = new Map<string, Entry>();
/** Chats whose cards left the view, oldest first; their pictures are still held. */
let away: string[] = [];
let generation = 0;

/** Seed of a card's colour: its project, else the chat's category, else the chat. */
export const tintOf = (card: TimelineCard): string =>
	card.project?.id ?? chatLook(card.id)?.category ?? card.chatId ?? card.id;

/** The picture of a card, once it is here. Reads only: looking is started by `nearScreen`. */
export function pictureOf(card: TimelineCard): ShownPicture | undefined {
	if (card.picture?.url && ready.has(card.picture.url)) return card.picture;
	if (card.picture?.drawn) return card.picture;
	if (!card.chatId) return undefined;
	const waiting = sent.get(card.chatId);
	const real = waiting ? undefined : shown.get(card.chatId);
	if (real) return real;
	const words = waiting ?? drawn.get(card.chatId);
	// The colour is put in here, so it is right as soon as the chat's category is known.
	return words && { kind: 'text', drawn: { ...words, tint: tintOf(card) } };
}

/** True when the chat ends with the person's own message, false when it is answered, undefined until known. */
export const lastIsQuestion = (chatId: string): boolean | undefined => lastOwn.get(chatId);

const stateOf = (card: TimelineCard): string => `${card.time}:${card.state === 'running'}:${card.picture?.embedId ?? ''}`;

function release(e: Entry): void {
	if (e.loaded?.own) URL.revokeObjectURL(e.loaded.url);
	e.owner?.destroy();
	e.loaded = null;
	e.owner = null;
}

/** Nothing of an account stays when it signs out or the workspace changes. */
function clearAll(): void {
	generation += 1;
	for (const e of entries.values()) {
		e.busy?.abort();
		release(e);
		e.settled = null;
		e.tries = 0;
	}
	shown.clear();
	drawn.clear();
	sent.clear();
	lastOwn.clear();
	ready.clear();
	away = [];
	// The same call also comes when the keys of a signed-in account have just been set up.
	setTimeout(() => {
		entries.forEach(ask);
		new Set(nearReady.values()).forEach((url) => void check(url));
	}, AFTER_CLEAR_MS);
}
registerWorkspaceCacheClear(clearAll);

function ask(e: Entry): void {
	if (e.near.size === 0 || e.settled === e.state) return;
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

/** True when the browser can really draw the address, so a broken picture never takes the place. */
async function drawable(url: string): Promise<boolean> {
	const image = new Image();
	image.src = url;
	try {
		await image.decode();
		return true;
	} catch {
		// The reason is not told by the browser; the caller reports it.
		return false;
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

/** Pages and diagrams drawn from their own source need no request and no turn in the queue. */
const madeHere = (embed: OpenedEmbed): boolean => typeof embed.content.code === 'string' || embed.kind === 'chart';

const says = (p: Drawn | null | undefined): p is Drawn => !!p && !!(p.heading || p.rows?.length || p.figure || p.code);

type Real = { embed: OpenedEmbed; loaded: LoadedPicture; owner: PictureOwner };

/** One look at one state of a chat. */
async function look(e: Entry, signal: AbortSignal): Promise<void> {
	const { chatId, state } = e;
	const gen = generation;
	const gone = (): boolean => signal.aborted || gen !== generation;
	/** Something could not be read, or is still being made. */
	let missing = false;
	let asked = 0;

	const read: EmbedReader = async (id) => {
		let embed = await resolveEmbed(id, { chatId, localOnly: true });
		if (!embed && asked++ < ASK_EMBEDS) {
			embed = (await queued(() => resolveEmbedForOpen(id, { chatId }), signal)) ?? null;
			missing ||= !embed;
		}
		missing ||= embed?.status === 'processing';
		return embed;
	};

	const load = async (embed: OpenedEmbed): Promise<Real | undefined> => {
		const owner = createImageUrlOwner();
		const run = async (): Promise<Real | undefined> => {
			const address = imageAddress(embed.content);
			const found = address && proxyImage(address, MAX_WIDTH_PREVIEW_THUMBNAIL);
			const loaded = (await loadPicture(embed, owner)) ?? (found ? { url: found, own: false } : undefined);
			if (loaded && (await drawable(loaded.url))) return { embed, loaded, owner };
			if (loaded?.own) URL.revokeObjectURL(loaded.url);
			if (loaded) console.warn(`[timeline] A card's picture could not be drawn (${embed.kind})`);
			return undefined;
		};
		let real: Real | undefined;
		try {
			real = await (madeHere(embed) ? run() : queued(run, signal));
		} catch (error) {
			missing = true;
			console.warn(`[timeline] A card's picture did not load (${embed.kind})`, error);
		}
		if (!real) owner.destroy();
		return real;
	};

	/** Shows a finished real visual; what was held before goes. */
	const showReal = (real: Real): void => {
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
		sent.delete(chatId);
		if (e.near.size === 0) left(e);
	};
	const showDrawn = (picture: Drawn): void => {
		drawn.set(chatId, picture);
		sent.delete(chatId);
		shown.delete(chatId);
		release(e);
	};
	const settle = (): void => {
		e.settled = state;
		e.open = missing;
		e.tries = 0;
	};

	const search = async (): Promise<void> => {
		if (e.running) {
			const last = (await localMessages(chatId, 2)).filter((m) => !m.streaming).at(-1);
			const words = last?.role === 'user' ? wordsOf(last.content) : '';
			if (gone()) return;
			const picture = words && questionPicture(words, chatId);
			const hasOne = shown.has(chatId) || drawn.has(chatId);
			if (picture && says(picture) && (!hasOne || wordCount(words) >= FEW_WORDS)) sent.set(chatId, picture);
			// The answer is still being written; the finished one is another state of the card.
			if (picture || hasOne) return settle();
		}

		const version = Number((await chatDB.getChat(chatId))?.messages_v ?? 0);
		const kept = version > 0 ? await keptPicture(chatId, version) : undefined;
		if (gone()) return;
		if (kept) lastOwn.set(chatId, kept.unanswered === true);
		if (kept && 'drawn' in kept) {
			showDrawn(kept.drawn);
			return settle();
		}
		const pointers = [e.pointer, kept && 'real' in kept ? kept.real.embedId : undefined];
		for (const id of new Set(pointers.filter((p): p is string => !!p))) {
			const embed = await openEmbed(id, read);
			const real = embed && (await load(embed));
			if (real) return gone() ? drop(real) : (showReal(real), settle());
		}

		const latest = await latestMessages(chatId, signal);
		if (gone()) return;
		if (!latest) {
			missing = true;
			return;
		}
		const last = latest.messages.at(-1);
		const unanswered = last?.role === 'user';
		if (last) lastOwn.set(chatId, unanswered);
		const keep = (picture: KeptPicture): void => {
			if (missing || e.running || latest.version <= 0) return;
			keepPicture(chatId, latest.version, unanswered ? { ...picture, unanswered } : picture).catch((error) =>
				console.warn('[timeline] A card picture could not be kept', error)
			);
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
				keep({ real: { embedId: embed.embedId, kind: embed.kind } });
				return true;
			}
			return false;
		};

		let result: OpenedEmbed | undefined;
		const seen = new Set<string>();
		const older = await localMessages(chatId, WINDOW);
		for (const messages of [latest.messages, older]) {
			for await (const { embed } of embedsNewestFirst(messages, read)) {
				if (gone()) return;
				if (seen.has(embed.embedId)) continue;
				seen.add(embed.embedId);
				if (embed.key === IMAGE_SEARCH) {
					// Pictures that were looked for are a visual like any other: the newest one wins.
					if (await showFound(embed)) return settle();
					if (gone()) return;
				}
				if (!isVisual(embed)) {
					// Only a result of the last few messages still stands for the chat.
					if (messages === latest.messages) result ??= embed;
					continue;
				}
				const real = await load(embed);
				if (!real) continue;
				if (gone()) return drop(real);
				showReal(real);
				keep({ real: { embedId: real.embed.embedId, kind: real.embed.kind } });
				return settle();
			}
		}

		if (result && (await showFound(result))) return settle();
		if (gone()) return;

		const newest = (role: AnswerMessage['role']): string =>
			latest.messages
				.filter((m) => m.role === role && !m.streaming)
				.map((m) => wordsOf(m.content))
				.findLast(Boolean) ?? '';
		const [answer, question] = [newest('assistant'), newest('user')];
		const picture = [
			result && (await resultPicture(result, chatId, read)),
			answer ? answerPicture(answer, chatId) : undefined,
			// An answer of only a polite word has nothing to draw; then the question stands.
			question ? questionPicture(question, chatId) : undefined
		].find(says);
		if (gone()) return;
		if (picture) {
			// A visual that failed to load now keeps its place; it is tried again.
			if (!(missing && shown.has(chatId))) showDrawn(picture);
			keep({ drawn: picture });
		}
		if (!missing) settle();
	};

	try {
		await search();
	} catch (error) {
		missing = true;
		if (!gone()) console.warn('[timeline] Looking for a card picture failed', error);
	}
	if (gone() || e.settled === state) return;
	if (++e.tries >= TRIES) settle();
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
	const detail = (event as CustomEvent<{ chat_id?: string } | undefined>).detail;
	const e = detail?.chat_id ? entries.get(detail.chat_id) : undefined;
	if (!e) return;
	if (e.open || (e.running && !sent.has(e.chatId))) e.settled = null;
	ask(e);
}

let listening = false;
function listen(): void {
	if (listening) return;
	listening = true;
	for (const name of ['embedUpdated', 'chatUpdated']) chatSyncService.addEventListener(name, arrived);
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
				pointer: undefined,
				running: false,
				state: '',
				near: new Set(),
				settled: null,
				open: false,
				tries: 0,
				busy: null,
				again: false,
				owner: null,
				loaded: null
			};
			entries.set(now.chatId, e);
		}
		e.near.add(node);
		away = away.filter((id) => id !== now.chatId);
		if (e.state !== stateOf(now)) e.tries = 0;
		e.state = stateOf(now);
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
			now = next;
			if (near && !same) enter();
		},
		destroy() {
			observer.unobserve(node);
			onNear.delete(node);
			leave();
		}
	};
}
