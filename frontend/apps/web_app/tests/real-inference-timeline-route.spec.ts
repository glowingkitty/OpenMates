/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers expose CommonJS exports. */
// proof-video: not_required reason=visual_smoke_not_needed (one question and one answer on the page's own connection; nothing is shown)
/**
 * Which card a sentence belongs to, answered by the real decision model
 * (specifications/features/conversation-routing).
 *
 * The switch is off in the repository, so the spec is skipped there and is no proof. It runs on a
 * test source with `--data-layer rust` whose backend_config.dev.yml has `timeline_orchestrator: true` and the allowlist
 * `["*"]`. Every sentence is invented; the attachments carry them with choices, confidence and times.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import type { Page } from '@playwright/test';

const { expect, test } = require('./helpers/cookie-audit');
const { loginToTestAccount } = require('./helpers/chat-test-helpers');
const { requireRealInference } = require('./helpers/real-inference-guard');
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

type Said = { open: string | null; say: string; want: string; card?: string };
/** Spoken-style sentences in German and English with the place each belongs to. */
const SPOKEN: { cards: string[]; projects: string[]; sentences: Said[] } =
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

// The attachment is what orchestrator_route_measured.json in the Rust core is made of; the rules
// that turn answers into a route are judged there, on every change and without a model.
// contract-test: supporting surface=gui.web assertions=conversation-routing.target.belongs,conversation-routing.target.amends-last
test('the decision model answers sentences as they are said in a call', async ({ page }: { page: Page }, testInfo: any) => {
	test.setTimeout(600_000);
	test.skip(!routingOnForEveryone(), 'The orchestrator is switched off in this source; run a source that has it on.');
	requireRealInference('Timeline route sentences', BASE_URL);
	test.skip(!getTestAccount().email, 'Test account credentials required.');
	const log = createSignupLogger('TIMELINE_ROUTE_SPOKEN');
	await keepAppSocket(page);
	await page.goto(getE2EDebugUrl('/'), { waitUntil: 'domcontentloaded' });
	await loginToTestAccount(page, log, createStepScreenshotter(log));
	await expect.poll(() => page.evaluate(() => (window as Socketed).appSocket?.readyState), { timeout: 30_000 }).toBe(1);
	const chatId = crypto.randomUUID();
	await ask(page, 'orchestrator_consent_set', 'orchestrator_consent', { decision: 'granted', orchestrator_chat_id: chatId }, 15_000);

	const asCard = (title: string) => ({ title, line: '', project: null });
	const measured: Record<string, any>[] = [];
	for (const said of SPOKEN.sentences) {
		const cards = SPOKEN.cards.filter((title) => title !== said.open);
		const { payload, ms } = await ask(page, 'orchestrator_route_get', 'orchestrator_route', {
			request_id: crypto.randomUUID(), chat_id: chatId,
			route: {
				sentence: said.say, open_card: said.open ? asCard(said.open) : null,
				cards: cards.slice(0, 8).map(asCard), projects: SPOKEN.projects, splits: []
			}
		}, 10_000);
		measured.push({ ...said, cards: cards.slice(0, 8), answers: payload.answers, ms });
	}
	await ask(page, 'orchestrator_consent_set', 'orchestrator_consent', { decision: 'declined', orchestrator_chat_id: chatId }, 15_000);
	await testInfo.attach('spoken-decisions', { body: JSON.stringify(measured), contentType: 'application/json' });
	for (const { say, want, answers, ms } of measured) log(`spoken ${JSON.stringify({ say, want, answers, ms })}`);

	const answered = measured.filter(({ answers }) => answers !== null);
	expect(answered.length, 'sentences with an answer in time').toBeGreaterThanOrEqual(Math.ceil(measured.length * 0.95));
	for (const { answers, open } of answered) expect(Boolean(answers.amends), 'asked only with a card in Now').toBe(open !== null);
});
