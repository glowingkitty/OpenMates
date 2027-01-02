<!--
  ChatThread: the card's chat (prototype `.th`, picture "chat"). Real messages of the chat on
  this device, the answer streaming in live, a small line while the assistant works, the
  "done means" points (ticked only when really checked), and under the newest answer the
  message actions and the existing follow-up suggestions. Message content is drawn by the
  existing content leaf ReadOnlyMessage, so embeds, questions and markdown look as the user
  knows them. An answer with more than sentences has its own picture above its words, made from that
  answer alone; its place is there as soon as that is known. The newest one is there from the first moment, keeps its
  place on the screen while the messages load, and opens large when tapped. Until the question, the
  answer and its source have their final places only that picture is seen; then they appear together
  and nothing moves any more. The page an answer names stands below its words. Results of app skills
  are left out of the words, and so is whatever is the picture above them: a page, a mail, a table, code.
  Question and answer are bubbles with a tail (design version 13, additions 1.5 and 1.6); the picture,
  the steps, the words, the source and the actions of an answer all stand inside its bubble.
  figma-visual-proof: not-required (built from the design approved by the owner; compared with the pictures of the browser test)
-->
<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { embedStore, ReadOnlyMessage, text } from '@repo/ui';
	import { getModelDisplayName } from '@openmates/ui/src/utils/modelDisplayName';
	import Glyph from '../core/Glyph.svelte';
	import type { CardPicture, DonePoint, TimelineCard } from '../core/types';
	import { cardName, holdGlide, landed, openChatOf } from '../core/nav.svelte';
	import type { AnswerSource } from '../card/answered';
	import { hiddenBy, namesFrom, namesInArticles } from '../data/hiddenNames';
	import { chatOfWords, plainWords, showHiddenInResults } from './hiddenInResults';
	import { hiddenIn, onlyTells } from './hiddenMarks';
	import { setBarSmall } from '../input/inputState.svelte';
	import { activityLine, appName, helperChats, type HelperChat } from './activity';
	import { loadOlder, retryThread, thread, type ThreadMessage } from './thread.svelte';
	import MessageActions from './MessageActions.svelte';
	import { localAgentLinkChanges, localAgentOf, localAgentState, type LocalAgentChat } from '@openmates/ui/src/services/localAgentChat';
	import AgentLimit from './AgentLimit.svelte';
	import AgentPlace from './AgentPlace.svelte';
	import { agentLine } from './steps';
	import Permissions from './Permissions.svelte';
	import { openResultMenu } from './resultMenu.svelte';
	import { sendAgain, wasRefused } from './refused.svelte';
	import { S } from './strings';
	import { S as INPUT } from '../input/strings';
	import StepList from './StepList.svelte';
	import { fitTables } from './fitTables';
	import { hasSteps, stepsOf, type StepRow } from './stepRows';
	import AnswerPlace from './AnswerPlace.svelte';
	import { isAgentAnswer } from '../data/agentAnswer';
	import type { MadePicture } from './answerPicture';
	import { onlyWords, wordsShow } from './onlyWords';
	import ChatPicture from './ChatPicture.svelte';
	import { embedIdsOf, wordsOf, type CardResult } from '../card/result';
	import { lookOf, type EmbedLook } from './embedLook';
	import { SentPictures } from './sentPictures.svelte';
	import { askedWords, expectedAbove, expectedDrawn, linkedRefs, namesEmbed, picturesOf, shownWords, writtenEmbeds } from './words';

	let {
		card,
		glides,
		ready,
		picture,
		cardPicture,
		tint,
		beside,
		answerId,
		picturedEmbed,
		source,
		doneMeans,
		openedPicture,
		pressed,
		onAnswerPicture,
		onMessagePicture,
		onFollowUp
	}: {
		card: TimelineCard;
		/** The picture moves with the opening card; off while the result itself does. */
		glides: boolean;
		/** The picture, its answer and the source are known. */
		ready: boolean;
		/** The chat has a finished answer, so the place of its picture is there before the messages are. */
		picture: boolean;
		/** What the card shows on the timeline now, and the seed of its colour. */
		cardPicture: CardPicture | undefined;
		tint: string;
		/** The answer whose result stands next to the chat; it has no picture here. */
		beside: string | undefined;
		/** The answer the result and the source belong to; undefined until it is known. */
		answerId: string | undefined;
		/** The embed shown as the picture of that answer; it is left out of the words. */
		picturedEmbed: string | undefined;
		source: AnswerSource | undefined;
		doneMeans: DonePoint[] | undefined;
		/** The picture (a sent one by its embed, one of an answer by its message) that is open or just closes. */
		openedPicture: string | undefined;
		/** The words of a suggestion that is on its way: they stand here as the question at once, before the check is through. */
		pressed: string | undefined;
		onAnswerPicture: (answerId: string | undefined, made: MadePicture | undefined) => void;
		onMessagePicture: (picture: CardResult, url: string) => void;
		onFollowUp: (text: string) => void;
	} = $props();

	let el = $state<HTMLDivElement>();
	let lastTop = 0;
	/** Size of the chat at the last scroll, to tell the user's scrolling from a new layout. */
	let lastBox = { width: 0, height: 0, content: 0 };
	let stuckToEnd = true;
	/** What keeps its place while the chat opens: the picture of the newest answer, without one the bubble of that answer. */
	const held = (): boolean => !!box || (!!bubble && opensAtAnswer);
	const holds = (): boolean => opening && held();
	/** This close to its end, the chat counts as read to the end. */
	const END = 80;
	/** Never away from its end, wherever it is scrolled to: it needs earlier messages without being asked. */
	const tooShort = (list: HTMLElement): boolean => list.scrollHeight - list.clientHeight < END;

	/** The messages are seen. */
	let shown = $state(false);
	/** Slower than this (an embed that is not on this device yet), the words do not wait any longer. */
	const SHOW_AT_LATEST_MS = 1500;
	/** A chat that loads slower than that still gets this long to come to rest once its messages are there. */
	const REST_AT_LATEST_MS = 300;
	/** This is created at the tap, so waiting for the picture to land adds nothing to the limit. */
	const tapped = performance.now();
	let latest = 0;
	/** The answer whose picture was there first, once the messages have appeared. */
	let spot = $state.raw<{ before: string | undefined } | null>(null);
	const newestDone = $derived(thread.messages.findLast((m) => m.role === 'assistant' && !m.streaming)?.id);
	const anchor = $derived(spot ? spot.before : newestDone);

	/** A chat opens at the beginning of its newest answer. One that waits for an answer shows its newest words. */
	const opensAtAnswer = $derived(thread.messages.findLast((m) => m.role !== 'system')?.id === newestDone && !thread.typing);

	/** The picture has landed. Building the messages takes long enough to stop it on its way. */
	let arrived = $state(false);
	void landed().then(() => (arrived = true));

	/** The glide waits a moment for the messages seen first, so that they come with the picture. */
	let firstStand: () => void = () => undefined;
	let holding = $state(holdGlide(new Promise((resolve) => (firstStand = resolve)), tooLate));
	/** Only the messages that fill the screen are built first; the others follow out of sight once those are seen. */
	let begun = $state(untrack(() => holding));
	let all = $state(false);
	/** An earlier message that gets its size out of the list, unseen, and the width it will have there. */
	let sizing = $state<string>();
	let width = $state(0);
	/** How many of them: before the picture, and from the picture on. Without a picture only the last ones count. */
	let countAbove = $state(1);
	let countBelow = $state(1);
	function tooLate(): void {
		holding = false;
		// What is built already stays and is shown as soon as it rests; nothing new is built on the way.
		if (built.length === 0) begun = false;
	}

	/** Answers whose words were written while the chat is open, answers known to have nothing to show, and what others' words show. */
	const live = new Set<string>();
	let bare = $state.raw<Record<string, true>>({});
	/** Answers of an agent on the person's own computer whose picture stood here; it stays when the chat goes on. */
	const ownPictures = new Set<string>();
	const drawnOf = new Map<string, { content: string; shows: boolean }>();
	/**
	 * An answer of plain sentences has no picture: it would only say them twice. A place never opens
	 * above words someone is reading because of those words; it is there when the chat is opened again.
	 */
	function hasPlace(m: ThreadMessage): boolean {
		if (m.id === beside || bare[m.id]) return false;
		if (isAgentAnswer(m.id)) {
			// Its steps never make a picture: the place is there once the card has the one the agent wrote.
			if (m.id === newestDone && !live.has(m.id) && cardPicture?.drawn?.info) ownPictures.add(m.id);
			return ownPictures.has(m.id);
		}
		if (namesEmbed(m.content)) return true;
		if (m.streaming || live.has(m.id)) return false;
		const known = drawnOf.get(m.id);
		if (known?.content === m.content) return known.shows;
		const shows = wordsShow(wordsOf(m.content));
		drawnOf.set(m.id, { content: m.content, shows });
		return shows;
	}
	/** The messages built now: none, those seen first (around the picture, else the last ones), or all. */
	const built = $derived.by((): ThreadMessage[] => {
		if (all) return thread.messages;
		if (!begun && !arrived) return [];
		const at = thread.messages.findIndex((m) => m.id === anchor && (hasPlace(m) || opensAtAnswer));
		if (at < 0) return thread.messages.slice(-countAbove - countBelow);
		return thread.messages.slice(Math.max(0, at - countAbove), at + countBelow);
	});

	/** Upper edge of the picture in the chat; it stands inside the bubble of its answer. Without one: where it would be. */
	function pictureTop(): number {
		if (!box) return bubble && opensAtAnswer ? bubble.offsetTop + INSIDE : 0;
		const around = box.offsetParent;
		return box.offsetTop + (around instanceof HTMLElement && around !== el ? around.offsetTop : 0);
	}

	/** Where the screen is not filled yet: above the picture (without one: at the top), below it, or nowhere. */
	function missing(): 'above' | 'below' | null {
		if (!el || !end || all) return null;
		const first = thread.messages[0]?.id !== built[0]?.id;
		if (!held()) return first && el.scrollHeight - spaceAbove - spaceBelow < el.clientHeight + PADDING ? 'above' : null;
		// The picture stands `ABOVE` below the upper edge; what follows it fills the rest of the screen.
		// Exactly what is seen and nothing more: every further message makes the glide start later.
		if (first && heightAbove() < ABOVE + PADDING) return 'above';
		return !endBuilt && end.offsetTop - pictureTop() < el.clientHeight - ABOVE ? 'below' : null;
	}
	/** What stands below the newest message is drawn once that message is. */
	const endBuilt = $derived(built.at(-1)?.id === thread.messages.at(-1)?.id);

	/** What the previews in the words are, by embed. */
	let looks = $state.raw<Record<string, EmbedLook>>({});
	/** What is left out of the words because it stands above them; it stays so when a newer result comes. */
	let pictured = $state.raw<Record<string, string>>({});
	$effect.pre(() => {
		const next: Record<string, string> = {};
		for (const m of thread.messages) {
			if (m.streaming) live.add(m.id);
			if (m.role !== 'assistant' || m.streaming) continue;
			const embed = writtenEmbeds(m.content).findLast((id) => looks[id]?.look === 'visual');
			if (embed) next[m.id] = embed;
		}
		const main = answerId && picturedEmbed ? { [answerId]: picturedEmbed } : {};
		untrack(() => {
			const all = { ...next, ...pictured, ...main };
			if (Object.keys(all).some((id) => all[id] !== pictured[id])) pictured = all;
		});
	});

	/** Before the messages are read, the card tells whether there is more than words. */
	const expected = $derived(picture && (!!picturedEmbed || !onlyWords(cardPicture)));

	type Item = { id: string; message?: ThreadMessage; place?: 'first' | 'more' };
	/** An answer is one entry with its picture; the first one is there before its message, and stays the same element. */
	const items = $derived.by((): Item[] => {
		const all: Item[] = [];
		let first = false;
		for (const m of built) {
			const isFirst = m.role === 'assistant' && m.id === anchor;
			first ||= isFirst;
			const place = m.role === 'assistant' && hasPlace(m) ? (isFirst ? 'first' : 'more') : undefined;
			all.push({ id: isFirst ? 'picture' : m.id, message: m, place });
		}
		if (expected && !first && !spot) all.push({ id: 'picture', place: 'first' });
		return all;
	});
	const unknownIn = (m: ThreadMessage): boolean => writtenEmbeds(m.content).some((id) => !looks[id]);
	const unread = $derived(built.some((m) => m.role === 'assistant' && unknownIn(m)));
	/** Where the answer stands that was there first, with a picture or without; everything before it is an earlier message. */
	const firstAt = $derived(Math.max(0, items.findIndex((i) => i.id === 'picture')));
	const newestPlace = $derived(items.findLast((i) => i.place)?.id);

	const names = $derived(namesFrom(thread.messages));
	/** As text, so that a growing answer does not set the same details again with every word. */
	const hiddenText = $derived(JSON.stringify(hiddenBy(thread.messages)));
	const hiddenHere = $derived<ReturnType<typeof hiddenBy>>(JSON.parse(hiddenText));
	$effect(() => showHiddenInResults(hiddenHere));

	/** What the made picture of an answer stands for besides a page, map or chart; empty: nothing of its words. */
	let standsFor = $state.raw<Record<string, string>>({});
	/** The result that is only the picture of its answer. Until that is made, the one it will be made from. */
	function inPicture(m: ThreadMessage): string | undefined {
		if (pictured[m.id]) return undefined;
		const newest = embedIdsOf(m)[0];
		// While it is being written nobody can tell yet; it never stands in the words first to leave them again.
		if (m.streaming) return newest;
		return standsFor[m.id] ?? expectedDrawn(m.content, newest, (id) => looks[id]?.look);
	}

	/**
	 * After a reload nobody has read the results an answer links to, and the links would stay plain
	 * words. Each is looked for among the results this device keeps for the chat, and a few times
	 * more as others arrive.
	 */
	let linksFound = $state(0);
	const LOOKS = 3;
	const lookedFor = new Map<string, number>();
	$effect(() => {
		void thread.embedTick;
		const chatId = thread.chatId;
		const linked = thread.messages.filter((m) => m.role === 'assistant' && !m.streaming).flatMap((m) => linkedRefs(m.content));
		for (const ref of linked) {
			const key = `${chatId} ${ref}`;
			const looks = lookedFor.get(key) ?? 0;
			if (looks >= LOOKS || embedStore.resolveByRef(ref)) continue;
			lookedFor.set(key, looks + 1);
			embedStore.resolveByRefDeep(ref, chatId).then(
				(found) => {
					if (found) linksFound += 1;
				},
				(error: unknown) => console.warn('[timeline/chat] a linked result could not be read', error instanceof Error ? error.name : 'unknown')
			);
		}
	});

	/**
	 * The answers' words by message id; read again when an embed of this chat arrives. They keep the
	 * stand-ins: the message view writes what it gets into the browser's log, and puts the names back itself.
	 */
	const answers = $derived.by(() => {
		void thread.embedTick;
		void linksFound;
		const isHere = (ref: string): boolean => !!embedStore.resolveByRef(decodeURIComponent(ref));
		const shown: Record<string, string> = {};
		for (const m of thread.messages) {
			if (m.role !== 'assistant') continue;
			const drawn = inPicture(m);
			const waits = (id: string): boolean => id === drawn || !looks[id] || (m.streaming && looks[id].look === 'visual');
			shown[m.id] = shownWords(m.content, { pictured: pictured[m.id], waits, isHere });
		}
		return shown;
	});

	/** What really stands above an answer, once its picture is made; empty for its words. */
	let above = $state.raw<Record<string, string>>({});
	/** Pictures by message id: those a person sent, and those of an answer besides the one above it. */
	const sent = new SentPictures();
	$effect(() => {
		void thread.embedTick;
		let current = true;
		const asked = thread.messages.filter((m) => m.role === 'user').map((m) => m.content);
		untrack(() => sent.look(asked, thread.chatId ?? undefined, () => current));
		return () => (current = false);
	});
	const pictures = $derived.by(() => {
		const found: Record<string, string[]> = {};
		for (const m of thread.messages) {
			if (m.role === 'user') {
				found[m.id] = sent.of(m.content).pictures;
				continue;
			}
			const ids = picturesOf(m.content);
			const taken = m.role === 'assistant' && m.id !== beside ? (above[m.id] ?? expectedAbove(m.content, pictured[m.id])) : undefined;
			found[m.id] = ids.filter((id) => id !== taken);
		}
		return found;
	});

	function onMade(answer: string, { from, leaves, missing }: MadePicture): void {
		if (above[answer] !== (from ?? '')) above = { ...above, [answer]: from ?? '' };
		if (!missing && standsFor[answer] !== (leaves ?? '')) standsFor = { ...standsFor, [answer]: leaves ?? '' };
	}
	const onBare = (answer: string): void => void (bare = { ...bare, [answer]: true });

	/** Something of the message stands in its bubble, besides the picture. The app's own notes in a chat (system) are no answers. */
	const speaks = (m: ThreadMessage): boolean => m.role === 'assistant' && (!!answers[m.id] || !m.streaming || m.thinking || showsSteps(m));

	/** Room above the picture for a question of two lines. */
	const ABOVE = 112;
	/** The chat's own upper padding (`.th`). */
	const PADDING = 8;
	/** The upper padding of the answer's bubble, in which the picture stands (`.bubble-answer`). */
	const INSIDE = 14;
	const SIDE = 18;
	let box = $state<HTMLElement>();
	/** The bubble of the answer that was there first. */
	let bubble = $state<HTMLElement>();
	function firstBubble(node: HTMLElement, first: boolean): { update: (first: boolean) => void; destroy: () => void } {
		const update = (now: boolean): void => {
			if (now) bubble = node;
			else if (bubble === node) bubble = undefined;
		};
		update(first);
		return { update, destroy: () => update(false) };
	}
	let end = $state<HTMLElement>();
	/**
	 * While the chat opens, the earlier messages stand on the lower edge of a room of a set height and
	 * grow upwards out of it. So nothing below moves when one of them changes its size, not even in the
	 * frame before the chat hears of it.
	 */
	let earlier = $state<HTMLElement>();
	let room = $state(0);
	/** How much taller they are than their room as drawn now. */
	const outgrown = (): number => (earlier && holds() ? earlier.offsetHeight - (earlier.parentElement?.offsetHeight ?? 0) : 0);
	/** What stands above the picture, without the spacer. */
	const heightAbove = (): number => (held() ? pictureTop() - gapAbove() + outgrown() : 0);
	/** Until the user scrolls or something new is said, the picture keeps its place on the screen. */
	let opening = $state(true);
	let placedAt = 0;
	// There from the first frame when a picture opens; measured again as soon as something stands above it.
	let spaceAbove = $state(untrack(() => (expected ? ABOVE - PADDING - INSIDE : 0)));
	let spaceBelow = $state(0);

	/** As drawn now: `spaceAbove` may already hold the next value. */
	const gapAbove = (): number => (el?.firstElementChild as HTMLElement | null)?.offsetHeight ?? 0;

	/** Puts the picture where it was in the first moment, whatever has arrived above or below it. */
	function place(): void {
		if (!el || !held() || !end) return;
		const gap = gapAbove() - outgrown();
		const top = heightAbove();
		room = earlier?.offsetHeight ?? 0;
		spaceAbove = Math.max(0, ABOVE - top);
		const target = Math.max(0, top - ABOVE);
		spaceBelow = Math.max(0, target + el.clientHeight - (end.offsetTop - gap) - spaceAbove);
		void tick().then(() => {
			if (!el || !opening) return;
			el.scrollTop = target;
			placedAt = el.scrollTop;
			remember(placedAt);
		});
	}

	const newestQuestion = $derived(thread.messages.at(-1)?.role === 'user' ? thread.messages.at(-1) : undefined);
	const newestAnswer = $derived(thread.messages.findLast((m) => m.role === 'assistant'));
	const busy = $derived(thread.typing || thread.messages.some((m) => m.streaming));
	/** A question was sent and nothing has come back yet: what belongs to the answer before it is over. */
	const asking = $derived(thread.messages.at(-1)?.role === 'user');
	/** The program on the person's own computer that answers this chat. */
	let agent = $state.raw<LocalAgentChat | null>(null);
	$effect(() => {
		const id = thread.chatId;
		void thread.messages.length; // The chat may still have been on its way.
		void $localAgentLinkChanges;
		if (!id) {
			agent = null;
			return;
		}
		let current = true;
		localAgentOf(id).then(
			(found) => current && (agent = found),
			(error: unknown) => console.error('[timeline/chat] reading what answers the chat failed', error)
		);
		return () => (current = false);
	});
	const agentWaits = $derived(agent ? localAgentState(thread.chatId ?? '') : null);
	const spoken = $derived(thread.messages.findLast((m) => m.role !== 'system'));
	/** The pressed suggestion stands here only until its own question does. */
	const checking = $derived(!!pressed && !busy && !asking);

	/** What was done for each answer, by message id. */
	let lines = $state<Record<string, string>>({});
	/** The same step by step, also while the answer is still being worked on. */
	let steps = $state.raw<Record<string, StepRow[]>>({});
	const showsSteps = (m: ThreadMessage): boolean => (steps[m.id] ? steps[m.id].length > 0 : hasSteps(m));
	/** Changes when an answer names another step or ends, not with every word. */
	const stepsKey = $derived(
		thread.messages
			.filter((m) => m.role === 'assistant')
			.map((m) => `${m.id}:${m.streaming}:${m.thinking}:${m.content.split('embed_id').length}`)
			.join()
	);
	$effect(() => {
		void stepsKey;
		void thread.embedTick;
		const translate = $text;
		const t = (key: string, values?: Record<string, string | number>): string => translate(key, values ? { values } : undefined);
		const told = untrack(() => thread.messages.filter((m) => m.role === 'assistant'));
		let current = true;
		for (const m of told) {
			stepsOf(m, (app) => appName(app, t)).then(
				({ rows, known }) => {
					if (!current) return;
					const line = agentLine(rows) ?? activityLine([...new Set(rows.map((r) => r.app))], m.thinking && !m.streaming, t);
					if (line || known) lines[m.id] = line ?? '';
					if (rows.length > 0 || known) steps = { ...steps, [m.id]: rows };
				},
				(error: unknown) => console.error('[timeline/chat] reading the steps failed', error)
			);
		}
		return () => (current = false);
	});

	$effect(() => {
		void stepsKey;
		void thread.embedTick;
		const chatId = thread.chatId;
		if (!chatId) return;
		const reading = new AbortController();
		const open = untrack(() =>
			thread.messages
				.filter((m) => m.role === 'assistant')
				.flatMap((m) => writtenEmbeds(m.content).map((id) => ({ id, finished: !m.streaming })))
				.filter(({ id }) => !looks[id]?.final)
				.reverse()
		);
		for (const { id, finished } of open) {
			lookOf(id, chatId, finished, reading.signal).then(
				(look) => {
					if (look && !reading.signal.aborted) looks = { ...looks, [id]: look };
				},
				(error: unknown) => {
					console.error('[timeline/chat] reading what an answer contains failed', error);
					if (!reading.signal.aborted) looks = { ...looks, [id]: { look: 'plain', final: false } };
				}
			);
		}
		return () => reading.abort();
	});

	let helpers = $state<HelperChat[]>([]);
	let showHelpers = $state(false);
	$effect(() => {
		const id = thread.chatId;
		void busy;
		if (!id) {
			helpers = [];
			return;
		}
		let current = true;
		helperChats(id).then(
			(list) => {
				if (!current) return;
				// They come after the words and stand below them; the words stay where they are.
				if (list.length > 0 && shown && !busy) stuckToEnd = false;
				helpers = list;
			},
			(error: unknown) => console.error('[timeline/chat] reading the helper chats failed', error)
		);
		return () => (current = false);
	});

	/** Something unfolds by a tap: what is above it stays, the end is not followed. */
	function letGo(): void {
		opening = false;
		stuckToEnd = false;
	}

	/** Earlier messages go above the shown ones, which stay where they are. */
	let firstShown: string | undefined;
	$effect.pre(() => {
		const first = built[0]?.id;
		const grewAbove = !!firstShown && first !== firstShown && built.some((m) => m.id === firstShown);
		firstShown = first;
		if (!el || !grewAbove || stuckToEnd || holds()) return;
		const list = el;
		const fromEnd = list.scrollHeight - list.scrollTop;
		// The browser's own correction would move the words a second time.
		list.style.overflowAnchor = 'none';
		void tick().then(() => {
			list.scrollTop = list.scrollHeight - fromEnd;
			requestAnimationFrame(() => (list.style.overflowAnchor = ''));
		});
	});

	// A chat hardly taller than the screen cannot be scrolled away from its end, and at the very top there is no further
	// scrolling: earlier messages then come by themselves.
	$effect(() => {
		void thread.messages.length;
		void thread.hasOlder;
		void built.length;
		void shown;
		void readOn();
	});

	let reading = false;
	/** Reads earlier messages, once the picture has landed, until the chat can be scrolled and the reader is no longer near its top. */
	async function readOn(): Promise<void> {
		if (reading || !arrived) return;
		reading = true;
		try {
			while (el && thread.hasOlder && built.length === thread.messages.length && (tooShort(el) || (shown && !holds() && !stuckToEnd && el.scrollTop < 200))) {
				if (!(await loadOlder())) return;
				await tick();
			}
		} finally {
			reading = false;
		}
	}

	function onScroll(): void {
		if (!el) return;
		const top = el.scrollTop;
		// Nothing can be read yet, so this is the chat's own placing.
		if (!shown) return remember(top);
		// Only the user scrolling up lets go of the end. Words or pictures growing below do not,
		// and neither does a new window size, where the browser itself moves the position up.
		const atEnd = el.scrollHeight - top - el.clientHeight < END;
		const reflowed =
			el.clientWidth !== lastBox.width ||
			el.clientHeight !== lastBox.height ||
			el.scrollHeight < lastBox.content;
		if (holds()) {
			// Its own placing is no scrolling.
			if (reflowed || Math.abs(top - placedAt) < 2) return remember(top);
			// From here on the user's own place counts: the end is followed only when it was reached.
			opening = false;
			stuckToEnd = atEnd;
		}
		if (!reflowed && Math.abs(top - lastTop) > 6) setBarSmall(top > lastTop && top > 40);
		if (atEnd) stuckToEnd = true;
		else if (top < lastTop && !reflowed) {
			stuckToEnd = false;
			opening = false;
		}
		// It looks for itself whether the reader is near the top. The way there may have been noted
		// already by `settle`, because messages grow while they come into view.
		void readOn();
		remember(top);
	}

	function remember(top: number): void {
		lastTop = top;
		if (el) lastBox = { width: el.clientWidth, height: el.clientHeight, content: el.scrollHeight };
	}

	/** The picture stays in place while the chat opens; afterwards the newest words stay in view. */
	function settle(): void {
		if (holds()) place();
		else if (el) {
			if (stuckToEnd) el.scrollTop = el.scrollHeight;
			// The new size is known now, so the next scrolling is the user's own.
			remember(el.scrollTop);
		}
	}

	// Shows the messages once they are all there and their size has come to rest.
	$effect(() => {
		if (shown || !thread.loaded || !(arrived || begun)) return;
		const known = ready && !unread;
		latest ||= Math.max(tapped + SHOW_AT_LATEST_MS, performance.now() + REST_AT_LATEST_MS);
		const moving = busy;
		let size = -1;
		let rests = 0;
		const look = (): void => {
			if (!el) return;
			const where = performance.now() < latest ? missing() : null;
			if (where) {
				// On the way nothing is built; this starts again when the picture has landed.
				if (!holding && !arrived) return;
				if (where === 'above') countAbove += 1;
				else countBelow += 1;
				size = -1;
				return next();
			}
			const now = el.scrollHeight + outgrown();
			rests = now === size ? rests + 1 : 0;
			size = now;
			// Earlier messages of a chat shorter than the screen come above the shown ones.
			const filled = held() || !thread.hasOlder || !tooShort(el);
			if ((known && filled && (moving || rests >= 2)) || performance.now() >= latest) show();
			else next();
		};
		let frame = 0;
		let timer: ReturnType<typeof setTimeout> | undefined;
		// No frame is drawn while the glide waits, so the size is read again without one.
		const next = (): void => {
			if (holding) timer = setTimeout(look, 0);
			else frame = requestAnimationFrame(look);
		};
		next();
		return () => {
			clearTimeout(timer);
			cancelAnimationFrame(frame);
		};
	});

	/** Earlier messages within this distance above the view build their words at once; those further up wait until they come near. */
	const NEAR = 600;
	/** An earlier message is waited for this long to reach its size. */
	const SIZE_AT_LATEST_MS = 600;
	const frame = (): Promise<number> => new Promise((resolve) => requestAnimationFrame(resolve));

	/** Changes the list above what is seen; that keeps its place in the very same frame. */
	async function insertAbove(change: () => void): Promise<void> {
		if (!el) return change();
		const fromEnd = el.scrollHeight - el.scrollTop;
		change();
		await tick();
		if (!el) return;
		if (holds() || stuckToEnd) settle();
		else {
			el.scrollTop = el.scrollHeight - fromEnd;
			remember(el.scrollTop);
		}
	}

	/**
	 * The others, once the first ones have been drawn. A message still grows while it is built, and
	 * when something inside it measures itself, the chat learns of that only a frame later: what is
	 * seen would jump for that frame. So the near ones get their size out of the list, one by one.
	 */
	async function addOthers(live: () => boolean): Promise<void> {
		await frame();
		while (live() && el && !busy) {
			const at = thread.messages.findIndex((m) => m.id === built[0]?.id);
			const hidden = held() ? heightAbove() - ABOVE : el.scrollTop;
			if (at <= 0 || hidden >= NEAR) break;
			width = el.clientWidth - 2 * SIDE;
			const next = thread.messages[at - 1];
			sizing = next.id;
			countAbove += 1;
			const until = performance.now() + SIZE_AT_LATEST_MS;
			let size = -1;
			for (let rests = 0; rests < 3 && live() && performance.now() < until; ) {
				await frame();
				const now = el?.querySelector<HTMLElement>('.sizing')?.offsetHeight ?? 0;
				// What a preview in its words is decides whether it stands there.
				rests = now === size && !(next.role === 'assistant' && unknownIn(next)) ? rests + 1 : 0;
				size = now;
			}
			await insertAbove(() => (sizing = undefined));
		}
		if (live()) await insertAbove(() => (all = true));
	}
	$effect(() => {
		if (all || !shown || !arrived) return;
		let current = true;
		untrack(() => void addOthers(() => current));
		return () => (current = false);
	});

	function show(): void {
		spot = { before: newestDone };
		// Without an answer there is nothing to hold in place.
		if (!held()) opening = false;
		shown = true;
		if (!holding) return;
		holding = false;
		// The browser reports sizes only with the next frame; the glide needs the final places now.
		settle();
		void tick().then(tick).then(firstStand);
	}

	// A question that is sent or answered now: the chat follows the newest words.
	let known = 0;
	$effect(() => {
		const last = thread.messages.at(-1);
		const later = known > 0 && thread.messages.length > known && last?.role === 'user';
		if (thread.loaded) known = thread.messages.length;
		if (!busy && !later) return;
		if (untrack(() => opening)) stuckToEnd = true;
		opening = false;
	});

	// A pressed suggestion is the person's own next question: it comes into view at once, wherever the chat stood.
	$effect(() => {
		if (!checking) return;
		opening = false;
		stuckToEnd = true;
	});

	// The field opening below makes the chat shorter, a loading picture makes a message taller.
	$effect(() => {
		void items.length;
		void busy;
		if (!el) return;
		const sizes = new ResizeObserver(settle);
		sizes.observe(el);
		for (const child of el.children) if (!child.classList.contains('gap')) sizes.observe(child);
		if (earlier) sizes.observe(earlier);
		return () => sizes.disconnect();
	});

	// The same when words arrive, unless the user scrolled up.
	$effect(() => {
		void items.length;
		void checking;
		void thread.messages.some((m) => wasRefused(m.id));
		void thread.messages.at(-1)?.content;
		queueMicrotask(settle);
	});
</script>

<div class="th" class:waits={!shown} bind:this={el} onscroll={onScroll} data-testid="tl-chat-thread">
	<div class="gap" style:height="{spaceAbove}px" aria-hidden="true"></div>
	{#if thread.error}
		<div class="err" role="alert" data-testid="tl-chat-error">
			<span>{S.loadFailed}</span>
			<button onclick={retryThread} data-testid="tl-chat-retry">{S.retry}</button>
		</div>
	{:else if thread.fetching && !newestPlace}
		<p class="sk ld" role="status" data-testid="tl-chat-loading">{S.loading}</p>
	{:else if thread.loaded && thread.messages.length === 0 && !($agentWaits && $agentWaits.waiting.length > 0)}
		<p class="sk" data-testid="tl-chat-empty">{S.empty}</p>
	{/if}

	{#snippet messagePictures(m: ThreadMessage)}
		{#each pictures[m.id] ?? [] as embedId (embedId)}
			<ChatPicture
				{embedId}
				chatId={thread.chatId ?? undefined}
				tick={thread.embedTick}
				glideName={glides && openedPicture === embedId ? cardName(card.id, 'open') : undefined}
				onOpen={onMessagePicture}
			/>
		{/each}
	{/snippet}

	<!-- Its room is there from the start, so that it pushes nothing down later. -->
	{#snippet stepsLine(m: ThreadMessage)}
		{#if showsSteps(m)}
			<div class="steps" data-testid="tl-msg-steps">
				{#if steps[m.id]}<StepList steps={steps[m.id]} line={lines[m.id] ?? ''} chatId={thread.chatId ?? ''} live={m.streaming && !answers[m.id]} onToggle={letGo} />{/if}
			</div>
		{:else if m.thinking}
			<p class="sk thought" data-testid="tl-msg-steps">{lines[m.id] ?? ''}</p>
		{/if}
	{/snippet}

	{#snippet answerPlace(id: string, m: ThreadMessage | undefined, first: boolean)}
		{@const key = m?.id ?? newestDone}
		{@const glide = glides && (openedPicture ? openedPicture === key : id === newestPlace) ? cardName(card.id, 'open') : undefined}
		{@const shared = { card, message: m, newest: id === newestPlace, cardPicture, tint, pictured: m && pictured[m.id], waiting: !!m && unknownIn(m), names, tick: thread.embedTick, glideName: glide, onOpen: (made: MadePicture | undefined) => onAnswerPicture(m?.id, made), onMade, onBare }}
		{#if first}<AnswerPlace {...shared} base bind:el={box} />{:else}<AnswerPlace {...shared} base={false} />{/if}
	{/snippet}

	{#snippet row({ id, message: m, place: isPlace }: Item)}
		{#if m?.role === 'user'}
			{@const said = askedWords(sent.of(m.content).words)}
			{@const hidden = hiddenIn(m, namesFrom([m])(said))}
			<div class="bubble-me" class:sizing={m.id === sizing} style:--w="{width}px" class:shows={pictures[m.id]?.length > 0} data-testid="tl-msg-user" use:onlyTells>
				{@render messagePictures(m)}
				{#if said}<ReadOnlyMessage content={namesInArticles(said, namesFrom([m]))} role="user" chatId={chatOfWords(said, hidden, thread.chatId)} piiMappings={hidden} piiRevealed selectable on:message-embed-click={(e) => openResultMenu(e.detail, m.id)} />{/if}
			</div>
			{#if wasRefused(m.id)}
				<p class="refused" role="alert"><button type="button" onclick={() => void sendAgain(m.id)} data-testid="tl-msg-refused">{S.refused}</button></p>
			{/if}
		{:else if isPlace || (m && speaks(m))}
			<div class="bubble-answer" class:first={isPlace === 'first'} class:sizing={!!m && m.id === sizing} style:--w="{width}px" data-testid="tl-answer-bubble" use:firstBubble={id === 'picture'}>
				{#if isPlace}{@render answerPlace(id, m, isPlace === 'first')}{/if}
				{#if m && speaks(m)}
					<div class="said">
						{@render stepsLine(m)}
						{#if answers[m.id]}
							<div class="ai" use:fitTables use:plainWords use:onlyTells data-testid="tl-msg-assistant" data-streaming={m.streaming}>
								<ReadOnlyMessage
									content={answers[m.id]}
									role="assistant"
									chatId={chatOfWords(answers[m.id], hiddenHere, thread.chatId)}
									piiMappings={hiddenHere}
									piiRevealed
									isStreaming={m.streaming}
									_embedUpdateTimestamp={thread.embedTick}
									selectable
									on:message-embed-click={(e) => openResultMenu(e.detail, m.id)}
								/>
							</div>
						{/if}
						{#if !m.streaming && pictures[m.id]?.length > 0}<div class="more">{@render messagePictures(m)}</div>{/if}
						{#if source && m.id === answerId}
							<a class="src" href={source.url} target="_blank" rel="noopener noreferrer" data-testid="tl-source">
								<Glyph name="gl" size={16} width={2} />{source.name}
							</a>
						{/if}
						{#if agent && thread.chatId && m.id === spoken?.id && !m.streaming}<AgentLimit chatId={thread.chatId} chat={agent} />{/if}
						{#if m.model && !m.streaming}<p class="sk by" data-testid="tl-msg-model">{getModelDisplayName(m.model)}</p>{/if}
						{#if m.id === newestAnswer?.id && !busy && !asking}<MessageActions message={m} />{/if}
					</div>
				{/if}
			</div>
		{/if}
	{/snippet}

	{#if firstAt > 0}
		<div class="room" style:height={opening && held() ? `${room}px` : undefined}>
			<div class="earlier" bind:this={earlier}>
				{#each items.slice(0, firstAt) as item (item.id)}{@render row(item)}{/each}
			</div>
		</div>
	{/if}
	{#each items.slice(firstAt) as item (item.id)}{@render row(item)}{/each}

	{#if checking}
		<div class="bubble-me" data-testid="tl-msg-pressed">
			<ReadOnlyMessage content={pressed ?? ''} role="user" chatId="" />
		</div>
	{/if}

	{#if endBuilt}
		<Permissions />
		{#if thread.chatId && agent}
			<AgentPlace chatId={thread.chatId} chat={agent} answered={spoken?.role === 'assistant'}>
				{#snippet mine(words)}
					<div class="bubble-me" data-testid="tl-msg-waiting"><ReadOnlyMessage content={words} role="user" chatId="" /></div>
				{/snippet}
				{#snippet answer(content)}
					<div class="bubble-answer" data-testid="tl-agent-bubble">{@render content()}</div>
				{/snippet}
			</AgentPlace>
		{/if}
		{#if busy && !(newestQuestion && wasRefused(newestQuestion.id))}
			<p class="sk wk" data-testid="tl-chat-working">{S.working}<span class="dots" aria-hidden="true"><i></i><i></i><i></i></span></p>
		{:else if checking}
			<p class="sk wk" role="status" data-testid="tl-chat-checking">{INPUT.checking}<span class="dots" aria-hidden="true"><i></i><i></i><i></i></span></p>
		{/if}

		{#if doneMeans && doneMeans.length > 0}
			<b class="dml">{S.doneMeans}</b>
			<div class="dm" data-testid="tl-done-means">
				{#each doneMeans as p (p.text)}
					<div>
						{#if p.checked}
							<span class="tick"><Glyph name="ck" size={13} width={3.2} /></span>
						{:else}
							<span class="op"></span>
						{/if}
						{p.text}
					</div>
				{/each}
			</div>
		{/if}

		{#if helpers.length > 0}
			<button class="sk hl" aria-expanded={showHelpers} data-testid="tl-helpers" onclick={() => (showHelpers = !showHelpers)}>
				{helpers.length === 1 ? S.helper : S.helpers(helpers.length)}
			</button>
			{#if showHelpers}
				<div class="fu">
					{#each helpers as h (h.id)}
						<button data-testid="tl-helper" onclick={() => openChatOf(h.id)}>{h.title || S.helperUntitled}</button>
					{/each}
				</div>
			{/if}
		{/if}

		{#if !busy && !asking && !checking && thread.followUps.length > 0}
			<div class="fu" data-testid="tl-follow-ups">
				{#each thread.followUps as f (f)}
					<button data-testid="tl-follow-up" onclick={() => onFollowUp(f)}>{f}</button>
				{/each}
			</div>
		{/if}
	{/if}
	<div class="gap" bind:this={end} style:height="{spaceBelow}px" aria-hidden="true"></div>
</div>

<style>
	.th {
		/* The app sets its paragraphs heavier; here words have the normal weight. */
		--font-weight-p: 400;
		flex: 1;
		overflow-y: auto;
		padding: 8px 18px 18px;
		display: flex;
		flex-direction: column;
		gap: 14px;
		/* a bubble of 760px (tables and code) with the room beside it */
		max-width: 818px;
		width: 100%;
		margin: 0 auto;
		box-sizing: border-box;
		scrollbar-width: none;
		overflow-anchor: none;
		position: relative;
	}
	/* Laid out already, so that their places are final when they are seen. */
	.waits > :global(:not(.first, .gap, .err, .ld)),
	.waits > .first::before,
	.waits > .first > :global(:not(.anchor)) {
		visibility: hidden;
		opacity: 0;
	}
	.waits > .first {
		background: transparent;
		box-shadow: none;
	}
	.th:not(.waits) > :global(*),
	.th:not(.waits) > .first::before,
	.th:not(.waits) > .first > :global(:not(.anchor)) {
		transition: opacity 0.16s ease-out;
	}
	.th:not(.waits) > .first {
		transition:
			background-color 0.16s ease-out,
			box-shadow 0.16s ease-out;
	}
	.room {
		flex: none;
		display: flex;
		flex-direction: column;
		justify-content: flex-end;
	}
	.earlier {
		flex: none;
		display: flex;
		flex-direction: column;
		gap: 14px;
	}
	/* The two spacers are not rows of the chat: they take no gap of their own. */
	.gap {
		flex: none;
	}
	.gap:first-child {
		margin-bottom: -14px;
	}
	.gap:last-child {
		margin-top: -14px;
	}
	.bubble-answer {
		position: relative;
		background: var(--card);
		border-radius: 22px;
		padding: 14px 14px 10px;
		margin: 0 14px 0 8px;
		max-width: 660px;
		box-shadow: var(--bub-sh);
		display: flex;
		flex-direction: column;
		gap: 12px;
		flex: none;
	}
	/* Tables and code have more room; the picture fills it at the height it had, so nothing below it moves. */
	.bubble-answer:has(.ai :global(:is(table, pre))) {
		max-width: 760px;
	}
	.bubble-answer > :global(.place) {
		max-height: calc(632px / 1.62);
	}
	/* The drawn tail as a shape, so that it has the colour of its bubble in every look. */
	.bubble-answer::before,
	.bubble-me::after {
		content: '';
		position: absolute;
		bottom: 0;
		width: 26px;
		height: 22px;
		background: inherit;
		mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 26 22'%3E%3Cpath d='M0 0h18c0 10 2 17 8 21.500q-2 .5-5 .5H0z'/%3E%3C/svg%3E") no-repeat;
		pointer-events: none;
	}
	.bubble-answer::before {
		left: -8px;
		transform: scaleX(-1);
	}
	.bubble-me::after {
		right: -8px;
	}
	.said {
		position: relative;
		display: flex;
		flex-direction: column;
		gap: 12px;
	}
	.src {
		align-self: flex-start;
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-height: 44px;
		margin: -10px 0;
		color: var(--src);
		font-size: 14.5px;
		font-weight: 500;
		text-decoration: none;
	}
	.bubble-me {
		position: relative;
		align-self: flex-end;
		background: var(--me);
		color: var(--ink);
		border-radius: 22px;
		padding: 13px 17px;
		max-width: min(92%, 560px);
		font-size: 16.5px;
		line-height: 1.5;
		text-align: left;
		font-weight: 400;
	}
	/* A word hidden from the AI is plain in an answer; in an e-mail of it the press goes to the e-mail (see plainWords). */
	.ai :global(.read-only-message .pii-restored.pii-revealed) {
		background: none;
		color: inherit;
		font-weight: inherit;
		padding: 0;
		cursor: inherit;
	}
	.ai :global(button.sensitive-text) {
		color: inherit;
		font-weight: inherit;
		pointer-events: none;
	}
	/* A private detail the AI did not get: marked as in the text field (values as drawn), nothing to press. */
	.bubble-me :global(.read-only-message .pii-restored.pii-revealed) {
		background: #ffe9a6;
		color: #2b2410;
		font-weight: inherit;
		border-radius: 7px;
		padding: 1px 6px 2px;
		-webkit-box-decoration-break: clone;
		box-decoration-break: clone;
		cursor: inherit;
	}
	.bubble-me :global(p) {
		font-size: inherit;
		line-height: inherit;
	}
	/* As wide as its picture; the words stand close below it. */
	.shows {
		box-sizing: border-box;
		width: min(80%, 340px);
		padding: 12px;
		display: flex;
		flex-direction: column;
		gap: 10px;
	}
	.more {
		display: flex;
		flex-direction: column;
		gap: 10px;
	}
	/* An earlier message that only gets its size: outside the list, as wide as it will be there. */
	.sizing {
		position: fixed;
		top: 0;
		left: 0;
		visibility: hidden;
		pointer-events: none;
	}
	.bubble-answer.sizing {
		width: calc(var(--w) - 22px);
	}
	.bubble-me.sizing {
		max-width: min(calc(var(--w) * 0.92), 560px);
	}
	.shows.sizing {
		width: min(calc(var(--w) * 0.8), 340px);
	}
	.bubble-me.sizing:has(:global(.unified-embed-preview)) {
		max-width: var(--w);
	}
	/* The app keeps two lines free in every text area; a question of one line needs one. */
	.bubble-me :global(.ProseMirror) {
		min-height: 0;
	}
	/* Embed previews have a fixed width of 300px, wider than 80% of a phone. */
	.bubble-me:has(:global(.unified-embed-preview)) {
		max-width: 100%;
		box-sizing: border-box;
	}
	.ai {
		color: var(--ink);
		font-size: 17px;
		line-height: 1.5;
		overflow-wrap: break-word;
	}
	.ai :global(pre) {
		max-width: 100%;
		box-sizing: border-box;
		overflow-x: auto;
	}
	/* A table fits its bubble: fitTables takes the first of these steps that is narrow enough. */
	.ai :global(table) {
		display: block;
		width: fit-content;
		max-width: 100%;
		overflow-x: hidden;
	}
	.ai:global([data-tables='small-cells']) :global(:is(th, td)) {
		padding: 7px 6px;
	}
	.ai:global(:is([data-tables='small-words'], [data-tables='break'])) :global(:is(th, td)) {
		padding: 6px 5px;
		font-size: 13px;
		line-height: 1.35;
	}
	.ai:global([data-tables='break']) :global(:is(th, td)) {
		overflow-wrap: anywhere;
		hyphens: auto;
	}
	.ai :global(p) {
		margin: 0;
		font-size: inherit;
		line-height: inherit;
	}
	.sk {
		color: var(--mut);
		font-size: 14px;
		margin: 0;
	}
	.by {
		font-size: 13px;
		overflow-wrap: anywhere;
	}
	.steps {
		min-height: 40px;
	}
	.thought {
		min-height: 20px;
		min-height: 1lh;
	}
	/* The same line as above the field when a message could not be sent. */
	.refused {
		align-self: flex-end;
		margin: 0;
		font-size: 14.5px;
		font-weight: 600;
		color: var(--askt);
	}
	.refused button {
		min-height: 44px;
		margin: -8px 0;
		padding: 0;
		border: 0;
		background: none;
		font: inherit;
		color: inherit;
		text-align: right;
	}
	.wk {
		display: flex;
		align-items: center;
		gap: 9px;
	}
	.dots {
		display: inline-flex;
		gap: 3px;
	}
	.dots i {
		width: 5px;
		height: 5px;
		border-radius: 50%;
		background: var(--main-a);
		animation: dot 1.2s infinite;
	}
	.dots i:nth-child(2) {
		animation-delay: 0.18s;
	}
	.dots i:nth-child(3) {
		animation-delay: 0.36s;
	}
	@keyframes dot {
		0%,
		60%,
		100% {
			transform: none;
			opacity: 0.45;
		}
		30% {
			transform: translateY(-4px);
			opacity: 1;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.dots i {
			animation: none;
		}
		.th:not(.waits) > :global(*),
		.th:not(.waits) > .first::before,
		.th:not(.waits) > .first > :global(:not(.anchor)) {
			transition: none;
		}
	}
	.hl {
		align-self: flex-start;
		min-height: 44px;
		margin: -10px 0;
	}
	.err {
		color: var(--askt);
		background: var(--ask);
		border-radius: 16px;
		padding: 6px 6px 6px 16px;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
	}
	.err button {
		color: inherit;
		font-weight: 600;
		min-height: 44px;
		padding: 0 12px;
	}
	.dml {
		font-weight: 600;
		margin-bottom: -6px;
	}
	.dm {
		display: grid;
		gap: 10px;
		background: var(--card);
		border-radius: 20px;
		padding: 15px 18px;
		box-shadow: inset 0 0 0 1px var(--line);
	}
	.dm div {
		display: flex;
		gap: 10px;
		align-items: center;
	}
	.tick {
		width: 20px;
		height: 20px;
		border-radius: 50%;
		background: var(--okb);
		color: var(--ok);
		display: grid;
		place-items: center;
		flex: none;
	}
	.op {
		width: 20px;
		height: 20px;
		border-radius: 50%;
		border: 2px solid var(--mut);
		box-sizing: border-box;
		flex: none;
	}
	.fu {
		display: flex;
		gap: 8px;
		flex-wrap: wrap;
	}
	.fu button {
		background: var(--btn);
		color: var(--bi);
		border-radius: 16px;
		padding: 0 15px;
		min-height: 44px;
		font-size: 15px;
		font-weight: 500;
		text-align: left;
	}
	:global(.split) .th {
		border-right: 1px solid var(--line);
		max-width: none;
	}
</style>
