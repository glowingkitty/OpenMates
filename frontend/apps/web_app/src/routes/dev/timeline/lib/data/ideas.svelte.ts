/**
 * The ideas to ask of "For you": the app's existing new chat suggestions, read only. A tap on one
 * sends its question as a new chat through the normal send with all its checks; the idea leaves
 * once the question went out, and the next one takes its place. Which ones are shown, and how, is
 * decided in `ideasToAsk.ts`.
 */
import { innerWidth } from 'svelte/reactivity/window';
import { chatSyncService, text } from '@repo/ui';
import {
	buildDefaultStartScreenSuggestions,
	loadStoredStartScreenSuggestions,
	type StartScreenSuggestion
} from '@openmates/ui/src/services/startScreenSuggestions';
import { incognitoMode } from '@openmates/ui/src/stores/incognitoModeStore';
import { clearClickedSuggestion, setClickedSuggestion } from '@openmates/ui/src/stores/suggestionTracker';
import { nav } from '../core/nav.svelte';
import type { TimelineCard } from '../core/types';
import { readAsked, writeAsked } from './askedIdeas';
import { ASK_KEY, ROOM, askable, cellWidth, fitsTwoLines, ideaCard, type Widths } from './ideasToAsk';

/** Size of the words on a card (IdeaCard.svelte). */
const SIZE = '14.5px';

/** Widths of words as the card draws them; a width of 0 while the page has no canvas yet. */
function widthsIn(family: string): Widths {
	const pen = document.createElement('canvas').getContext('2d');
	const measure = (weight: number) => (words: string): number => {
		if (!pen) return 0;
		pen.font = `${weight} ${SIZE} ${family}`;
		return pen.measureText(words).width;
	};
	return { question: measure(500), label: measure(700) };
}

class Ideas {
	ready = $state(false);
	error = $state<string | null>(null);
	own = $state.raw<StartScreenSuggestion[]>([]);
	general = $state.raw<StartScreenSuggestion[]>([]);
	label = $state('');
	asked = $state.raw<ReadonlySet<string>>(new Set());
	/** Ideas whose question is on its way. */
	sending = $state.raw<ReadonlySet<string>>(new Set());
	widths = $state.raw<Widths | null>(null);
	/** All ideas that can be shown at this size, in order. */
	cards: TimelineCard[] = $derived.by(() => {
		const { widths, label } = this;
		if (!this.ready || !widths) return [];
		const cell = cellWidth(innerWidth.current ?? 0, nav.device);
		return askable(this.own, this.general, this.asked, (question) => fitsTwoLines(label, question, cell, widths)).map(ideaCard);
	});
	room = $derived(ROOM[nav.device]);
}
export const ideas = new Ideas();

function reason(what: string, error: unknown): string {
	console.error(`[timeline ideas] ${what}`, error);
	return `${what.replace(/ could not be loaded$/, '')} can't be loaded right now.`;
}

async function loadOwn(): Promise<void> {
	try {
		ideas.own = await loadStoredStartScreenSuggestions();
		ideas.error = null;
	} catch (error) {
		// The general ideas still stand there.
		ideas.error = reason('Your own ideas could not be loaded', error);
	}
}

async function loadAsked(): Promise<void> {
	try {
		ideas.asked = new Set([...(await readAsked()), ...ideas.asked]);
	} catch (error) {
		// Only means that an idea asked before can be offered once more.
		console.warn('[timeline ideas] The list of asked ideas could not be read', error);
	}
}

/**
 * The font of the page, once both weights of a card are there. `document.fonts.ready` alone is not
 * enough: it does not wait for a weight nobody has asked for yet, and another font has other widths.
 */
async function cardFont(): Promise<string> {
	const family = getComputedStyle(document.querySelector('.tl-root') ?? document.body).fontFamily;
	try {
		await Promise.all([500, 700].map((weight) => document.fonts.load(`${weight} ${SIZE} ${family}`)));
	} catch (error) {
		console.warn('[timeline ideas] The font of the cards could not be loaded; the one in its place is measured', error);
	}
	return family;
}

let stop: (() => void) | null = null;

/** Starts listening and loads the ideas; returns the stop function. */
export function startIdeas(): () => void {
	if (stop) return stop;
	let stopped = false;
	const unsubscribe = text.subscribe((translate) => {
		ideas.general = buildDefaultStartScreenSuggestions(translate, []);
		ideas.label = translate(ASK_KEY);
	});
	const again = (): void => void loadOwn();
	chatSyncService.addEventListener('newChatSuggestionsReady', again);
	// Shown together: an idea that was asked before must not stand there for a moment.
	void Promise.all([loadOwn(), loadAsked(), cardFont()]).then(([, , family]) => {
		if (stopped) return;
		ideas.widths = widthsIn(family);
		ideas.ready = true;
	});
	stop = () => {
		stopped = true;
		unsubscribe();
		chatSyncService.removeEventListener('newChatSuggestionsReady', again);
		stop = null;
	};
	return stop;
}

/** Ideas asked with Incognito on: gone from this page, and nothing of it is kept for the next one. */
const quiet = new Set<string>();

async function remember(idea: StartScreenSuggestion, incognito: boolean): Promise<void> {
	ideas.asked = new Set([...ideas.asked, idea.id]);
	if (incognito) quiet.add(idea.id);
	// An own suggestion was deleted by the send.
	if (idea.encrypted || incognito) return;
	const general = new Set(ideas.general.map((i) => i.id));
	try {
		await writeAsked(new Set([...ideas.asked].filter((id) => general.has(id) && !quiet.has(id))));
	} catch (error) {
		// The question is sent; the idea can only come back after a reload.
		console.warn('[timeline ideas] The list of asked ideas could not be kept', error);
	}
}

/** The send before this one: the app remembers one used suggestion at a time, so ideas go one by one. */
let before: Promise<void> = Promise.resolve();

async function send(idea: StartScreenSuggestion): Promise<void> {
	const incognito = incognitoMode.get();
	try {
		const { startNewChat } = await import('../input/send');
		// The send path deletes an own suggestion that was used, here and on the server.
		if (idea.encrypted) setClickedSuggestion(idea.text, idea.encrypted);
		else clearClickedSuggestion();
		await startNewChat([idea.text]);
	} catch (error) {
		clearClickedSuggestion();
		throw error;
	}
	await remember(idea, incognito);
}

/**
 * Asks the idea's question in a new chat, which stands large under Now. Rejects with the reason of
 * the send; the idea then stays. Two taps ask once: the second finds the first one running, or the
 * idea gone.
 */
export async function askIdea(sourceId: string): Promise<void> {
	if (ideas.sending.has(sourceId) || ideas.asked.has(sourceId)) return;
	const idea = [...ideas.own, ...ideas.general].find((i) => i.id === sourceId);
	if (!idea) throw new Error('This idea is no longer there');
	ideas.sending = new Set([...ideas.sending, sourceId]);
	try {
		const sent = before.then(() => send(idea));
		// A refused idea reports to its own card; the next one goes all the same.
		before = sent.then(
			() => undefined,
			() => undefined
		);
		await sent;
	} finally {
		ideas.sending = new Set([...ideas.sending].filter((id) => id !== sourceId));
	}
}
