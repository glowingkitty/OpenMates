/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers use CommonJS. */
/**
 * The way of a picture and a short title for an older chat, in the disposable isolated stack:
 * the API's own step, the finished container of the timeline service, the data service with its
 * limits and the real tables. Only the model is a stand-in that counts how often it is asked, so
 * no provider is reached and nothing is paid. Needs the Rust data layer (--data-layer rust).
 * Spec: specifications/features/timeline-older-chats/specification.yml
 */
export {};
const { test, expect } = require('./helpers/cookie-audit');
const { execFileSync } = require('node:child_process');
const { randomBytes, randomUUID } = require('node:crypto');
const { existsSync, readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { createSignupLogger, createStepScreenshotter } = require('./signup-flow-helpers');
const { loginToTestAccount } = require('./helpers/chat-test-helpers');

const ROOT = path.resolve(__dirname, '../../../..');
const COMPOSE = path.join(ROOT, 'test-results/ci-private/compose.json');
const OVERLAY = path.join(ROOT, 'test-results/ci-private/timeline-service.json');
const SERVICE = 'timeline-service';
const PRIVATE = 'umbrella-synthetic-words';

type Answer = Record<string, unknown>;
interface Ask { chat_id: string; retry?: boolean; empty?: boolean }

function compose(args: string[], input = '', timeout = 120_000): string {
	return execFileSync('docker', ['compose', '-f', COMPOSE, '-f', OVERLAY, ...args], {
		cwd: ROOT, input, encoding: 'utf8', timeout, maxBuffer: 32 * 1024 * 1024
	});
}

function sql(statement: string): string {
	return compose(['exec', '-T', 'cms-database', 'sh', '-c',
		'psql -v ON_ERROR_STOP=1 -qAt -U "$POSTGRES_USER" -d "$POSTGRES_DB"'], statement).trim();
}

/** Runs inside the API's container: its own code, with a stand-in for the model and the device. */
const PROGRAM = `
import asyncio, hashlib, json, os, sys, time, uuid
from backend.apps.ai.llm_providers import anthropic_client
from backend.apps.ai.llm_providers.anthropic_shared import (
    AnthropicUsageMetadata, ParsedAnthropicToolCall, UnifiedAnthropicResponse)
from backend.core.api.app.services.cache import CacheService
from backend.core.api.app.services.chat_timeline import answer_timeline_card
from backend.core.api.app.services.directus.directus import DirectusService
assert os.environ.get('OPENMATES_CI_ISOLATED') == '1'
data = json.load(sys.stdin)
asked, answers = [], []

async def model(**call):
    asked.append({'single_attempt': call.get('single_attempt'), 'words': data['words'] in json.dumps(call['messages'])})
    if data['no_credit']:
        return UnifiedAnthropicResponse(task_id=call['task_id'], model_id=call['model_id'], success=False,
            error_message='BadRequestError status=400 (details redacted) no_credit')
    await asyncio.sleep(0.5)
    picture = {'title': 'Capital of Australia', 'picture': {'template': 'fact', 'answer': 'Canberra', 'emoji': '🏛️'}}
    return UnifiedAnthropicResponse(task_id=call['task_id'], model_id=call['model_id'], success=True,
        usage=AnthropicUsageMetadata(input_tokens=3000, output_tokens=200, total_tokens=3200),
        tool_calls_made=[ParsedAnthropicToolCall(tool_call_id='1', function_name='card',
            function_arguments_raw=json.dumps(picture), function_arguments_parsed=picture)])

class Device:
    async def send_personal_message(self, frame, user_id, device):
        answers.append(frame)

async def fresh():
    return True

async def main():
    anthropic_client.invoke_anthropic_chat_completions = model
    cache = CacheService(); directus = DirectusService(cache_service=cache)
    try:
        for chat in data['create']:
            now = int(time.time())
            row, _ = await directus.chat.create_chat_in_directus({
                'id': chat['id'], 'hashed_user_id': hashlib.sha256(data['account'].encode()).hexdigest(),
                'encrypted_title': 'c3ludGhldGlj', 'created_at': now, 'updated_at': now,
                'last_edited_overall_timestamp': now, 'messages_v': 1, 'title_v': 1, 'metadata_v': 1,
                'unread_count': 0, 'is_shared': chat['shared']})
            assert row, 'chat seed failed'
        async def ask(item):
            request = {'request_id': str(uuid.uuid4()), 'chat_id': item['chat_id'], 'retry': item.get('retry', False),
                       'language': 'en', 'messages': []}
            if not item.get('empty'):
                request.update(privacy_receipt_id=str(uuid.uuid4()), privacy_generation='1',
                               messages=[{'role': 'user', 'content': 'What is the capital of Australia? ' + data['words']}])
            request['turn_id'] = request['request_id']
            await answer_timeline_card(manager=Device(), directus=directus, secrets_manager=None, user_id=data['account'],
                                       device='isolated', payload=request, receipt=True, session_is_fresh=fresh, is_live=lambda: True)
        await asyncio.gather(*(ask(item) for item in data['asks']))
        print('RESULT ' + json.dumps({'asked': asked, 'answers': answers}))
    finally:
        await directus.close(); await cache.close()
asyncio.run(main())
`;

// contract-test: direct surface=rest_api assertions=timeline-older-chats.answer.ready,timeline-older-chats.money.limits-first,timeline-older-chats.money.provider-credit-only,timeline-older-chats.access.link-shared-stays-out,timeline-older-chats.access.service-stays-inside,timeline-older-chats.privacy.nothing-kept
// eslint-disable-next-line no-empty-pattern -- This part needs no browser.
test('a card is booked, asked for once and paid from free credit only', async ({}, testInfo: any) => {
	test.setTimeout(1_500_000);
	if (process.env.OPENMATES_CI_ISOLATED !== '1' || !existsSync(COMPOSE)) {
		throw new Error('This proof needs the disposable isolated stack.');
	}
	const stack = JSON.parse(readFileSync(COMPOSE, 'utf8')).services;
	const limitsToken = stack['data-layer']?.environment?.OPENMATES_DATA_TIMELINE_CARDS_TOKEN;
	if (!limitsToken) throw new Error('This proof needs the Rust data layer (--data-layer rust).');
	const [creditToken, serviceToken] = [randomBytes(32).toString('hex'), randomBytes(32).toString('hex')];
	const account = randomUUID();
	const [first, both, shared, last] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
	const describe = (dataAddress: string) => writeFileSync(OVERLAY, JSON.stringify({ services: {
		'data-layer': { environment: { OPENMATES_DATA_TIMELINE_CREDIT_TOKEN: creditToken } },
		[SERVICE]: {
			build: { context: ROOT, dockerfile: 'backend/core/timeline_service/Dockerfile' },
			image: 'openmates-timeline-service:check',
			environment: {
				OPENMATES_TIMELINE_DATA_URL: dataAddress, OPENMATES_TIMELINE_SERVICE_TOKEN: serviceToken,
				OPENMATES_DATA_TIMELINE_CARDS_TOKEN: limitsToken, OPENMATES_DATA_TIMELINE_CREDIT_TOKEN: creditToken,
				OPENMATES_TIMELINE_CARDS_ACCOUNTS: account,
				OPENMATES_TIMELINE_CARDS_OLDER_ACCOUNTS: account
			},
			read_only: true, cap_drop: ['ALL'], security_opt: ['no-new-privileges:true']
		}
	} }), { mode: 0o600 });
	describe('http://data-layer:8073');

	const said: string[] = [];
	const ask = (asks: Ask[], options: { account?: string; create?: { id: string; shared: boolean }[]; noCredit?: boolean } = {}) => {
		const output = compose(['exec', '-T', '-e', 'OPENMATES_CI_ISOLATED=1',
			'-e', `OPENMATES_TIMELINE_SERVICE_URL=http://${SERVICE}:8095`, '-e', `OPENMATES_TIMELINE_SERVICE_TOKEN=${serviceToken}`,
			'api', 'python', '-c', PROGRAM],
		JSON.stringify({ account: options.account ?? account, create: options.create ?? [], no_credit: options.noCredit ?? false, words: PRIVATE, asks }));
		const line = output.split('\n').find((text: string) => text.startsWith('RESULT '));
		expect(line, 'the API answered').toBeTruthy();
		const result = JSON.parse(line!.slice(7));
		said.push(JSON.stringify(result));
		return { calls: result.asked as { single_attempt: boolean; words: boolean }[],
			answers: result.answers.map((frame: { type: string; payload: Answer }) => {
				expect(frame.type).toBe('timeline_card');
				return frame.payload;
			}) as Answer[] };
	};

	compose(['build', SERVICE], '', 1_200_000);
	const up = async (...services: string[]) => {
		compose(['up', '-d', '--no-build', '--no-deps', ...services]);
		await expect(async () => {
			compose(['exec', '-T', 'api', 'python', '-c',
				`import httpx; [httpx.get(u, trust_env=False).raise_for_status() for u in ('http://${SERVICE}:8095/healthz', 'http://data-layer:8073/health')]`]);
		}).toPass({ timeout: 90_000 });
	};
	await up('data-layer', SERVICE);
	expect(compose(['logs', SERVICE])).toContain('on for 1 accounts, older chats for 1');
	sql(`INSERT INTO public.directus_users (id, status) VALUES ('${account}', 'active');
		DELETE FROM public.provider_credit_keys WHERE id = 'anthropic';`);

	// An account that is not on the list, and a chat somebody else can open.
	expect(ask([{ chat_id: first }], { account: randomUUID() })).toMatchObject({ calls: [], answers: [{ status: 'stopped', reason: 'switched_off' }] });
	const create = [first, both, shared, last].map((id) => ({ id, shared: id === shared }));
	expect(ask([{ chat_id: shared }], { create })).toMatchObject({ calls: [], answers: [{ status: 'skipped', reason: 'not_allowed' }] });
	expect(ask([{ chat_id: first, empty: true }])).toMatchObject({ calls: [], answers: [{ status: 'skipped', reason: 'no_text' }] });

	// Without free provider credit nothing is sent, and a paid balance does not count.
	expect(ask([{ chat_id: first }])).toMatchObject({ calls: [], answers: [{ status: 'stopped', reason: 'credits_used_up' }] });
	const pool = (id: string, left: number, paid: boolean) => sql(`INSERT INTO public.provider_credit_pools (id, balance_source,
			grant_microusd, remaining_microusd, expires_at, renewal_day, monthly_grant_microusd, tracked_commitment_microusd, budget_microusd, allow_paid)
		VALUES ('${id}', 'manual', 5000000, ${left}, now() + interval '20 days', 1, 5000000, 0, 5000000, ${paid});
		INSERT INTO public.provider_credit_keys (id, pool_id, expires_at) VALUES ('anthropic', '${id}', now() + interval '90 days')
		ON CONFLICT (id) DO UPDATE SET pool_id = excluded.pool_id;`);
	pool(`paid-${account}`, 0, true);
	expect(ask([{ chat_id: first }])).toMatchObject({ calls: [], answers: [{ status: 'stopped', reason: 'credits_used_up' }] });
	pool(`free-${account}`, 5_000_000, false);

	const card = ask([{ chat_id: first }]);
	expect(card.calls).toEqual([{ single_attempt: true, words: true }]);
	expect(card.answers).toMatchObject([{ status: 'ready', title: 'Capital of Australia', chat_id: first, picture: { template: 'fact', answer: 'Canberra' } }]);
	// 3000 tokens in and 200 out at the prices of the built-in model.
	expect(sql(`SELECT state, attempts, cost_microusd, held_microusd FROM public.timeline_card_runs WHERE entry_id = '${first}'`)).toBe('done|1|8000|0');
	expect(sql(`SELECT count(*), sum(settled_microusd::bigint) FROM public.provider_credit_attempts WHERE pool_id = 'free-${account}'`)).toBe('1|8000');
	expect(ask([{ chat_id: first }]).calls, 'a finished card is not asked for again').toEqual([]);

	const pages = ask([{ chat_id: both }, { chat_id: both }]);
	expect(pages.calls, 'two pages of one account make one call').toHaveLength(1);
	expect(pages.answers.filter((answer) => answer.status === 'ready')).toHaveLength(1);

	sql(`UPDATE public.timeline_card_runs SET cost_microusd = 1000000 WHERE entry_id = '${first}'`);
	expect(ask([{ chat_id: last }])).toMatchObject({ calls: [], answers: [{ status: 'stopped', reason: 'account_limit' }] });
	sql(`UPDATE public.timeline_card_runs SET cost_microusd = 8000 WHERE entry_id = '${first}'`);

	// The provider itself says that its credit is used up: this chat is not counted, and nobody asks again.
	const used = { answers: [{ status: 'stopped', reason: 'credits_used_up' }] };
	const refused = ask([{ chat_id: last }], { noCredit: true });
	expect(refused.calls).toHaveLength(1);
	expect(refused).toMatchObject(used);
	expect(ask([{ chat_id: last }])).toMatchObject({ calls: [], ...used });
	expect(sql(`SELECT count(*) FROM public.timeline_card_runs WHERE entry_id = '${last}' AND (cost_microusd > 0 OR held_microusd > 0)`)).toBe('0');

	const down = { calls: [], answers: [{ status: 'failed', reason: 'unavailable', retry: true }] };
	compose(['stop', SERVICE]);
	expect(ask([{ chat_id: last }]), 'no service, no call').toMatchObject(down);
	// The limits do not answer; the chat itself can still be read.
	describe('http://data-layer:1');
	await up(SERVICE);
	expect(ask([{ chat_id: last }]), 'no limits, no call').toMatchObject(down);
	compose(['stop', 'data-layer']);
	try {
		expect(ask([{ chat_id: last }]), 'a chat whose sharing is unknown stays out')
			.toMatchObject({ calls: [], answers: [{ status: 'skipped', reason: 'not_allowed' }] });
	} finally {
		compose(['start', 'data-layer']);
	}

	// The words of the chat reached the stand-in only.
	expect(compose(['logs', SERVICE, 'api', 'data-layer'])).not.toContain(PRIVATE);
	for (const table of ['timeline_card_runs', 'timeline_card_days', 'provider_credit_attempts']) {
		expect(sql(`SELECT count(*) FROM public.${table} AS kept WHERE kept::text LIKE '%${PRIVATE}%' OR kept::text LIKE '%Canberra%'`)).toBe('0');
	}
	await testInfo.attach('timeline-service-answers', { body: said.join('\n'), contentType: 'text/plain' });
});

// contract-test: direct surface=gui.web assertions=timeline-older-chats.access.service-stays-inside
test('over the open connection a server without the service only says that it is off', async ({ page }: { page: any }) => {
	test.setTimeout(240_000);
	const log = createSignupLogger('TIMELINE_CARD_OFF');
	const received: { type: string; payload: Answer }[] = [];
	let server: any = null;
	await page.routeWebSocket(/\/v1\/ws(?:\?|$)/, (socket: any) => {
		const upstream = socket.connectToServer();
		server = upstream;
		socket.onMessage((raw: unknown) => upstream.send(raw));
		upstream.onMessage((raw: unknown) => {
			try {
				received.push(JSON.parse(String(raw)));
			} catch { /* Control frames are no JSON. */ }
			socket.send(raw);
		});
	});
	await loginToTestAccount(page, log, createStepScreenshotter(log));
	const id = randomUUID();
	server.send(JSON.stringify({ type: 'timeline_card_get', payload: {
		request_id: id, turn_id: id, chat_id: randomUUID(), retry: false, language: 'en', messages: []
	} }));
	await expect.poll(() => received.find((frame) => frame.type === 'timeline_card')?.payload, { timeout: 30_000 })
		.toMatchObject({ request_id: id, status: 'stopped', reason: 'switched_off' });
});
