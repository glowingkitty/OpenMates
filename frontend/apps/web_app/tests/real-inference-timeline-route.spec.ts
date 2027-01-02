/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers expose CommonJS exports. */
// proof-video: not_required reason=visual_smoke_not_needed (one question and one answer on the page's own connection; nothing is shown)
/**
 * Which card a sentence belongs to, answered by the real decision model
 * (specifications/features/conversation-routing).
 *
 * The switch is off in the repository, so the spec is skipped there and is no proof. It runs on a
 * test source with `--data-layer rust` whose backend_config.dev.yml has `timeline_orchestrator: true` and the allowlist
 * `["*"]`. The last test goes the whole way: sentences said to the conversation land in the right chat.
 * Every sentence is invented; the attachments carry them with choices, confidence and times.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import type { Page } from '@playwright/test';
import { mergeWebPIIMatches, type WebPIIEntity } from '../../../packages/ui/src/components/enter_message/services/webPIIMatches';

const { expect, test } = require('./helpers/cookie-audit');
const { focusMessageEditor, loginToTestAccount, startNewChat } = require('./helpers/chat-test-helpers');
const { requireRealInference } = require('./helpers/real-inference-guard');
const { realInferenceModel } = require('./helpers/real-inference-model');
const { createSignupLogger, createStepScreenshotter, getE2EDebugUrl, getTestAccount } = require('./signup-flow-helpers');

type Reply = { payload: Record<string, any>; ms: number };
type Socketed = Window & { appSocket?: WebSocket };

const BASE_URL = process.env.PLAYWRIGHT_TEST_BASE_URL || 'https://app.dev.openmates.org';
const ANSWER_TIMEOUT_MS = 2_500;
const CARDS = [
	{ title: 'Life of Albert Einstein', line: '', project: null },
	{ title: 'Bakery logo in three colours', line: '', project: 'Bakery opening' },
	{ title: 'Wochenendreise nach Hamburg', line: '', project: null },
	{ title: 'Repairing the bicycle chain', line: '', project: null }
];
const PROJECTS = ['Bakery opening', 'Kitchen renovation'];
const SENTENCES = [
	{ sentence: 'Go back to Einstein. In which year did he get the Nobel Prize?', choice: 'card-1' },
	{ sentence: 'Make the logo for the bakery a bit more colourful.', choice: 'card-2' },
	{ sentence: 'Such mir für die Reise nach Hamburg noch ein ruhiges Hotel.', choice: 'card-3' },
	{ sentence: 'Wie lange dauert es, bis Beton ganz trocken ist?', choice: 'new' }
];

type Said = { open: string | null; say: string; want: string; card?: string; people?: boolean };
/** Spoken-style sentences in German and English with the place each belongs to. */
/** `people` are the titles of the sentences marked with it: most of them name a person. */
const SPOKEN: { cards: string[]; people: string[]; projects: string[]; sentences: Said[] } =
	JSON.parse(readFileSync(path.resolve(__dirname, 'fixtures/timeline-route-sentences.json'), 'utf8'));

/** The switch as the tested source ships it to the isolated stack. */
function routingOnForEveryone(): boolean {
	const file = path.resolve(__dirname, '../../../../backend/config/backend_config.dev.yml');
	const flags = parse(readFileSync(file, 'utf8'))?.feature_flags ?? {};
	return flags.timeline_orchestrator === true && (flags.timeline_card_details_allowlist ?? []).includes('*');
}

/** Keeps the page's own signed-in connection at hand. */
async function keepAppSocket(page: Page): Promise<void> {
	await page.addInitScript(() => {
		window.WebSocket = new Proxy(window.WebSocket, {
			construct(target, args) {
				const socket = Reflect.construct(target, args) as WebSocket;
				if (String(args[0]).includes('/v1/ws')) (window as Socketed).appSocket = socket;
				return socket;
			}
		});
	});
}

/** Sends one message on the page's connection and waits for its answer. */
async function ask(page: Page, type: string, answer: string, payload: Record<string, unknown>, timeout: number): Promise<Reply> {
	return page.evaluate(({ type, answer, payload, timeout }) => new Promise<Reply>((resolve, reject) => {
		const socket = (window as Socketed).appSocket;
		if (!socket || socket.readyState !== WebSocket.OPEN) { reject(new Error('the page has no open connection')); return; }
		const started = performance.now();
		const timer = setTimeout(() => { socket.removeEventListener('message', read); reject(new Error(`no ${answer}`)); }, timeout);
		function read(event: MessageEvent): void {
			if (typeof event.data !== 'string' || !event.data.includes(`"${answer}"`)) return;
			const frame = JSON.parse(event.data);
			if (frame.type !== answer || (payload.request_id && frame.payload?.request_id !== payload.request_id)) return;
			clearTimeout(timer);
			socket!.removeEventListener('message', read);
			resolve({ payload: frame.payload, ms: Math.round(performance.now() - started) });
		}
		socket.addEventListener('message', read);
		socket.send(JSON.stringify({ type, payload }));
	}), { type, answer, payload, timeout });
}

// contract-test: direct surface=gui.web assertions=conversation-routing.target.belongs,conversation-routing.privacy.question,conversation-routing.switch.calm
test('the decision model names the right card, only with the stored consent', async ({ page }: { page: Page }, testInfo: any) => {
	test.setTimeout(420_000);
	test.skip(!routingOnForEveryone(), 'The orchestrator is switched off in this source; run a source that has it on.');
	requireRealInference('Timeline route question', BASE_URL);
	test.skip(!getTestAccount().email, 'Test account credentials required.');
	const log = createSignupLogger('TIMELINE_ROUTE');
	await keepAppSocket(page);
	await page.goto(getE2EDebugUrl('/'), { waitUntil: 'domcontentloaded' });
	await loginToTestAccount(page, log, createStepScreenshotter(log));
	await expect.poll(() => page.evaluate(() => (window as Socketed).appSocket?.readyState), { timeout: 30_000 }).toBe(1);

	const chatId = crypto.randomUUID();
	const route = (sentence: string, chat = chatId) => ask(page, 'orchestrator_route_get', 'orchestrator_route', {
		request_id: crypto.randomUUID(), chat_id: chat,
		route: { sentence, open_card: null, cards: CARDS, projects: PROJECTS, splits: [] }
	}, 10_000);
	const consent = (decision: string) => ask(page, 'orchestrator_consent_set', 'orchestrator_consent',
		{ decision, orchestrator_chat_id: chatId }, 15_000);

	expect((await route(SENTENCES[0].sentence)).payload.answers, 'nothing is decided before the yes').toBeNull();
	expect((await consent('granted')).payload).toMatchObject({ state: 'granted', orchestrator_chat_id: chatId });

	const seen: Record<string, unknown>[] = [];
	for (const { sentence, choice } of SENTENCES) {
		const { payload, ms } = await route(sentence);
		seen.push({ wanted: choice, target: payload.answers?.target ?? null, ms });
	}
	await testInfo.attach('decisions', { body: JSON.stringify(seen), contentType: 'application/json' });
	log(`decisions ${JSON.stringify(seen)}`);

	expect((await route(SENTENCES[0].sentence, crypto.randomUUID())).payload.answers, 'the yes counts for one conversation').toBeNull();
	expect((await consent('declined')).payload.state).toBe('declined');
	expect((await route(SENTENCES[0].sentence)).payload.answers, 'a withdrawn yes counts at once').toBeNull();

	expect(seen.map(({ target }) => (target as { choice?: string } | null)?.choice ?? null)).toEqual(SENTENCES.map(({ choice }) => choice));
	for (const { ms } of seen) expect(ms as number, 'the device waits no longer').toBeLessThan(ANSWER_TIMEOUT_MS);
});

type Hidden = { stand_in: string; original: string };
type Detector = Window & { detector?: { worker: Worker; labels?: string[] } };

/** Keeps the page's own detector of private details, and what the account lets it look for, at hand. */
async function keepDetector(page: Page): Promise<void> {
	await page.addInitScript(() => {
		window.Worker = new Proxy(window.Worker, {
			construct(target, args) {
				const worker = Reflect.construct(target, args) as Worker;
				if (args[1]?.name !== 'openmates-private-data') return worker;
				const kept: Detector['detector'] = { worker };
				(window as Detector).detector = kept;
				const post = worker.postMessage.bind(worker);
				worker.postMessage = (message: any, ...rest: any[]) => {
					if (message?.kind === 'scan') kept.labels = message.labels;
					post(message, ...rest);
				};
				return worker;
			}
		});
	});
}

/** Has the page start its detector: the check of something typed, which is never sent. */
async function wakeDetector(page: Page): Promise<void> {
	await focusMessageEditor(page.getByTestId('message-editor'));
	await page.keyboard.insertText('My name is Karoline Albrecht.');
	await expect.poll(() => page.evaluate(() => Boolean((window as Detector).detector?.labels)), { timeout: 240_000 }).toBe(true);
}

/** What the device replaces in this text: the page's real detector, then the app's own rules. */
async function foundIn(page: Page, text: string): Promise<Hidden[]> {
	const entities = await page.evaluate((text) => new Promise<WebPIIEntity[]>((resolve, reject) => {
		const { worker, labels } = (window as Detector).detector!;
		const id = `measure-${crypto.randomUUID()}`;
		const timer = setTimeout(() => reject(new Error('the detector gave no answer')), 60_000);
		worker.addEventListener('message', function read({ data }) {
			if (data?.id !== id) return;
			clearTimeout(timer);
			worker.removeEventListener('message', read);
			if (data.error) reject(new Error('the detector failed'));
			else resolve(data.items ?? []);
		});
		worker.postMessage({ id, kind: 'scan', text, labels });
	}), text);
	return mergeWebPIIMatches(text, entities).map(({ placeholder, match }) => ({ stand_in: placeholder, original: match }));
}

/** The core's rule for one question; the Rust test of the recorded answers proves that it is the same. */
function hiding(hidden: Hidden[]): (text: string) => string {
	const counts: Record<string, number> = {};
	const names = new Map<string, string>();
	for (const { stand_in, original } of hidden) {
		if (names.has(original)) continue;
		const kind = stand_in.slice(1).replace(/_\d.*$/, '');
		counts[kind] = (counts[kind] ?? 0) + 1;
		names.set(original, `[${kind}_${counts[kind]}]`);
	}
	if (!names.size) return (text) => text;
	const longestFirst = [...names.keys()].sort((a, b) => b.length - a.length);
	const any = longestFirst.map((original) => original.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
	const whole = new RegExp(`(?<![\\p{L}\\p{N}])(?:${any})(?=s?(?![\\p{L}\\p{N}]))`, 'gu');
	return (text) => text.replace(whole, (original) => names.get(original) ?? original);
}

// The attachment is what orchestrator_route_measured.json in the Rust core is made of; the rules
// that turn answers into a route are judged there, on every change and without a model.
// contract-test: supporting surface=gui.web assertions=conversation-routing.target.belongs,conversation-routing.target.amends-last
test('the decision model answers sentences as they are said in a call', async ({ page }: { page: Page }, testInfo: any) => {
	test.setTimeout(480_000);
	test.skip(!routingOnForEveryone(), 'The orchestrator is switched off in this source; run a source that has it on.');
	requireRealInference('Timeline route sentences', BASE_URL);
	test.skip(!getTestAccount().email, 'Test account credentials required.');
	const log = createSignupLogger('TIMELINE_ROUTE_SPOKEN');
	await keepAppSocket(page);
	await keepDetector(page);
	await page.goto(getE2EDebugUrl('/'), { waitUntil: 'domcontentloaded' });
	await loginToTestAccount(page, log, createStepScreenshotter(log));
	await expect.poll(() => page.evaluate(() => (window as Socketed).appSocket?.readyState), { timeout: 30_000 }).toBe(1);
	const chatId = crypto.randomUUID();
	await ask(page, 'orchestrator_consent_set', 'orchestrator_consent', { decision: 'granted', orchestrator_chat_id: chatId }, 15_000);

	await wakeDetector(page);
	const measured: Record<string, any>[] = [];
	for (const said of SPOKEN.sentences) {
		const cards = (said.people ? SPOKEN.people : SPOKEN.cards).filter((title) => title !== said.open).slice(0, 8);
		// As on the device: titles, project names and the sentence are checked together, one per line.
		const hidden = await foundIn(page, [...(said.open ? [said.open] : []), ...cards, ...SPOKEN.projects, said.say].join('\n'));
		const safe = hiding(hidden);
		const asCard = (title: string) => ({ title: safe(title), line: '', project: null });
		const asked = {
			sentence: safe(said.say), open_card: said.open ? asCard(said.open) : null,
			cards: cards.map(asCard), projects: SPOKEN.projects.map(safe), splits: []
		};
		const { payload, ms } = await ask(page, 'orchestrator_route_get', 'orchestrator_route', {
			request_id: crypto.randomUUID(), chat_id: chatId, route: asked
		}, 10_000);
		measured.push({ ...said, cards, hidden, asked, answers: payload.answers, ms });
	}
	await ask(page, 'orchestrator_consent_set', 'orchestrator_consent', { decision: 'declined', orchestrator_chat_id: chatId }, 15_000);
	await testInfo.attach('spoken-decisions', { body: JSON.stringify(measured), contentType: 'application/json' });
	for (const { say, want, hidden, answers, ms } of measured) log(`spoken ${JSON.stringify({ say, want, hidden: hidden.length, answers, ms })}`);
	expect(measured.filter(({ hidden }) => hidden.length > 0).length, 'names were hidden as on a device').toBeGreaterThan(0);

	const answered = measured.filter(({ answers }) => answers !== null);
	expect(answered.length, 'sentences with an answer in time').toBeGreaterThanOrEqual(Math.ceil(measured.length * 0.95));
	for (const { answers, open } of answered) expect(Boolean(answers.amends), 'asked only with a card in Now').toBe(open !== null);
});

const MODEL = realInferenceModel('simple');
const TURN_TIMEOUT_MS = 180_000;

/** Starts a chat in the current app and waits for its answer and title; returns its id. */
async function chatAbout(page: Page, question: string): Promise<string> {
	await startNewChat(page);
	await focusMessageEditor(page.getByTestId('message-editor'));
	await page.keyboard.insertText(`${question} @${MODEL.query}`);
	const dropdown = page.getByTestId('mention-dropdown');
	await expect(dropdown.getByTestId('mention-result-name').filter({ hasText: MODEL.displayName }).first()).toBeVisible({ timeout: 10_000 });
	await page.keyboard.press('Tab');
	await expect(dropdown).toBeHidden({ timeout: 5_000 });
	const leaves = page.getByTestId('message-field').getByTestId('composer-send-button');
	const keepAll = page.getByTestId('undo-all-btn');
	await leaves.click();
	// The check of private details holds a name once; a person keeps the famous one and sends again.
	await expect.poll(async () => (await keepAll.isVisible()) || (await page.getByTestId('message-user').count()) > 0, { timeout: 60_000 }).toBe(true);
	if (await keepAll.isVisible()) {
		await keepAll.click();
		await leaves.click();
	}
	await expect(page.getByTestId('message-user')).toHaveCount(1, { timeout: 60_000 });
	await expect(page).toHaveURL(/chat-id=[a-zA-Z0-9-]+/, { timeout: 20_000 });
	const id = page.url().match(/chat-id=([^&# ]+)/)?.[1] ?? '';
	await expect.poll(async () => (await storedChats(page))[id], { timeout: TURN_TIMEOUT_MS }).toMatchObject({ user: 1, assistant: 1, titled: true });
	return id;
}

type Stored = { user: number; assistant: number; titled: boolean };

/** Every chat stored on this device with the number of its messages; no content. */
async function storedChats(page: Page): Promise<Record<string, Stored>> {
	return page.evaluate(() => new Promise<Record<string, Stored>>((resolve, reject) => {
		const open = indexedDB.open('chats_db');
		open.onerror = () => reject(open.error);
		open.onsuccess = () => {
			const db = open.result;
			const store = db.objectStoreNames.contains('saved_messages_v34') ? 'saved_messages_v34' : 'messages';
			const transaction = db.transaction(['chats', store], 'readonly');
			const chats = transaction.objectStore('chats').getAll();
			const messages = transaction.objectStore(store).getAll();
			transaction.onerror = () => { db.close(); reject(transaction.error); };
			transaction.oncomplete = () => {
				db.close();
				const of = (id: string, role: string) => messages.result.filter((message) => message.chat_id === id && message.role === role).length;
				resolve(Object.fromEntries(chats.result.map((chat) => [chat.chat_id, {
					user: of(chat.chat_id, 'user'), assistant: of(chat.chat_id, 'assistant'), titled: Boolean(chat.encrypted_title)
				}])));
			};
		};
	}));
}

/** Types into the one conversation, which is opened first. */
async function tell(page: Page, words: string): Promise<void> {
	if (!(await page.getByTestId('tl-conversation').isVisible())) await page.getByTestId('tl-conversation-handle').click();
	await expect(page.getByTestId('tl-conversation')).toBeVisible();
	if (!(await page.getByTestId('tl-field').isVisible())) await page.getByTestId('tl-type').click();
	await page.getByTestId('tl-field').click();
	await page.keyboard.insertText(words);
	await page.getByTestId('tl-send').click();
}

// contract-test: direct surface=gui.web assertions=conversation-routing.target.belongs,conversation-routing.target.amends-last
test('sentences told to the conversation land in the right chat, with another topic in between', async ({ page }: { page: Page }, testInfo: any) => {
	test.setTimeout(1_200_000);
	test.skip(!routingOnForEveryone(), 'The orchestrator is switched off in this source; run a source that has it on.');
	requireRealInference('Timeline conversation to chats', BASE_URL);
	test.skip(!getTestAccount().email, 'Test account credentials required.');
	await page.setViewportSize({ width: 390, height: 844 });
	const log = createSignupLogger('TIMELINE_ROUTE_WHOLE');
	/** What left the device for the decision, and the answers. All of it is invented. */
	const asked: unknown[] = [];
	const keep = ({ payload }: { payload: string | Buffer }) => {
		if (!/"orchestrator_route(_get)?"/.test(String(payload))) return;
		const { payload: { route, answers } } = JSON.parse(String(payload));
		asked.push(route ?? answers);
		log(`decision ${JSON.stringify(route ?? answers)}`);
	};
	page.on('websocket', (socket) => socket.on('framesent', keep).on('framereceived', keep));
	await page.goto(getE2EDebugUrl('/'), { waitUntil: 'domcontentloaded' });
	await loginToTestAccount(page, log, createStepScreenshotter(log));
	const einstein = await chatAbout(page, 'Who was Albert Einstein? Answer in one sentence.');
	const lasagne = await chatAbout(page, 'Give me a short lasagne recipe in three steps.');

	await page.goto('/dev/timeline?day=day&theme=light', { waitUntil: 'domcontentloaded' });
	await expect(page.getByTestId('tl-conversation-handle')).toBeVisible({ timeout: 45_000 });
	await tell(page, 'Hello, nice to meet you.');
	await expect(page.getByTestId('tl-consent-yes')).toBeEnabled({ timeout: TURN_TIMEOUT_MS });
	await page.getByTestId('tl-consent-yes').click();
	await expect(page.getByTestId('tl-conversation-consent')).toHaveCount(0);

	const before = Object.keys(await storedChats(page));
	const started = async () => Object.keys(await storedChats(page)).filter((id) => !before.includes(id));
	/** The chat has this many sentences and as many answers. */
	const reaches = async (id: string, turns: number, step: string) => {
		await expect.poll(async () => (await storedChats(page))[id]?.user, { message: `${step}: the sentence is there`, timeout: 60_000 }).toBe(turns);
		await expect.poll(async () => (await storedChats(page))[id]?.assistant, { message: `${step}: answered there`, timeout: TURN_TIMEOUT_MS }).toBe(turns);
		await testInfo.attach(step, { body: await page.screenshot(), contentType: 'image/png' });
	};

	await tell(page, 'Back to Einstein, in which year did he get the Nobel Prize?');
	await reaches(einstein, 2, '01-back-to-an-earlier-chat');
	expect(await started(), 'no new chat for a follow-up').toEqual([]);

	await tell(page, 'How tall is the Eiffel Tower?');
	await expect.poll(async () => (await started()).length, { timeout: 60_000 }).toBe(1);
	const [tower] = await started();
	await reaches(tower, 1, '02-a-new-topic');

	await tell(page, 'No, in feet please.');
	await reaches(tower, 2, '03-a-changed-request');

	await tell(page, 'And for the lasagne, can I freeze the rest of it?');
	await reaches(lasagne, 2, '04-another-earlier-chat');

	expect(await started(), 'one new topic, one new chat').toEqual([tower]);
	const end = await storedChats(page);
	expect([end[einstein].user, end[tower].user, end[lasagne].user]).toEqual([2, 2, 2]);
	expect(asked.length, 'each of the four sentences was decided by the model').toBe(8);
	await testInfo.attach('asked', { body: JSON.stringify(asked), contentType: 'application/json' });
});
