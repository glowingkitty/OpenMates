/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers expose CommonJS exports. */
/**
 * Seeds the real signed-in test account for the project, task and workflow screens of
 * /dev/timeline: through the npm CLI and the current app, never by faking an answer.
 *
 * Two functions, because CI keeps the environments apart: the chat needs the committed
 * reply fixtures (group ai_committed_fixtures), a workflow run with the forecast needs the
 * open weather provider and the workflow queue (group workflow_weather). Without `run` the
 * workflow is only created and switched on, which works in both.
 */
import type { Page } from '@playwright/test';

const { expect } = require('../../helpers/cookie-audit');
const { withMockMarker } = require('../../signup-flow-helpers');
const { runPairedSdk } = require('../../helpers/persisted-chat-fixture');
const {
	createWorkflowCliHome,
	loginWorkflowCliViaPair,
	removeWorkflowCliHome,
	runWorkflowCliJson,
	waitForWorkflowRunStatus,
	workflowApiUrl,
	writeWorkflowYaml
} = require('../../helpers/workflow-cli-e2e-helpers');

type Json = Record<string, unknown>;
type Cli = (args: string[], label: string, ms?: number) => Promise<Json>;
/** More to create with the same CLI sign-in. */
export type SeedMore = (cli: Cli, apiUrl: string, home: string, chatId: string) => Promise<void>;

export const PROJECT_NAME = 'Kitchen renovation';
/** A program file, which the app's own Create menu cannot make. */
export const CODE_FILE = 'tile_count.py';
export const FLOW_TITLE = 'Rain check before the bike ride';
/** A title that fills the picture of its card. */
export const LONG_FLOW_TITLE = 'Every morning a short overview of the appointments';

export interface ProjectSeed {
	projectId: string;
	chatId: string;
	doingTaskId: string;
}

/** The id in a CLI answer, whether the record is nested under its kind or at the top. */
function idOf(json: Json, kind: string): string {
	const inner = (json[kind] ?? json) as Json;
	const id = inner[`${kind}_id`] ?? inner[`${kind}Id`] ?? inner.id ?? json[`${kind}_id`] ?? json[`${kind}Id`];
	if (typeof id !== 'string' || !id) throw new Error(`no ${kind} id in ${Object.keys(json).join(',')}`);
	return id;
}

const WEEKDAY_FLOW = `
title: ${FLOW_TITLE}
start_when:
  schedule:
    type: daily
    time: "07:00"
    timezone: Europe/Berlin
steps:
  - id: forecast
    use_app_skill: weather.forecast
    input: {location: Berlin, days: 1, timezone: Europe/Berlin}
  - id: rain_check
    check:
      left: $nodes.forecast.output.rain_expected
      op: eq
      right: true
  - id: report
    send_chat_message:
      title: Rain today
      message: "Berlin weather: {{steps.forecast.rain_summary}}"
      blocks:
        - id: weather
          source: $nodes.forecast.output.rain_summary
`;

/** Creates one entry from the open Files tab's Create menu, in the folder that is open there. */
async function createEntry(page: Page, kind: 'folder' | 'document' | 'sheet', name: string): Promise<void> {
	await page.getByTestId('project-folder-create-menu-button').click();
	await page.getByTestId(`project-create-${kind}`).first().click();
	await page.getByTestId('project-create-name-input').fill(name);
	const path = kind === 'folder' ? /\/v1\/projects\/[^/]+\/folders$/ : /\/v1\/projects\/[^/]+\/upload-embed$/;
	const stored = page.waitForResponse((r) => r.request().method() === 'POST' && path.test(new URL(r.url()).pathname), {
		timeout: 30_000
	});
	await page.getByTestId('project-create-name-submit').click();
	expect((await stored).ok(), `${name} should be stored`).toBe(true);
	const card = page.getByTestId(kind === 'folder' ? 'project-folder-card' : 'project-item-card');
	await expect(card.filter({ hasText: name }).first()).toBeVisible({ timeout: 30_000 });
}

/**
 * `chats new --project` only gives the reply the Project's context, and the app's own picker
 * lists only Projects that already hold a chat; the client files the first chat there.
 */
function addChatToProject(apiUrl: string, home: string, projectId: string, chatId: string): void {
	runPairedSdk(apiUrl, home, `
		const project=(await client.getProject(input.projectId,{personal:true})).project;
		const key=await client.decryptProjectKey(project,{personal:true}), timestamp=Math.floor(Date.now()/1000);
		await client.createProjectItem(input.projectId,{project_item_id:randomUUID(),item_type:'chat',target_id:input.chatId,folder_id:null,
			target_id_encrypted:await encrypt(input.chatId,key),encrypted_display_name:await encrypt('Capital of Germany',key),encrypted_note:await encrypt('',key),
			encrypted_metadata:await encrypt('{}',key),created_at:timestamp,updated_at:timestamp,position:timestamp},{personal:true});
		process.stdout.write('{}');
	`, { projectId, chatId });
}

/**
 * Stores one file in a Project as the app does it: encrypted here, with a key only the Project's
 * key opens. For files the app's own Create menu cannot make.
 */
function addFileToProject(
	apiUrl: string,
	home: string,
	projectId: string,
	file: { name: string; type: string; content: Json; metadata?: Json }
): void {
	runPairedSdk(apiUrl, home, `
		const {createHash}=require('node:crypto'), sha=(value)=>createHash('sha256').update(value).digest('hex');
		const project=(await client.getProject(input.projectId,{personal:true})).project;
		const key=await client.decryptProjectKey(project,{personal:true}), created_at=Math.floor(Date.now()/1000), updated_at=created_at;
		const {file}=input, id=randomUUID(), fileKey=randomBytes(32), content=JSON.stringify({status:'finished',...file.content});
		const answer=await client.http.post('/v1/projects/'+input.projectId+'/upload-embed',{
			embed:{embed_id:id,encrypted_type:await encrypt(file.type,fileKey),status:'finished',encrypted_content:await encrypt(content,fileKey),
				encrypted_text_preview:await encrypt(file.name,fileKey),content_hash:sha(content),created_at,updated_at,encryption_mode:'client',is_private:true,is_shared:false},
			embed_keys:[{hashed_embed_id:sha(id),key_type:'master',encrypted_embed_key:await encrypt(fileKey,client.getMasterKeyBytes()),created_at},
				{hashed_embed_id:sha(id),key_type:'project',hashed_project_id:sha(input.projectId),encrypted_embed_key:await encrypt(fileKey,key),created_at}],
			item:{project_item_id:randomUUID(),folder_id:null,item_type:'embed',target_id:id,target_id_encrypted:await encrypt(id,key),
				encrypted_display_name:await encrypt(file.name,key),encrypted_note:await encrypt('',key),
				encrypted_metadata:await encrypt(JSON.stringify({embed_type:file.type,...file.metadata}),key),created_at,updated_at,position:created_at}
		},client.getCliRequestHeaders());
		if(!answer.ok) throw new Error('not stored');
		process.stdout.write('{}');
	`, { projectId, file });
}

/** Opens the Project's Files tab afresh (a new file opens its viewer on top of it). */
async function openFiles(page: Page, projectId: string): Promise<void> {
	await page.goto(`${process.env.PLAYWRIGHT_TEST_BASE_URL || ''}/projects/${encodeURIComponent(projectId)}`);
	await expect(page.getByTestId('project-workspace-header')).toBeVisible({ timeout: 60_000 });
	await page.getByTestId('project-tab-folders').click();
	await expect(page.getByTestId('project-folders-panel')).toBeVisible({ timeout: 30_000 });
}

/** Signs the CLI in as the account on `page` (logging in first), runs `work`, removes the CLI home. */
async function withCli<T>(page: Page, label: string, work: (cli: Cli, apiUrl: string, home: string) => Promise<T>): Promise<T> {
	const apiUrl = workflowApiUrl();
	const home = createWorkflowCliHome(label);
	try {
		await loginWorkflowCliViaPair(page, apiUrl, home, label);
		// An open web app of the same account takes part in every reply, and the CLI then waits
		// for an answer it never gets. The session stays in this tab.
		await page.goto('about:blank');
		return await work((args, step, ms = 120_000) => runWorkflowCliJson(apiUrl, home, args, step, ms), apiUrl, home);
	} finally {
		removeWorkflowCliHome(home);
	}
}

/** Two Projects, one with files, a folder and a chat, and a task in every column. `also` creates more
 * with the same CLI sign-in: the account cannot be signed in again on a page that already is. */
export async function seedProjectsAndTasks(
	page: Page,
	also?: SeedMore
): Promise<ProjectSeed> {
	const seed = await withCli(page, 'timeline-projects-tasks', async (cli, apiUrl, home) => {
		const create = (name: string) => cli(['projects', 'create', name, '--write-policy', 'always_ask', '--personal'], name);
		const projectId = idOf(await create(PROJECT_NAME), 'project');
		await create('Garden plan');
		const question = withMockMarker('What is the capital of Germany?', 'chat_flow_capital');
		const chat = async (): Promise<string> => {
			const id = idOf(await cli(['chats', 'new', question, '--project', projectId], 'chat', 180_000), 'chat');
			addChatToProject(apiUrl, home, projectId, id);
			return id;
		};
		// A second chat beside it, so opening one shows what its neighbour does.
		await chat();
		const chatId = await chat();
		const task = async (title: string, ...extra: string[]): Promise<string> =>
			idOf(await cli(['tasks', 'create', '--title', title, '--assign', 'user', '--project', projectId, ...extra], title), 'task');
		await task('Choose the worktop');
		await task('Ask for a second plumber offer');
		// Not `tasks start`: that would start the AI on it.
		const doingTaskId = await task('Measure the kitchen walls', '--chat', chatId, '--status', 'in_progress');
		await cli(['tasks', 'done', await task('Collect photos of the old kitchen')], 'finish task');
		addFileToProject(apiUrl, home, projectId, {
			name: CODE_FILE,
			type: 'code-code',
			content: {
				type: 'code',
				app_id: 'code',
				skill_id: 'code',
				code: 'import math\n\ndef tiles_needed(wall_m2, tile_cm):\n    per_tile = (tile_cm / 100) ** 2\n    return math.ceil(wall_m2 / per_tile * 1.1)\n\nprint(tiles_needed(12.5, 20))\n',
				language: 'python',
				filename: CODE_FILE
			}
		});
		await also?.(cli, apiUrl, home, chatId);
		return { projectId, chatId, doingTaskId };
	});
	await openFiles(page, seed.projectId);
	await createEntry(page, 'document', 'Shopping list');
	await openFiles(page, seed.projectId);
	await createEntry(page, 'sheet', 'Budget');
	await openFiles(page, seed.projectId);
	await createEntry(page, 'folder', 'Quotes');
	await page.getByTestId('project-folder-card').filter({ hasText: 'Quotes' }).first().click();
	await expect(page.getByTestId('project-folders-panel').getByRole('heading', { name: 'Quotes' })).toBeVisible({ timeout: 30_000 });
	await createEntry(page, 'document', 'Plumber offer');
	return seed;
}

const MORE_PROJECTS = [
	'Balcony plants', 'Bike repair', 'Birthday dinner', 'Book club', 'Choir concert', 'Family photos', 'Flat hunting', 'French lessons',
	'Hallway shelves', 'Hiking in autumn', 'Holiday in Denmark', 'Home insurance', 'Job applications', 'Language exchange', 'Moving house',
	'Music lessons', 'Neighbourhood party', 'Old laptop', 'Recipes to try', 'Running plan', 'School project', 'Tax return', 'Weekend market',
	'Winter clothes'
];

/** Two dozen more Projects that each hold the chat, as an account has after a while. Returns how many. */
export async function createMoreProjects(cli: Cli, apiUrl: string, home: string, chatId: string): Promise<number> {
	for (const name of MORE_PROJECTS) {
		const project = idOf(await cli(['projects', 'create', name, '--write-policy', 'always_ask', '--personal'], name), 'project');
		addChatToProject(apiUrl, home, project, chatId);
	}
	return MORE_PROJECTS.length;
}

/** The daily workflow, still switched off. Returns its id. */
export async function createWorkflow(cli: Cli, home: string): Promise<string> {
	const file = writeWorkflowYaml(home, 'rain.yml', WEEKDAY_FLOW);
	return idOf(await cli(['workflows', 'create', '--file', file], 'workflow'), 'workflow');
}

/** One switched-on daily workflow; with `run` also one finished real run. Returns its id.
 * `whileOpen` may show the workflow on `page` and move its daily time from the CLI meanwhile. */
export async function seedWorkflow(
	page: Page,
	options: { run: boolean; whileOpen?: (workflowId: string, setTime: (time: string) => Promise<void>) => Promise<void> }
): Promise<string> {
	return withCli(page, 'timeline-workflow', async (cli, apiUrl, home) => {
		const workflowId = await createWorkflow(cli, home);
		if (options.run) {
			const run = await cli(['workflows', 'run', workflowId, '--idempotency-key', `${workflowId}-seed`], 'run');
			await waitForWorkflowRunStatus(apiUrl, home, workflowId, run.id, ['completed'], 'seed run');
		}
		await cli(['workflows', 'enable', workflowId], 'enable');
		await options.whileOpen?.(workflowId, async (time) => {
			const edited = writeWorkflowYaml(home, 'rain-edited.yml', WEEKDAY_FLOW.replace('"07:00"', `"${time}"`));
			await cli(['workflows', 'update', workflowId, '--file', edited], `move to ${time}`);
		});
		return workflowId;
	});
}

export interface NextSeed {
	workflowId: string;
	/** Planned workflow with a long title. */
	longWorkflowId: string;
	taskId: string;
	chatId: string;
	/** Reminder that comes back into `chatId`. */
	chatReminderId: string;
	/** Reminder that will open a new chat, so it has no chat yet. */
	looseReminderId: string;
	/** Reminder that is one long word. */
	wordReminderId: string;
}

/** One of everything the "Next" section can show: two planned workflow runs, a due task, three reminders. */
export async function seedNext(page: Page): Promise<NextSeed> {
	const apiUrl = workflowApiUrl();
	const made = await withCli(page, 'timeline-next', async (cli, api, home) => {
		const projectId = idOf(await cli(['projects', 'create', PROJECT_NAME, '--write-policy', 'always_ask', '--personal'], 'project'), 'project');
		const question = withMockMarker('What is the capital of Germany?', 'chat_flow_capital');
		const chatId = idOf(await cli(['chats', 'new', question, '--project', projectId], 'chat', 180_000), 'chat');
		addChatToProject(api, home, projectId, chatId);
		const due = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
		const taskId = idOf(
			await cli(['tasks', 'create', '--title', 'Order the worktop', '--assign', 'user', '--project', projectId, '--due', due], 'due task'),
			'task'
		);
		const file = writeWorkflowYaml(home, 'rain.yml', WEEKDAY_FLOW);
		const workflowId = idOf(await cli(['workflows', 'create', '--file', file], 'workflow'), 'workflow');
		await cli(['workflows', 'enable', workflowId], 'enable');
		// Five minutes later, so the first one stays the soonest.
		const longFile = writeWorkflowYaml(home, 'long.yml', WEEKDAY_FLOW.replace(FLOW_TITLE, LONG_FLOW_TITLE).replace('"07:00"', '"07:05"'));
		const longWorkflowId = idOf(await cli(['workflows', 'create', '--file', longFile], 'long workflow'), 'workflow');
		await cli(['workflows', 'enable', longWorkflowId], 'enable long workflow');
		return { chatId, taskId, workflowId, longWorkflowId };
	});
	const remind = async (prompt: string, hours: number, target: Json): Promise<string> => {
		const answer = await page.request.post(`${apiUrl}/v1/apps/reminder/skills/set-reminder`, {
			data: {
				prompt,
				trigger_type: 'specific',
				timezone: 'UTC',
				trigger_datetime: new Date(Date.now() + hours * 3_600_000).toISOString(),
				response_type: 'simple',
				...target
			}
		});
		expect(answer.ok(), await answer.text()).toBe(true);
		const id = (((await answer.json()) as Json).data as Json | undefined)?.reminder_id;
		if (typeof id !== 'string') throw new Error(`no reminder id for "${prompt}"`);
		return id;
	};
	return {
		...made,
		chatReminderId: await remind('Call the plumber back', 30, { target_type: 'existing_chat', chat_id: made.chatId }),
		looseReminderId: await remind('Water the plants on the balcony and in the stairwell', 50, { target_type: 'new_chat', new_chat_title: 'Plants' }),
		wordReminderId: await remind('Weihnachtsgeschenkverpackungsstation', 52, { target_type: 'new_chat', new_chat_title: 'Presents' })
	};
}
