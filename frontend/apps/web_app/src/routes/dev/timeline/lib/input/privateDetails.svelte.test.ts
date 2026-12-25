/**
 * The marks in the text field when a check of the words does not finish: the model starts over, its
 * answer comes at the very end of the time limit, or it never answers. The detector is the app's own;
 * only its worker is replaced, so its restarts and limits are the real ones.
 */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

const store = await vi.hoisted(async () => {
	const { writable } = await import('svelte/store');
	return {
		settings: writable({ masterEnabled: true, categories: {}, neverFlag: [] }),
		enhancementReady: writable(true),
		enabledEntries: writable([])
	};
});
/** How long the last step of a check takes, once for each value; then it is immediate. */
const slowMerges = vi.hoisted(() => [] as number[]);

vi.mock('@repo/ui', () => ({ personalDataStore: store }));
vi.mock('../../../../../../../../packages/ui/src/stores/personalDataStore', async () => ({
	personalDataStore: store,
	isPIICategoryOn: (await import('../../../../../../../../packages/ui/src/services/privacyChoices')).isPIICategoryOn
}));
vi.mock('../../../../../../../../packages/ui/src/components/enter_message/services/webPIINetworkBroker', () => ({
	createWebPIINetworkBroker: () => ({ initialize: async () => {}, dispose: () => {}, handleMessage: () => false })
}));
vi.mock('../../../../../../../../packages/ui/src/components/enter_message/services/rustComposerPII', async () => {
	const { mergeWebPIIMatches } = await import('../../../../../../../../packages/ui/src/components/enter_message/services/webPIIMatches');
	const { buildWebPIIWindows, mergeWebPIIWindowEntities } = await import('../../../../../../../../packages/ui/src/components/enter_message/services/webPIIWindows');
	return {
		rustMergeWebPIIMatches: async (...args: Parameters<typeof mergeWebPIIMatches>) => mergeWebPIIMatches(...args),
		rustBuildWebPIIWindows: async (text: string) => buildWebPIIWindows(text),
		rustMergeWebPIIWindowEntities: async (found: Parameters<typeof mergeWebPIIWindowEntities>[0]) => {
			const ms = slowMerges.shift();
			if (ms) await new Promise((resolve) => setTimeout(resolve, ms));
			return mergeWebPIIWindowEntities(found);
		}
	};
});
/** The package name is known to the app's build only, so the real modules are named by their place. */
vi.mock('@openmates/ui/src/components/enter_message/services/webPIIDetectionService', () => import('../../../../../../../../packages/ui/src/components/enter_message/services/webPIIDetectionService'));
vi.mock('@openmates/ui/src/components/enter_message/services/webPIIMatches', () => import('../../../../../../../../packages/ui/src/components/enter_message/services/webPIIMatches'));
vi.mock('@openmates/ui/src/components/enter_message/services/piiModelCarryOver', () => import('../../../../../../../../packages/ui/src/components/enter_message/services/piiModelCarryOver'));
vi.mock('@openmates/ui/src/components/enter_message/services/piiDetectionService', () => import('../../../../../../../../packages/ui/src/components/enter_message/services/piiDetectionService'));
vi.mock('@openmates/ui/src/services/privacyChoices', () => import('../../../../../../../../packages/ui/src/services/privacyChoices'));
vi.mock('../core/nav.svelte', () => ({ nav: { inCall: false } }));
vi.mock('./drafts', () => ({ draftPlace: () => '' }));
vi.mock('./inputState.svelte', () => ({ input: { onTheWay: [] }, showToast: () => {} }));
vi.mock('./settingsRest', () => ({ afresh: async () => {}, settingsReady: async () => {} }));
vi.mock('./strings', () => ({ S: { private: {} } }));
vi.mock('./fieldText', () => ({
	readField: (field: { words: string }) => ({ text: field.words, pieces: [] }),
	rangeOf: () => ({}),
	lineBoxes: () => []
}));
vi.stubGlobal('$state', <T>(value: T): T => value);

const WORDS = 'Lena Brandt, lena@example.org';
const NAME = [
	{ label: 'GIVEN_NAME', original: 'Lena', start: 0, end: 4, confidence: 0.99 },
	{ label: 'SURNAME', original: 'Brandt', start: 5, end: 11, confidence: 0.99 }
];

/** Answers after `scanMs`; null: never. */
let scanMs: number | null = 50;
let scans = 0;
class ModelWorker {
	onmessage?: (event: { data: unknown }) => void;
	private over = false;
	postMessage({ id, kind }: { id: number; kind: string }): void {
		if (kind === 'scan') scans++;
		if (kind === 'scan' && scanMs === null) return;
		setTimeout(() => !this.over && this.onmessage?.({ data: { id, items: kind === 'scan' ? NAME : [] } }), kind === 'scan' ? scanMs! : 50);
	}
	terminate(): void {
		this.over = true;
	}
}

let wordsChanged = (): void => {};
class Observer {
	constructor(changed: () => void) {
		wordsChanged = changed;
	}
	observe(): void {}
	disconnect(): void {}
}
class NoObserver {
	observe(): void {}
	disconnect(): void {}
}

/** Lets time pass in small steps, so that whatever waits in between gets its turn. */
async function pass(ms: number): Promise<void> {
	for (let gone = 0; gone < ms; gone += 10) {
		await vi.advanceTimersByTimeAsync(10);
		await new Promise((resolve) => setImmediate(resolve));
	}
}

const realTimeout = setTimeout;
let detector: typeof import('../../../../../../../../packages/ui/src/components/enter_message/services/webPIIDetectionService');
let field: typeof import('./privateDetails.svelte');
let node: { words: string };
let close = (): void => {};

beforeAll(async () => {
	vi.stubEnv('VITE_OPENMATES_RUST_CORE', '1');
	vi.stubGlobal('window', { location: { hostname: 'localhost' } });
	vi.stubGlobal('Worker', ModelWorker);
	vi.stubGlobal('MutationObserver', Observer);
	vi.stubGlobal('ResizeObserver', NoObserver);
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
	detector = await import('../../../../../../../../packages/ui/src/components/enter_message/services/webPIIDetectionService');
	field = await import('./privateDetails.svelte');
	// One whole check first: its modules load in real time, which the clock of the tests does not count.
	await open();
	type(WORDS);
	const loaded = async (): Promise<boolean> => (await pass(50), kinds().length === 2);
	for (let i = 0; i < 200 && !(await loaded()); i++) await new Promise((resolve) => realTimeout(resolve, 10));
});
afterAll(() => {
	close();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

const kinds = (): string[] => field.marked.marks.map(({ detail }) => detail.kind);
function type(words: string): void {
	node.words = words;
	wordsChanged();
}

/** Opens an empty field and lets the model load, before anything is typed. */
async function open(): Promise<void> {
	close();
	detector.resetWebPIIDetector();
	slowMerges.length = 0;
	scanMs = 50;
	const box = { getBoundingClientRect: () => ({}) };
	node = Object.assign({ words: '' }, { parentElement: box, addEventListener: () => {}, removeEventListener: () => {} });
	close = field.markPrivate(node as unknown as HTMLElement).destroy;
	await pass(500);
}

beforeEach(async () => {
	await open();
	scans = 0;
});

// contract-test: supporting surface=gui.web assertions=pii.composer.timeline-quiet-marks
it('marks the name although the model started over during the check', async () => {
	scanMs = 1000;
	type(WORDS);
	await pass(800);
	expect(scans).toBe(1);
	expect(kinds()).toEqual(['address']);
	detector.resetWebPIIDetector();
	await pass(6000);
	expect(kinds()).toEqual(['name', 'address']);
	expect(field.marked.count).toBe(2);
});

// contract-test: supporting surface=gui.web assertions=pii.composer.timeline-quiet-marks
it('marks the name although the time limit ended between the answer and the result', async () => {
	scanMs = 2300;
	slowMerges.push(400);
	type(WORDS);
	await pass(2600);
	scanMs = 50;
	await pass(6000);
	expect(kinds()).toEqual(['name', 'address']);
	expect(field.marked.count).toBe(2);
});

// contract-test: supporting surface=gui.web assertions=pii.composer.timeline-quiet-marks
it('stops looking after a few tries, and then says no number of hidden details', async () => {
	scanMs = null;
	type(WORDS);
	await pass(3000);
	expect(field.marked.count, 'more may still be found').toBe(1);
	await pass(40_000);
	expect(kinds(), 'what was found stays marked').toEqual(['address']);
	expect(field.marked.count).toBe(0);
	await pass(30_000);
	const tried = scans;
	expect(tried).toBeLessThanOrEqual(5);
	await pass(60_000);
	expect(scans, 'and it stays at that').toBe(tried);
	// Other words are a new check; a model that has failed for good is not a finished one either.
	type(`${WORDS} and Tom`);
	await pass(20_000);
	expect(field.marked.count).toBe(0);
	// Once the model works again, the number is back.
	scanMs = 50;
	detector.resetWebPIIDetector();
	type(WORDS);
	await pass(3000);
	expect(kinds()).toEqual(['name', 'address']);
	expect(field.marked.count).toBe(2);
});
