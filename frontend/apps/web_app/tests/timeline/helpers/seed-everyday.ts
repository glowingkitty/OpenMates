/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers expose CommonJS exports. */
/**
 * The default account of the timeline comparisons: the everyday text chats (everyday-chats.ts) and,
 * between them, one chat with a real result of each kind (seed-picture-chats.ts), some filed into
 * projects, over today and the eight weeks before.
 *
 * Real: every chat, result, project and filing is encrypted and stored by the product's own client.
 * Not real: the times. The product cannot backdate a chat, so they are set in the disposable test
 * database (isolated-chat-dates.ts); a report on this account has to say so. Only a device that
 * signs in afterwards reads them.
 */
import type { Page } from '@playwright/test';
import type { EverydayChat, EverydayProject } from './everyday-chats';
import type { PictureChat, PictureKind } from './seed-picture-chats';

const { randomUUID } = require('node:crypto');
const { runPairedSdk } = require('../../helpers/persisted-chat-fixture');
const { runWorkflowCliJson } = require('../../helpers/workflow-cli-e2e-helpers');
const { EVERYDAY_CHATS, EVERYDAY_PROJECTS } = require('./everyday-chats');
const { seedPictureChats } = require('./seed-picture-chats');
const { storeFinishedChats } = require('./store-finished-chats');
const { setChatTimes, storedChatTimes } = require('./isolated-chat-dates');

const KINDS: PictureKind[] = ['image', 'web', 'chart', 'map', 'document', 'video', 'image_search'];
const PROJECT_OF_KIND: Partial<Record<PictureKind, EverydayProject>> = {
	web: 'Garden plan',
	document: 'Garden plan',
	map: 'Reise nach Portugal'
};
const TODAY = 8;
const SPAN_DAYS = 56;

export interface SeededChat {
	id: string;
	title: string;
	project: EverydayProject | '';
	kind: PictureKind;
	answered: boolean;
	/** Unix seconds. */
	at: number;
}

export interface EverydayAccount {
	/** Oldest first. */
	chats: SeededChat[];
	/** Project name to id. */
	projects: Record<string, string>;
}

/** Time of the chat `i` places before the newest one: a handful today, then thinning out over the weeks. */
function timeOf(i: number, count: number, now: number): number {
	if (i < TODAY) return now - 60 * (4 + 7 * i * i);
	const days = 1 + Math.floor(((i - TODAY) / Math.max(1, count - TODAY)) ** 1.5 * SPAN_DAYS);
	const day = new Date((now - days * 86_400) * 1000);
	day.setUTCHours(8 + ((i * 5) % 13), (i * 17) % 60, 0, 0);
	return Math.floor(day.getTime() / 1000);
}

interface ProjectAnswer {
	id?: string;
	project_id?: string;
	project?: { id?: string; project_id?: string };
}

function projectId(answer: ProjectAnswer): string {
	const id = answer.project?.project_id ?? answer.project?.id ?? answer.project_id ?? answer.id;
	if (typeof id !== 'string' || !id) throw new Error(`No project id in ${Object.keys(answer).join(', ')}`);
	return id;
}

/** Files chats into a project the way the web app does; giving a project when asking does not do that. */
export function fileInto(apiUrl: string, home: string, project: string, chats: Pick<SeededChat, 'id' | 'title' | 'at'>[]): void {
	const { filed } = runPairedSdk(
		apiUrl,
		home,
		`
		const project = (await client.getProject(input.project, { personal: true })).project;
		const key = await client.decryptProjectKey(project, { personal: true });
		for (const chat of input.chats) {
			await client.createProjectItem(input.project, {
				project_item_id: randomUUID(), item_type: 'chat', target_id: chat.id, folder_id: null,
				target_id_encrypted: await encrypt(chat.id, key), encrypted_display_name: await encrypt(chat.title, key),
				encrypted_note: await encrypt('', key), encrypted_metadata: await encrypt('{}', key),
				created_at: chat.at, updated_at: chat.at, position: chat.at
			}, { personal: true });
		}
		process.stdout.write(JSON.stringify({ filed: input.chats.length }));
	`,
		{ project, chats: chats.map(({ id, title, at }) => ({ id, title, at })) }
	);
	if (filed !== chats.length) throw new Error(`Filed ${filed} of ${chats.length} chats into a project.`);
}

/**
 * Seeds the account signed in on `page`. `texts` is the number of text chats (default: each once);
 * beyond the set the texts come again, for tests that need many chats. `page` is left on another
 * address; measure and take pictures on a device that signs in afterwards.
 */
export async function seedEveryday(page: Page, options: { texts?: number } = {}): Promise<EverydayAccount> {
	const started = Date.now();
	const now = Math.floor(started / 1000);
	const texts = options.texts ?? EVERYDAY_CHATS.length;
	const count = texts + KINDS.length;
	const every = Math.floor(count / KINDS.length);
	const chats: SeededChat[] = [];
	const stored: (EverydayChat & { id: string; at: number })[] = [];
	const pictureTimes: number[] = [];
	for (let i = 0, text = 0; i < count; i++) {
		const at = timeOf(count - 1 - i, count, now);
		// Every so many chats one with a result, so any screen of the account is mostly text.
		const kind = i % every === every - 3 ? KINDS[pictureTimes.length] : undefined;
		if (kind) {
			pictureTimes.push(at);
			chats.push({ id: '', title: '', project: PROJECT_OF_KIND[kind] ?? '', kind, answered: true, at });
			continue;
		}
		const source: EverydayChat = EVERYDAY_CHATS[text++ % EVERYDAY_CHATS.length];
		const id = randomUUID();
		stored.push({ ...source, id, at });
		chats.push({ id, title: source.title, project: source.project, kind: 'none', answered: !!source.answer, at });
	}
	if (pictureTimes.length !== KINDS.length) throw new Error(`Placed ${pictureTimes.length} of ${KINDS.length} chats with a result.`);

	const pictures: PictureChat[] = await seedPictureChats(page, { kinds: KINDS, at: (i: number) => pictureTimes[i] });
	for (const made of pictures) Object.assign(chats.find((chat) => chat.kind === made.kind) as SeededChat, { id: made.chatId, title: made.title });
	const picturesDone = Date.now();

	const projects: Record<string, string> = {};
	await storeFinishedChats(
		page,
		stored.map((chat) => ({ ...chat, summary: chat.summary || undefined, embeds: [] })),
		async (apiUrl: string, home: string) => {
			for (const name of EVERYDAY_PROJECTS as EverydayProject[]) {
				const args = ['projects', 'create', name, '--write-policy', 'always_ask', '--personal'];
				projects[name] = projectId(await runWorkflowCliJson(apiUrl, home, args, `project ${name}`, 90_000));
				fileInto(apiUrl, home, projects[name], chats.filter((chat) => chat.project === name));
			}
		}
	);
	const textsDone = Date.now();

	const times = Object.fromEntries(chats.map((chat) => [chat.id, chat.at]));
	const days = await setChatTimes(times);
	// A late background job of the storing must not have put its own time back.
	await new Promise((resolve) => setTimeout(resolve, 10_000));
	const kept: Record<string, number> = storedChatTimes(Object.keys(times));
	const moved = chats.filter((chat) => kept[chat.id] !== chat.at);
	if (moved.length) throw new Error(`The server changed the time of ${moved.length} chats again: ${moved.map((c) => c.title).join(', ')}`);
	console.log(
		`[timeline-everyday] ${JSON.stringify({
			chats: chats.length, texts: stored.length, withoutAnswer: chats.filter((c) => !c.answered).length, results: KINDS,
			projects: Object.keys(projects).length, inProjects: chats.filter((c) => c.project).length, days,
			resultsMs: picturesDone - started, textsAndProjectsMs: textsDone - picturesDone, datesSetInTestDatabase: true
		})}`
	);
	return { chats, projects };
}
