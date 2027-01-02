/* eslint-disable @typescript-eslint/no-require-imports -- Existing E2E helpers expose CommonJS exports. */
/**
 * GET /v1/projects/chat-links on the real isolated stack: all chat and Project pairs of one
 * owner in one answer. No AI invocation and no mocked response.
 *
 * The feature is off as shipped, so the reading test needs a test source whose
 * backend_config.dev.yml has `timeline_project_chat_links: true` and the timeline allowlist
 * `["*"]`, and a run with `--data-layer rust`. The shipped source proves the refusals; the
 * reading test is not declared there, because a job with a skipped test counts as failed.
 * The 200 Projects are seeded in the disposable database, because the public routes allow
 * 30 new Projects per minute.
 */
export {};
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';

const { test, expect } = require('../helpers/cookie-audit');
const {
	createIsolatedBrowserContext,
	declareTestState,
	loginToTestAccount
} = require('../helpers/chat-test-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { naturalProjectName } = require('../helpers/project-names');
const {
	createWorkflowCliHome,
	loginWorkflowCliViaPair,
	removeWorkflowCliHome,
	runWorkflowCliJson,
	workflowApiUrl
} = require('../helpers/workflow-cli-e2e-helpers');
const { getTestAccount } = require('../signup-flow-helpers');

type Link = { hashed_project_id: string; target_id_hash: string };
type Answer = { links: Link[]; next_cursor: string | null };

const PROJECTS = 200;
const CHATS_PER_PROJECT = 5;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const sourceRoot = process.env.OPENMATES_CI_SOURCE_ROOT || path.resolve(__dirname, '../../../../..');
const base: string = workflowApiUrl();
const route = `${base}/v1/projects/chat-links`;

/** The switch as the tested source ships it to the isolated stack. */
function switchedOnForEveryone(): boolean {
	const file = path.resolve(__dirname, '../../../../../backend/config/backend_config.dev.yml');
	const flags = parse(readFileSync(file, 'utf8'))?.feature_flags ?? {};
	return (
		flags.timeline_project_chat_links === true &&
		(flags.timeline_card_details_allowlist ?? []).includes('*')
	);
}

/** Runs fixture SQL in the disposable database of this run; synthetic values only. */
function sql(text: string): string {
	if (process.env.OPENMATES_CI_ISOLATED !== '1') throw new Error('Database fixtures require isolated CI.');
	const compose =
		process.env.OPENMATES_CI_COMPOSE_FILE ||
		path.join(sourceRoot, 'test-results/ci-private/compose.json');
	return execFileSync(
		'docker',
		[
			'compose', '-f', compose, 'exec', '-T', 'cms-database', 'sh', '-c',
			'psql -q -v ON_ERROR_STOP=1 -At -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
		],
		{ cwd: sourceRoot, encoding: 'utf8', timeout: 60_000, input: text }
	).trim();
}

const pairs = (links: Link[]) => links.map((link) => `${link.hashed_project_id}:${link.target_id_hash}`);

test.describe('Project chat links', () => {
	test.setTimeout(300_000);

	// contract-test: direct surface=rest_api assertions=projects.items.chat-links
	test('are refused without a login and while the feature is off', async ({ page, playwright }: any, testInfo: any) => {
		const { email, password, otpKey } = getTestAccount();
		skipWithoutCredentials(test, email, password, otpKey);
		const signedOut = await playwright.request.newContext();
		try {
			expect((await signedOut.get(route)).status()).toBe(401);
		} finally {
			await signedOut.dispose();
		}
		if (switchedOnForEveryone()) return;
		testInfo.annotations.push({ type: 'not-run', description: 'Reading links: the feature is off in this source.' });
		await loginToTestAccount(page);
		const answer = await page.request.get(route);
		expect(answer.status()).toBe(404);
		expect((await answer.json()).detail).toBe('FEATURE_DISABLED');
	});

	if (!switchedOnForEveryone()) return;

	// contract-test: direct surface=rest_api assertions=projects.items.chat-links
	test('come in one request for 200 Projects and never cross an owner', async ({ page, browser }: any) => {
		const first = getTestAccount();
		const second = getTestAccount(2);
		skipWithoutCredentials(test, first.email, first.password, first.otpKey);
		expect(second.email, 'a second account is required').toBeTruthy();
		expect(second.email).not.toBe(first.email);
		const cliHome = createWorkflowCliHome('project-chat-links');
		const other = await createIsolatedBrowserContext(
			browser,
			declareTestState({
				browserStorage: 'fresh',
				account: 'the second test account, signed in here',
				chat: 'none opened',
				notifications: 'account defaults',
				securityReminders: 'account defaults'
			})
		);
		const run = randomUUID();
		try {
			await loginWorkflowCliViaPair(page, base, cliHome, 'PROJECT_CHAT_LINKS');
			const project = (
				await runWorkflowCliJson(
					base, cliHome,
					['projects', 'create', naturalProjectName('Kitchen renovation'), '--write-policy', 'always_ask', '--personal'],
					'create the Project'
				)
			).project.project_id as string;
			const owner = sql(`SELECT hashed_user_id FROM projects WHERE project_id = '${project}'`);
			expect(owner).toMatch(/^[0-9a-f]{64}$/);
			// A Team in which the user may only read. Seeded, because creating Teams is not under test
			// here; the role check of the route runs against these rows.
			const team = randomUUID();
			sql(`BEGIN; SET LOCAL session_replication_role = 'replica';
				INSERT INTO teams (id, team_id, hashed_team_id, status, created_by_user_hash)
				VALUES (gen_random_uuid(), '${team}', '${hash(team)}', 'active', '${owner}');
				INSERT INTO team_memberships (id, hashed_team_id, hashed_user_id, role, status)
				VALUES (gen_random_uuid(), '${hash(team)}', '${owner}', 'viewer', 'active'); COMMIT;`);

			// One link through the public route, so the stored form is the product's own.
			const chat = randomUUID();
			sql(`INSERT INTO chats (id, hashed_user_id) VALUES ('${chat}', '${owner}')`);
			const now = Math.floor(Date.now() / 1000);
			const linked = await page.request.post(`${base}/v1/projects/${project}/items`, {
				data: {
					project_item_id: randomUUID(), item_type: 'chat', target_id: chat,
					target_id_encrypted: 'c3ludGhldGlj', created_at: now, updated_at: now
				}
			});
			expect(linked.status(), await linked.text()).toBe(200);

			const seed = (column: string, hashedOwner: string, label: string, projects: number, chats: number) =>
				sql(`BEGIN; SET LOCAL session_replication_role = 'replica';
					INSERT INTO project_items (id, project_item_id, hashed_project_id, ${column},
						attached_by_user_hash, item_type, target_id_hash)
					SELECT gen_random_uuid(), gen_random_uuid()::text,
						encode(sha256(convert_to('${run}-${label}-project-' || p, 'UTF8')), 'hex'), '${hashedOwner}',
						'${owner}', 'chat',
						encode(sha256(convert_to('${run}-${label}-chat-' || p || '-' || c, 'UTF8')), 'hex')
					FROM generate_series(1, ${projects}) AS p, generate_series(1, ${chats}) AS c; COMMIT;`);
			const expected = (label: string, projects: number, chats: number) =>
				Array.from({ length: projects }, (_, p) =>
					Array.from({ length: chats }, (_, c) =>
						`${hash(`${run}-${label}-project-${p + 1}`)}:${hash(`${run}-${label}-chat-${p + 1}-${c + 1}`)}`
					)
				).flat();
			// 199 seeded Projects plus the one made through the product.
			seed('hashed_user_id', owner, 'own', PROJECTS - 1, CHATS_PER_PROJECT);
			seed('hashed_team_id', hash(team), 'team', 2, 3);
			seed('hashed_user_id', hash(`${run}-stranger`), 'stranger', 2, 2);
			seed('hashed_team_id', hash(`${run}-foreign-team`), 'foreign', 2, 2);

			const times: number[] = [];
			let answer: Answer = { links: [], next_cursor: null };
			for (let round = 0; round < 10; round++) {
				const started = performance.now();
				const response = await page.request.get(route);
				const text = await response.text();
				times.push(Math.round(performance.now() - started));
				expect(response.status(), text).toBe(200);
				answer = JSON.parse(text);
			}
			times.sort((a, b) => a - b);
			console.log(
				`PROJECT_CHAT_LINKS projects=${PROJECTS} links=${answer.links.length} requests=1 ` +
					`median_ms=${times[5]} slowest_ms=${times[9]}`
			);
			expect(Object.keys(answer).sort()).toEqual(['links', 'next_cursor']);
			expect(answer.next_cursor).toBeNull();
			for (const link of answer.links) {
				expect(Object.keys(link).sort()).toEqual(['hashed_project_id', 'target_id_hash']);
			}
			const own = pairs(answer.links);
			expect(new Set(own).size).toBe(own.length);
			expect(new Set(answer.links.map((link) => link.hashed_project_id)).size).toBe(PROJECTS);
			expect([...own].sort()).toEqual(
				[...expected('own', PROJECTS - 1, CHATS_PER_PROJECT), `${hash(project)}:${hash(chat)}`].sort()
			);
			expect(times[5], 'one answer must stay far below the 50 seconds of single requests').toBeLessThan(2000);

			const teamAnswer = await page.request.get(`${route}?team_id=${team}`);
			expect(teamAnswer.status(), await teamAnswer.text()).toBe(200);
			expect(pairs((await teamAnswer.json()).links).sort()).toEqual(expected('team', 2, 3).sort());

			// A cursor continues after the pair it names; an unusable one is refused, never empty.
			const middle = own[499];
			const rest = await page.request.get(`${route}?cursor=${middle}`);
			expect(pairs((await rest.json()).links)).toEqual(own.slice(500));
			const bad = await page.request.get(`${route}?cursor=not-a-cursor`);
			expect(bad.status()).toBe(400);
			expect((await bad.json()).detail).toBe('INVALID_CURSOR');

			const otherPage = await other.newPage();
			await loginToTestAccount(otherPage, undefined, undefined, { credentials: second });
			const theirs = await otherPage.request.get(route);
			expect(theirs.status(), await theirs.text()).toBe(200);
			const known = new Set([...own, ...expected('team', 2, 3)]);
			expect(pairs((await theirs.json()).links).filter((pair) => known.has(pair))).toEqual([]);
			const refused = await otherPage.request.get(`${route}?team_id=${team}`);
			expect(refused.status()).toBe(403);
			expect(await refused.json()).toEqual({ detail: 'TEAM_PERMISSION_DENIED' });
		} finally {
			await other.close();
			removeWorkflowCliHome(cliHome);
		}
	});
});
