/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers use CommonJS. */
// proof-video: not_required reason=cli_catalog_source_capture_for_editorial_review
// contract-test-file: tooling
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { TestInfo } from '@playwright/test';

const { test, expect } = require('./helpers/cookie-audit');
const { inRealInferenceCi, requireRealInference } = require('./helpers/real-inference-guard');
const { realInferenceModel, readModelProviderReceipt } = require('./helpers/real-inference-model');
const { parseJson, pickString } = require('./helpers/cli-native-fixtures');
const { deriveApiUrl, runCli } = require('./helpers/cli-test-helpers');
const { createWorkflowCliHome, loginWorkflowCliViaPair, removeWorkflowCliHome, workflowCliEnv } = require('./helpers/workflow-cli-e2e-helpers');

const examples = [
	['calendar.calendar_event', 'neighborhood-seed-swap-event',
		'Make an add-to-calendar card for a neighborhood seed swap on May 15, 2027, from 10 to 11:30 a.m. in Berlin time at the fictional Linden Community Garden. It is an event suggestion I can download and share.'],
	['slides.deck', 'balcony-herbs-starter-slides',
		'Create a polished three-slide presentation for first-time balcony gardeners. Cover three forgiving herbs, a simple watering routine, and one practical starting checklist. Use a warm cream and leaf-green theme.'],
	['slides.template', 'library-workshop-slide-template',
		'Create a reusable slide template I can save for library workshops, with a quiet blue and cream theme and a sample for each layout. Use original placeholder content suitable for a library.'],
	['tasks.task', 'community-repair-cafe-checklist-task',
		'Create one task for me to draft a safety and supplies checklist for a fictional neighborhood repair café. Include three concrete acceptance criteria and leave it unassigned to the assistant.'],
	['tv.tv_movie', 'fictional-last-tram-movie-card',
		'Draft an original fictional movie result card for The Last Tram Home, a 94-minute Portuguese mystery about a conductor who keeps finding lost letters. Include a short synopsis and fictional cast and crew. Clearly label it as a fictional draft.'],
	['tv.tv_series', 'fictional-lighthouse-season-series-card',
		'Draft an original fictional TV-series result card for The Lighthouse Post, a six-episode family mystery set on a quiet island. Include a short synopsis and sample season details. Clearly label it as a fictional draft.'],
	['videos.rendered_video', 'seed-swap-animated-invitation',
		'Render a six-second animated invitation video for a fictional neighborhood seed swap. Use editable animation source, a cream background, simple moving green seed shapes, and the original text Seed Swap and Bring seeds or just curiosity. Use typography and shapes only, with no external media, music or logos.'],
] as const;

test.describe.configure({ retries: 0 });

test('capture real CLI content catalog examples for editorial review', async ({ page }: { page: any }, testInfo: TestInfo) => {
	expect(inRealInferenceCi(), 'source chats must use a disposable isolated account').toBe(true);
	const baseUrl = process.env.PLAYWRIGHT_TEST_BASE_URL ?? '';
	requireRealInference('Release catalog source chats', baseUrl);
	testInfo.setTimeout(2_700_000);
	const apiUrl = process.env.PLAYWRIGHT_TEST_API_URL || deriveApiUrl(baseUrl);
	const home = createWorkflowCliHome('release-catalog-sources');
	const run = (args: string[], timeout = 60_000) => runCli(apiUrl, args, timeout, {
		useApiKey: false, record: false, env: workflowCliEnv(apiUrl, home)
	});
	const root = resolve(process.cwd(), '../../..');
	const failures: string[] = [];
	try {
		await loginWorkflowCliViaPair(page, apiUrl, home, 'release-catalog-sources');
		const identity = await run(['whoami', '--json']);
		expect(identity.code, 'paired CLI session is readable').toBe(0);
		const model = realInferenceModel('simple');
		const settings = await page.request.post(`${apiUrl}/v1/settings/ai-model-defaults`, {
			headers: { Origin: baseUrl },
			data: {
				default_ai_model_simple: model.cliId,
				default_ai_model_complex: model.cliId,
				default_ai_model_most_demanding: model.cliId,
			},
		});
		expect(settings.ok(), `the keyed lane model must save (HTTP ${settings.status()})`).toBe(true);
		for (const [catalogKey, slug, prompt] of examples) {
			await test.step(slug, async () => {
				let id = '';
				let phase = 'send';
				try {
					const before = readModelProviderReceipt(model);
					const sent = await run(['chats', 'new', prompt, '--slug', slug, '--personal',
						'--response-timeout-seconds', '180', '--json'], 210_000);
					const after = readModelProviderReceipt(model);
					const calls = after.directCalls - before.directCalls;
					const billing = after.billingFailures - before.billingFailures;
					const fallback = after.openRouterRequests - before.openRouterRequests;
					console.log(`Catalog source ${slug}: ${after.provider}, ${calls} direct requests, ${billing} billing errors, ${fallback} fallback attempts`);
					const result = parseJson(sent);
					id = pickString(result, ['chatId', 'chat_id']);
					if (billing !== 0 || fallback !== 0 || calls < 1) {
						phase = `provider receipt (${calls} requests, ${billing} billing errors, ${fallback} fallback attempts)`;
						throw new Error('No direct provider receipt');
					}
					if (sent.code !== 0 || !id || result?.status !== 'completed') {
						phase = `send (exit ${sent.code}, ${Math.round(sent.durationMs)} ms)`;
						throw new Error('No saved reply');
					}
					const saved = await run(['chats', 'show', id, '--personal', '--json']);
					const messages: Array<{role?: string; modelName?: string; model_name?: string}> = parseJson(saved)?.messages ?? [];
					const assistant = messages.findLast(({ role }) => role === 'assistant');
					if (saved.code !== 0 || !model.generatedBy.test(assistant?.modelName ?? assistant?.model_name ?? '')) {
						phase = 'persisted assistant model';
						throw new Error('Saved reply did not use the protected lane model');
					}
					if (catalogKey === 'videos.rendered_video') {
						phase = 'rendered media';
						const directory = testInfo.outputPath('video-output');
						const downloaded = await run(['chats', 'files', id, '--download',
							'--output', directory, '--json'], 120_000);
						if (downloaded.code !== 0) throw new Error('No rendered output');
						const video = readdirSync(directory, { recursive: true, withFileTypes: true })
							.find((file) => file.isFile() && file.name.endsWith('.mp4'));
						if (!video) throw new Error('No MP4');
						const bytes = readFileSync(resolve(video.parentPath, video.name));
						if (bytes.length > 10_000_000 || bytes.subarray(4, 8).toString() !== 'ftyp') throw new Error('Invalid MP4');
						await testInfo.attach('seed-swap-rendered-video', { body: bytes, contentType: 'video/mp4' });
					}
					phase = 'share';
					const shared = await run(['chats', 'share', id, '--expires', '3600', '--json']);
					if (shared.code !== 0) throw new Error('CLI share failed');
					const shareUrl = pickString(parseJson(shared), ['url', 'shareUrl', 'share_url']);
					if (!shareUrl) throw new Error('No share URL');
					phase = 'scaffold';
					execFileSync(process.execPath, ['scripts/create-example-chat-from-share.mjs', shareUrl,
						'--slug', slug, '--api-base', apiUrl, '--normalize-leading-model-selection', '--featured', 'false'], {
						cwd: root, env: { ...process.env, OPENMATES_API_BASE: apiUrl },
						stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000
					});
					const data = readFileSync(resolve(root, 'frontend/packages/ui/src/demo_chats/data/example_chats', `${slug}.ts`), 'utf8');
					const source = readFileSync(resolve(root, 'frontend/packages/ui/src/i18n/sources/example_chats', `${slug.replaceAll('-', '_')}.yml`), 'utf8');
					phase = 'validate';
					execFileSync('python3', ['-c', [
						'import sys',
						'from scripts.audit_example_chats import audit_static_source, has_visible_content_embed_reference, iter_embed_blocks, load_content_catalog, parse_embed_content, toon_value',
						'key, slug = sys.argv[1:]',
						'data = sys.stdin.read()',
						'assert not audit_static_source(slug, data)',
						'assert has_visible_content_embed_reference(data, load_content_catalog()[key])',
						'if key == "videos.rendered_video":',
						'    assert any(toon_value(content, "app_id") == "videos" and toon_value(content, "skill_id") == "create" for content in map(parse_embed_content, iter_embed_blocks(data)))',
					].join('\n'), catalogKey, slug], { cwd: root, input: data, stdio: ['pipe', 'pipe', 'pipe'] });
					if (/X-Amz-Signature|#key=|127\.0\.0\.1|localhost/i.test(data + source)) throw new Error('Private URL');
					await testInfo.attach(`${slug}.ts`, { body: data, contentType: 'text/plain' });
					await testInfo.attach(`${slug}.yml`, { body: source, contentType: 'text/plain' });
				} catch {
					// Underlying CLI output and the share fragment belong to the isolated account.
					failures.push(`${slug} failed at ${phase}`);
				} finally {
					if (id) {
						const deleted = await run(['chats', 'delete', id, '--yes', '--personal']);
						if (deleted.code !== 0) failures.push(`${slug} cleanup failed`);
					}
				}
			});
			if (failures.some((failure) => /failed at (send|provider receipt)/.test(failure))) break;
		}
	} finally {
		removeWorkflowCliHome(home);
	}
	expect(failures).toEqual([]);
});
