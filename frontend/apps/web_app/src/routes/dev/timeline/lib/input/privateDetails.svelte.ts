/**
 * Private details while typing (version 13 additions, part 2): the words in the field are looked at
 * by the app's own check, with the person's own settings, and what it finds is marked where it
 * stands. This only shows; sending runs the whole check again on exactly what is sent, waits for it
 * and hides what it finds, whether it was marked here or not. "Share this time" is handed to that
 * check as its own exceptions, "Never hide" is the app's list of such words.
 */
import type { Editor as EditorType } from '@openmates/ui/node_modules/@tiptap/core/dist/index.js';
import { get } from 'svelte/store';
import { SvelteMap } from 'svelte/reactivity';
import { personalDataStore } from '@repo/ui';
import type { PIIDetectionOptions, PIIMatch } from '@openmates/ui/src/components/enter_message/services/piiDetectionService';
import { activeNeverFlagWords, disabledPIICategories } from '@openmates/ui/src/services/privacyChoices';
import { nav } from '../core/nav.svelte';
import { SettingsLoadingError, untilFinished } from './checkAgain';
import { draftPlace } from './drafts';
import { lineBoxes, rangeOf, readField, type Box, type FieldText } from './fieldText';
import { input, showToast } from './inputState.svelte';
import { arePiecesOf, countOf, detailsOf, idsBefore, movedFinds, neverHideWords, withoutShared, type PrivateDetail, type SharedWord } from './privateFinds';
import { afresh, settingsReady } from './settingsRest';
import { S } from './strings';

/** Colours the marked words; their ground is drawn by PrivateMarks. */
const HIGHLIGHT = 'tl-private';
/** A pause in typing; after a space or a full stop the words are looked at right away. */
const PAUSE_MS = 400;
/** A check that did not finish is made again after this time, and at most this often in all. */
const AGAIN_MS = 1_000;
const MAX_TRIES = 5;

export interface Mark {
	detail: PrivateDetail;
	lines: Box[];
}

export const marked = $state({
	marks: [] as Mark[],
	/** Different details in the words that will be hidden; 0 also when the check could not finish, as there may be more. */
	count: 0,
	/** Start of the detail whose menu is open. */
	open: null as number | null
});

let field: HTMLElement | null = null;
let here: FieldText = { text: '', pieces: [] };
let found: PIIMatch[] = [];
let round = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
/** Checks of these words that did not finish, one after the other. */
let tries = 0;

/** Words shared this time, for each place that has its own draft. In a call nothing is shared: what is found is always hidden. */
const shared = new SvelteMap<string, SharedWord[]>();
const sharedHere = (): SharedWord[] => (nav.inCall ? [] : (shared.get(draftPlace()) ?? []));

/** The settings of the check, as the current app's own field hands them over. */
function options(): PIIDetectionOptions {
	const settings = get(personalDataStore.settings);
	return {
		disabledCategories: disabledPIICategories(settings.categories, settings.masterEnabled),
		neverFlag: activeNeverFlagWords(settings.neverFlag),
		// As in `sendParts`, so that the marks and what is sent agree. A call hides every name.
		knownPeopleStayVisible: !nav.inCall,
		personalDataEntries: (settings.masterEnabled ? get(personalDataStore.enabledEntries) : []).map((entry) => ({
			id: entry.id,
			textToHide: entry.textToHide,
			replaceWith: entry.replaceWith,
			type: entry.type === 'address' ? ('ADDRESS' as const) : undefined,
			additionalTexts:
				entry.type === 'address' && entry.addressLines
					? [entry.addressLines.street, entry.addressLines.city].filter((line): line is string => !!line)
					: undefined
		}))
	};
}

const detector = () => import('@openmates/ui/src/components/enter_message/services/webPIIDetectionService');

/** Where the marks stand now: after a change of the words, a new line break, scrolling. */
function draw(): void {
	const origin = field?.parentElement?.getBoundingClientRect();
	if (!origin) return;
	const details = detailsOf(here.text, found);
	const ranges = details.map((d) => rangeOf(here, d.start, d.end));
	marked.marks = details.flatMap((detail, i) => {
		const range = ranges[i];
		return range ? [{ detail, lines: lineBoxes(range, origin) }] : [];
	});
	marked.count = tries < MAX_TRIES ? countOf(details) : 0;
	if (marked.open !== null && !details.some((d) => d.start === marked.open)) marked.open = null;
	if (typeof Highlight === 'undefined' || !CSS.highlights) return;
	CSS.highlights.set(HIGHLIGHT, new Highlight(...ranges.filter((r): r is Range => !!r)));
}

function publish(next: PIIMatch[]): void {
	found = next;
	draw();
}

async function look(): Promise<void> {
	const mine = ++round;
	const { text } = here;
	const current = (): boolean => mine === round && !!field && here.text === text;
	// The check at sending has the detector for itself, and the settings must be the person's own.
	if (input.onTheWay.length > 0 || !get(personalDataStore.enhancementReady)) return;
	if (!text.trim()) return publish([]);
	try {
		const [{ detectPIIForWeb, isWebPIIModelEnabled, webPIIDetectorState }, { mergeWebPIIMatches }, { carryOverModelMatches }] = await Promise.all([
			detector(),
			import('@openmates/ui/src/components/enter_message/services/webPIIMatches'),
			import('@openmates/ui/src/components/enter_message/services/piiModelCarryOver')
		]);
		if (!current()) return;
		const settings = options();
		const keep = sharedHere();
		const known = idsBefore(text, settings, keep);
		const atOnce = mergeWebPIIMatches(text, [], { ...settings, excludedIds: known });
		// The names marked already stay marked while the model looks at the longer text.
		const withNames = (basic: PIIMatch[]): PIIMatch[] => carryOverModelMatches(found, text, basic, known);
		publish(isWebPIIModelEnabled() ? withNames(atOnce) : atOnce);
		let late = false;
		const result = await withoutShared(
			async (ids) => {
				const run: { purpose: 'preview'; budgetExceeded?: boolean } = { purpose: 'preview' };
				const matches = await detectPIIForWeb(text, { ...settings, excludedIds: new Set(ids) }, run);
				late = run.budgetExceeded === true;
				return matches;
			},
			(find) => find.match,
			keep,
			known
		);
		if (!current()) return;
		// Without the model there are only the finds of the patterns: names can be missing.
		const unfinished = late || (isWebPIIModelEnabled() && get(webPIIDetectorState).status === 'error');
		if (!unfinished) tries = 0;
		publish(unfinished ? withNames(result.found) : result.found);
		// A slow model often says when it is done (see `watchDetector`), but not always.
		if (unfinished) lookAgain();
	} catch (error) {
		// The reason can hold the words themselves, so only its name is written down.
		console.info('[timeline/input] looking for private details stopped', error instanceof Error ? error.name : 'unknown');
		// The model started over during the check. New settings are a signal to look again, but it can come too early.
		if (current()) lookAgain();
	}
}

/** After a check that did not finish. When the last try is used up, the line no longer gives a number. */
function lookAgain(): void {
	if (++tries >= MAX_TRIES) return draw();
	clearTimeout(timer);
	timer = setTimeout(() => void look(), AGAIN_MS);
}

/** Something changed, so the tries are counted from the start. */
function lookSoon(afterMs: number): void {
	tries = 0;
	clearTimeout(timer);
	timer = setTimeout(() => void look(), afterMs);
}

function onWords(): void {
	if (!field) return;
	const before = here.text;
	here = readField(field);
	if (here.text === before) return draw();
	marked.open = null;
	// An empty field is a new message.
	if (!here.text.trim()) shared.delete(draftPlace());
	found = movedFinds(found, before, here.text);
	draw();
	round++;
	const longer = here.text.length > before.length;
	lookSoon(longer && /[\s.,;:!?]$/.test(here.text) ? 0 : PAUSE_MS);
}

/** The model has loaded, or has finished a text it was slow with. */
async function watchDetector(again: () => void): Promise<() => void> {
	const { webPIIDetectorState, preloadWebPIIDetector } = await detector();
	let last: { status?: string; revision?: number } | undefined;
	const off = webPIIDetectorState.subscribe(({ status, enhancedRevision: revision }) => {
		if (last && ((last.status === 'loading' && status === 'ready') || last.revision !== revision)) again();
		last = { status, revision };
	});
	preloadWebPIIDetector().catch((error: unknown) =>
		console.info('[timeline/input] the detector is not ready', error instanceof Error ? error.name : 'unknown')
	);
	return off;
}

/** For the text field (`use:markPrivate`): marks private details in it as long as it is open. */
export function markPrivate(node: HTMLElement): { destroy: () => void } {
	field = node;
	here = { text: '', pieces: [] };
	const words = new MutationObserver(onWords);
	words.observe(node, { childList: true, characterData: true, subtree: true });
	const size = new ResizeObserver(draw);
	size.observe(node);
	node.addEventListener('scroll', draw, { passive: true });
	const again = (): void => lookSoon(0);
	const offs = [
		personalDataStore.enhancementReady.subscribe(again),
		personalDataStore.settings.subscribe(again),
		personalDataStore.enabledEntries.subscribe(again)
	];
	watchDetector(again).then(
		(off) => (field === node ? offs.push(off) : off()),
		(error: unknown) => console.error('[timeline/input] the detector could not be loaded', error)
	);
	onWords();
	return {
		destroy: () => {
			words.disconnect();
			size.disconnect();
			node.removeEventListener('scroll', draw);
			for (const off of offs) off();
			clearTimeout(timer);
			round++;
			tries = 0;
			field = null;
			found = [];
			Object.assign(marked, { marks: [], count: 0, open: null });
			if (typeof Highlight !== 'undefined') CSS.highlights?.delete(HIGHLIGHT);
		}
	};
}

/** A call began or ended: the menu closes, and words shared before it are marked again, or no longer. */
export function callChanged(): void {
	marked.open = null;
	lookSoon(0);
}

/** The detail under a tap in the field. In a call the marks only show, so there is none. */
export function openAt(x: number, y: number): void {
	const origin = field?.parentElement?.getBoundingClientRect();
	if (!origin || nav.inCall || input.onTheWay.includes(draftPlace())) return;
	const [left, top] = [x - origin.left, y - origin.top];
	const hit = marked.marks.find(({ lines }) =>
		lines.some((l) => left >= l.left - 4 && left <= l.left + l.width + 4 && top >= l.top && top <= l.top + l.height)
	);
	marked.open = hit?.detail.start ?? null;
}

/** "Share this time": these words go out as written, in this message only. */
export function shareThisTime(detail: PrivateDetail): void {
	marked.open = null;
	shared.set(draftPlace(), [...sharedHere(), ...detail.parts.map(({ type, match }) => ({ type, text: match }))]);
	const words = new Set(detail.parts.map((part) => part.id));
	publish(found.filter((find) => !words.has(find.id)));
	lookSoon(0);
}

/** "Never hide": also remembered in the person's privacy settings. A send right after it waits until that is saved. */
export function neverHide(detail: PrivateDetail): void {
	shareThisTime(detail);
	void (async () => {
		try {
			for (const word of neverHideWords(detail)) await personalDataStore.addNeverFlagWord(word);
		} catch (error) {
			console.error('[timeline/input] the word could not be remembered', error instanceof Error ? error.name : 'unknown');
			showToast(S.private.notRemembered, true);
		}
	})();
}

/** The messages that are on their way, one for each place, and what is shared of them. */
let sending: { words: string; shared: SharedWord[] }[] = [];

/** Around the sending of the field's words; the returned function ends it. When they went out, the choices are used up. */
export function sendingWords(texts: string[]): (went: boolean) => void {
	const place = draftPlace();
	const mine = { words: texts.join('\n\n'), shared: sharedHere() };
	sending.push(mine);
	round++;
	return (went) => {
		sending = sending.filter((one) => one !== mine);
		if (went) shared.delete(place);
		lookSoon(0);
	};
}

const EMBED_REFERENCE = /```json\n([\s\S]*?)\n```/g;

/** The words as the send path checks them when it does not use the model: files stand there as a token. */
async function checkedWords(editor: EditorType): Promise<string> {
	const { tipTapToCanonicalMarkdown } = await import('@openmates/ui/src/message_parsing/serializers');
	let files = 0;
	return tipTapToCanonicalMarkdown(editor.getJSON() as Parameters<typeof tipTapToCanonicalMarkdown>[0])
		.replace(/^\n+/, '')
		.replace(EMBED_REFERENCE, (block, inner: string) => (/"embed_ids?"\s*:/.test(inner) ? `__EMBED_REF_PROTECTED_${files++}__` : block));
}

/**
 * The exceptions for the check at sending: the ids of the shared words in exactly this message.
 * They come from the very check that the send then uses again; a word it finds under any other id
 * is hidden. Rejects when the check does not finish, as the send itself does.
 */
export async function sharedIds(editor: EditorType, texts: string[]): Promise<Set<string>> {
	// The same words on their way from two places: nobody can tell whose choices these are, so all is hidden.
	const own = sending.filter((one) => arePiecesOf(one.words, texts));
	const words = own.length === 1 ? own[0].shared : [];
	if (words.length === 0) return new Set();
	const check = async (): Promise<Set<string>> => {
		if (personalDataStore.hasPendingPrivacyMutations() && !(await personalDataStore.waitForPrivacyMutations())) {
			throw new Error('The privacy choices were not saved');
		}
		if (!get(personalDataStore.enhancementReady)) throw new SettingsLoadingError();
		const { scanComposerTextForSend } = await import('@openmates/ui/src/components/enter_message/handlers/sendHandlers');
		const { createWebPIIScanContext, detectPIIForWeb } = await detector();
		const byPattern = async (ids: ReadonlySet<string>): Promise<{ id: string; original: string }[]> => {
			const matches = await detectPIIForWeb(await checkedWords(editor), { ...options(), excludedIds: new Set(ids) }, createWebPIIScanContext());
			return matches.map(({ id, match }) => ({ id, original: match }));
		};
		const { ids } = await withoutShared(
			async (known) => (await scanComposerTextForSend(editor.getJSON(), known, 'auto', true)) ?? (await byPattern(known)),
			(find) => find.original,
			words,
			idsBefore('', {}, words)
		);
		return ids;
	};
	return untilFinished(check, {
		ready: settingsReady,
		afresh,
		note: (error) => console.info('[timeline/input] the privacy check did not finish', error instanceof Error ? error.name : 'unknown')
	});
}
