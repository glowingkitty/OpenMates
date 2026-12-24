/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers expose CommonJS exports. */
/**
 * "No button leads to nothing" on the timeline, an opened card and the opened chat. The buttons are
 * found on the page itself, not taken from a list, and each is pressed on a freshly opened page:
 * something has to happen, nothing unfinished may show, and loading has to end. A picture of every
 * outcome is attached, because "the page has content" is for a person to judge. One spec per device,
 * so each run stays within the runner's 20 minutes.
 */
import type { Browser, Page, Route } from '@playwright/test';
import type { Device } from './webkit-devices';

const { randomUUID } = require('node:crypto');
const { test, expect } = require('../../helpers/cookie-audit');
const { runPairedSdk } = require('../../helpers/persisted-chat-fixture');
const { runWorkflowCliJson } = require('../../helpers/workflow-cli-e2e-helpers');
const { EVERYDAY_CHATS } = require('./everyday-chats');
const { storeFinishedChats } = require('./store-finished-chats');
const { openTimeline } = require('./shoot-state');
const { signedInDevice } = require('./webkit-devices');

/** What this test does not press, said in the log so nobody counts it as checked. */
const NOT_PRESSED = [
	'tl-menu-delete: it would remove the chat the next presses need',
	'tl-load-older: only on accounts with more chats than one page',
	'tl-helper: only in chats with helper chats',
	'the rail beside the timeline: it is dragged, not a button',
	'question cards, the photo view, the conversation and calls: not opened here',
	'entries that are already chosen'
];
const LEFT_OUT = new Set(['tl-menu-delete']);
/** Stop pressing in time to report what is left, before the runner ends the whole spec. */
const PRESS_UNTIL_MS = 17 * 60_000;

const RESULT_PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;background:#efe3cf;color:#2b2118;font-family:sans-serif}
main{height:625px;padding:56px;box-sizing:border-box}b{display:block;font-size:190px;line-height:1;color:#8a3b1c}p{font-size:44px;margin:0}</style></head>
<body><main><p>14 March</p><b>1879</b><p>Ulm, Germany</p></main></body></html>`;

interface Seeded {
	result: string;
	followUps: string;
}

/** Text chats, one chat with a real result, one with suggested follow-ups, and a project that holds a chat. */
async function seed(page: Page): Promise<Seeded> {
	const now = Math.floor(Date.now() / 1000);
	const [result, followUps, code]: string[] = [randomUUID(), randomUUID(), randomUUID()];
	const [first, ...others] = EVERYDAY_CHATS.filter((chat: { answer: string }) => chat.answer).slice(0, 5);
	const texts = others.map((chat: object, i: number) => ({ ...chat, id: randomUUID(), at: now - (300 - i * 60), embeds: [] }));
	await storeFinishedChats(
		page,
		[
			...texts,
			{ ...first, id: followUps, at: now - 40, embeds: [] },
			{
				id: result, title: 'Birthday of Einstein', question: 'When was Einstein born?', icon: 'calendar', category: 'general_knowledge', at: now - 20,
				answer: `${'```'}json\n${JSON.stringify({ type: 'code', embed_id: code })}\n${'```'}\n\nAlbert Einstein was born on 14 March 1879 in Ulm.`,
				embeds: [{ id: code, type: 'code', appId: 'code', skillId: 'code',
					content: { type: 'code', app_id: 'code', skill_id: 'code', language: 'html', code: RESULT_PAGE, filename: 'answer.html', status: 'finished' } }]
			}
		],
		async (apiUrl: string, home: string) => {
			const made = await runWorkflowCliJson(apiUrl, home, ['projects', 'create', 'Kitchen renovation', '--write-policy', 'always_ask', '--personal'], 'project', 90_000);
			const project = made.project?.project_id ?? made.project?.id ?? made.project_id ?? made.id;
			runPairedSdk(
				apiUrl,
				home,
				`
				const project = (await client.getProject(input.project, { personal: true })).project;
				const key = await client.decryptProjectKey(project, { personal: true });
				await client.createProjectItem(input.project, {
					project_item_id: randomUUID(), item_type: 'chat', target_id: input.filed.id, folder_id: null,
					target_id_encrypted: await encrypt(input.filed.id, key), encrypted_display_name: await encrypt(input.filed.title, key),
					encrypted_note: await encrypt('', key), encrypted_metadata: await encrypt('{}', key),
					created_at: input.filed.at, updated_at: input.filed.at, position: input.filed.at
				}, { personal: true });
				const { chatKey } = await client.resolveChatKeyForContext(input.chat, { personal: true });
				const { ws } = await client.openWsClient({ taskUpdateJobs: false });
				const stored = ws.waitForMessage('post_processing_metadata_stored', (p) => p.chat_id === input.chat, 30000);
				await ws.sendAsync('update_post_processing_metadata', {
					chat_id: input.chat,
					encrypted_follow_up_suggestions: await encrypt(JSON.stringify(input.suggestions), chatKey)
				});
				await stored;
				ws.close();
				process.stdout.write('{}');
			`,
				{ project, filed: texts[0], chat: followUps, suggestions: ['Say it in one sentence', 'Give me an example', 'What else should I know?'] }
			);
		}
	);
	return { result, followUps };
}

/** The buttons a finger could press now, each kind once. With `press`, that one is marked for the click. */
async function buttons(page: Page, press?: string): Promise<string[]> {
	return page.evaluate((wanted: string | undefined) => {
		const found = new Set<string>();
		for (const el of document.querySelectorAll<HTMLButtonElement>('.tl-root button:not(:disabled)')) {
			if (el.getAttribute('aria-pressed') === 'true' || el.getAttribute('aria-current') === 'true') continue;
			const name = el.dataset.testid ?? `${el.className.replace(/\s*svelte-\S+/g, '')} ${el.getAttribute('aria-label') ?? el.innerText.trim()}`;
			const key = el.dataset.projectId ? `${name} ${el.dataset.projectId === 'all' ? 'all' : 'one'}` : name;
			if (found.has(key) || /veil$/.test(key)) continue;
			el.scrollIntoView({ block: 'center' });
			const box = el.getBoundingClientRect();
			const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
			if (!box.width || !box.height || !top || !(el === top || el.contains(top))) continue;
			found.add(key);
			if (key === wanted) {
				el.dataset.press = 'now';
				break;
			}
		}
		return [...found];
	}, press);
}

/** Everything a press can change: the place, what is on screen, states of buttons, the scroll place, the focus. */
async function look(page: Page): Promise<string> {
	return page.evaluate(() => {
		const root = document.querySelector<HTMLElement>('.tl-root');
		const all = [...(root?.querySelectorAll<HTMLElement>('*') ?? [])];
		return JSON.stringify([
			location.href,
			root?.innerText,
			root?.dataset,
			all.map((el) => [el.dataset.testid, el.getAttribute('aria-expanded'), el.getAttribute('aria-pressed'), el.getAttribute('aria-selected')].join()).filter((s) => s !== ',,,'),
			all.map((el) => Math.round(el.scrollTop)).filter(Boolean),
			// A pressed button takes the focus even when it does nothing, so only a text field counts.
			document.activeElement?.matches('input, textarea, [contenteditable="true"]') ?? false
		]);
	});
}

/** Waits until two looks in a row are the same, so a change afterwards comes from the press. */
async function calm(page: Page): Promise<string> {
	let last = '';
	await expect
		.poll(async () => {
			const now = await look(page);
			const same = now === last;
			last = now;
			return same;
		}, { timeout: 30_000, intervals: [400] })
		.toBe(true);
	return last;
}

/** A state of the app: its address, what must be there first, and the buttons that lead on from there. */
interface Screen {
	/** Buttons count as pressed only within their area: "back" on a card is not "back" in Settings. */
	area: 'timeline' | 'card' | 'chat';
	name: string;
	query: string;
	ready: string;
	first?: string[];
}

function screensOf({ result, followUps }: Seeded): Screen[] {
	const card = `card=${result}`;
	const chat = `${card}&mode=chat`;
	const sheets = (area: 'card' | 'chat', query: string, entries: string[]): Screen[] =>
		entries.map((entry) => ({ area, name: `${area}-${entry}`, query, ready: 'tl-more', first: ['tl-more', `tl-menu-${entry}`] }));
	return [
		{ area: 'timeline', name: 'timeline', query: 'view=timeline', ready: 'tl-card-pic' },
		{ area: 'timeline', name: 'views', query: 'view=timeline&menu=view', ready: 'tl-view-menu' },
		{ area: 'timeline', name: 'plus', query: 'view=timeline&plus=1', ready: 'tl-plus-menu' },
		{ area: 'timeline', name: 'field', query: 'view=timeline&typing=1', ready: 'tl-field' },
		{ area: 'timeline', name: 'models', query: 'view=timeline&models=1', ready: 'tl-field' },
		{ area: 'card', name: 'card', query: card, ready: 'tl-more' },
		{ area: 'card', name: 'card-more', query: card, ready: 'tl-more', first: ['tl-more'] },
		{ area: 'card', name: 'card-field', query: `${card}&typing=1`, ready: 'tl-field' },
		{ area: 'chat', name: 'chat', query: chat, ready: 'tl-msg-assistant' },
		{ area: 'chat', name: 'chat-more', query: chat, ready: 'tl-more', first: ['tl-more'] },
		{ area: 'chat', name: 'chat-field', query: `${chat}&typing=1`, ready: 'tl-field' },
		...sheets('chat', chat, ['share', 'report', 'rename', 'move']),
		// Last: a pressed suggestion is sent, and the chat goes on.
		{ area: 'chat', name: 'follow-ups', query: `card=${followUps}&mode=chat`, ready: 'tl-follow-up' }
	];
}

/** Seeds the account on `page`, signs `device` in afterwards and presses everything there. */
export async function pressEveryButton(page: Page, engine: Browser, device: Device): Promise<void> {
	const started = Date.now();
	const screens = screensOf(await seed(page));
	const { context, page: on } = await signedInDevice(engine, device);
	let outside = '';
	on.on('filechooser', () => (outside = 'file choice'));
	on.on('download', () => (outside = 'download'));
	on.on('popup', () => (outside = 'new window'));
	const pressed: Record<Screen['area'], Set<string>> = { timeline: new Set(LEFT_OUT), card: new Set(LEFT_OUT), chat: new Set(LEFT_OUT) };
	const late: string[] = [];
	let count = 0;

	await test.step('a slow answer shows that it is loading, then the finished page', async () => {
		// The account has a project and no task: a tile, and a page that says so.
		for (const [view, path, finished] of [['projects', /\/v1\/projects(\?|$)/, 'tl-project-tile'], ['tasks', /\/v1\/user-tasks(\?|$)/, 'tl-tasks-none']] as const) {
			let answer = (): void => {};
			const held = new Promise<void>((resolve) => (answer = resolve));
			await on.route(path, async (route: Route) => {
				await held;
				await route.continue();
			});
			await openTimeline(on, `view=${view}&theme=light`, `tl-${view}-loading`);
			await test.info().attach(`${device.name}-loading-${view}.png`, { body: await on.screenshot(), contentType: 'image/png' });
			answer();
			await expect(on.getByTestId(`tl-${view}-loading`)).toHaveCount(0, { timeout: 60_000 });
			await expect(on.getByTestId(finished).first()).toBeVisible();
			await calm(on);
			await test.info().attach(`${device.name}-loaded-${view}.png`, { body: await on.screenshot(), contentType: 'image/png' });
			await on.unroute(path);
		}
	});

	for (const { area, name, query, ready, first } of screens) {
		const open = async (): Promise<void> => {
			await openTimeline(on, `${query}&theme=light`, ready);
			for (const id of first ?? []) await on.getByTestId(id).click();
			await calm(on);
		};
		await open();
		const todo = (await buttons(on)).filter((key) => !pressed[area].has(key));
		console.log(`[buttons] ${device.name} ${name}: ${todo.join(', ')}`);
		for (const key of todo) {
			const what = `${device.name} ${name}: ${key}`;
			if (Date.now() - started > PRESS_UNTIL_MS) {
				late.push(what);
				continue;
			}
			await test.step(what, async () => {
				pressed[area].add(key);
				await open();
				const target = on.locator('[data-press="now"]');
				// Pictures are decrypted on the device and can come a moment after the words.
				await expect
					.configure({ soft: true })
					.poll(async () => {
						await buttons(on, key);
						return target.count();
					}, { message: `${what} is still there`, timeout: 15_000 })
					.toBe(1);
				if ((await target.count()) !== 1) return;
				const before = await calm(on);
				outside = '';
				await target.click();
				count += 1;
				await expect
					.configure({ soft: true })
					.poll(async () => outside !== '' || (await look(on)) !== before, { message: `${what} does something`, timeout: 10_000 })
					.toBe(true);
				await expect.soft(on.getByTestId('tl-not-built'), `${what} shows nothing unfinished`).toHaveCount(0);
				await expect.soft(on.getByTestId(/^tl-.*loading$/), `${what} leaves its loading look`).toHaveCount(0, { timeout: 30_000 });
				await expect.soft(on.getByTestId('tl-stage'), `${what} shows words or a picture`).toHaveText(/\S{2}/, { timeout: 30_000 });
				await expect.soft(on.getByTestId('tl-stage'), `${what} finishes loading`).not.toHaveText(/Loading/, { timeout: 30_000 });
				const alerts: string[] = await on.getByRole('alert').allInnerTexts();
				console.log(`[pressed] ${what} -> ${new URL(on.url()).search || '(no address change)'} ${outside} ${alerts.join(' | ')}`.trim());
				await test.info().attach(`${device.name}-${name}-${key.replace(/[^\w-]+/g, '_').slice(0, 60)}.png`, { body: await on.screenshot(), contentType: 'image/png' });
			});
		}
	}
	await context.close();
	console.log(`[buttons] ${device.name}: pressed ${count} in ${Math.round((Date.now() - started) / 1000)} s`);
	console.log(`[not pressed] ${device.name}: ${NOT_PRESSED.join('; ')}`);
	expect(late, 'buttons the time was too short for').toEqual([]);
}
