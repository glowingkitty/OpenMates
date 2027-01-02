/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers expose CommonJS exports. */
/**
 * Gives seeded chats older dates in the DISPOSABLE database of an isolated CI run, so the
 * timeline can be proven with chats that span weeks.
 *
 * The chats themselves are real (created through the CLI, client-encrypted). Only the four
 * plain Unix timestamps the server keeps per chat are moved into the past; ciphertext, keys,
 * versions and messages are not touched. The product has no way to backdate a chat, so a
 * report that uses this helper must say that the dates were set in the test database.
 *
 * Refuses to run anywhere but in isolated CI (own compose file, own database).
 */
const { execFileSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const path = require('node:path');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_S = 86_400;

function compose(args: string[], input?: string): string {
	if (process.env.OPENMATES_CI_ISOLATED !== '1') {
		throw new Error('Chat dates can only be set in the disposable database of isolated CI.');
	}
	const root = process.env.OPENMATES_CI_SOURCE_ROOT || path.resolve(__dirname, '../../../../../..');
	const file = path.join(root, 'test-results/ci-private/compose.json');
	if (!existsSync(file)) throw new Error(`Isolated compose file is missing: ${file}`);
	return execFileSync('docker', ['compose', '-f', file, ...args], {
		cwd: root,
		encoding: 'utf8',
		input,
		timeout: 60_000,
		maxBuffer: 512 * 1024 * 1024
	});
}

function composeExec(args: string[], input?: string): string {
	return compose(['exec', '-T', ...args], input);
}

/** Warnings and errors of the server's API since `since`; the log saved with a CI run keeps only its end. */
export function apiWarnings(since: string): string[] {
	return compose(['logs', '--no-color', '--no-log-prefix', '--since', since, 'api'])
		.split('\n')
		.filter((line) => /"level": "(WARNING|ERROR|CRITICAL)"/.test(line));
}

/** Personal top-level chats of the account that owns `chatId` which have no assistant message. */
export function chatsWithoutAnswer(chatId: string): string[] {
	return sql(
		`SELECT c.id FROM public.chats c WHERE c.hashed_team_id IS NULL AND c.parent_id IS NULL
		 AND COALESCE(c.is_sub_chat, false) = false
		 AND c.hashed_user_id = (SELECT hashed_user_id FROM public.chats WHERE id::text = ${idList([chatId])})
		 AND NOT EXISTS (SELECT 1 FROM public.messages m WHERE m.chat_id::text = c.id::text AND m.role = 'assistant');`
	).filter((id) => UUID.test(id));
}

/** Runs inside the database container, where the local connection needs no password. */
export function sql(statement: string): string[] {
	const out = composeExec(
		[
			'cms-database', 'sh', '-ec',
			'exec psql -X -q -A -t -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -f -'
		],
		statement
	);
	return out.trim().split('\n').filter(Boolean);
}

function idList(chatIds: string[]): string {
	if (!chatIds.length || !chatIds.every((id) => UUID.test(id))) throw new Error('Expected a non-empty list of chat ids.');
	return chatIds.map((id) => `'${id}'`).join(',');
}

/** The time of its last message that the server keeps per chat, in Unix seconds. */
export function storedChatTimes(chatIds: string[]): Record<string, number> {
	const rows = sql(`SELECT id || ' ' || last_message_timestamp FROM public.chats WHERE id::text IN (${idList(chatIds)});`);
	return Object.fromEntries(rows.map((row) => row.split(' ')).map(([id, at]) => [id, Number(at)]));
}

/** Personal top-level chats in the database of the account that owns `chatId`: the true total. */
export function accountChatTotal(chatId: string): number {
	const [total] = sql(
		`SELECT count(*) FROM public.chats WHERE hashed_team_id IS NULL AND parent_id IS NULL
		 AND COALESCE(is_sub_chat, false) = false
		 AND hashed_user_id = (SELECT hashed_user_id FROM public.chats WHERE id::text = ${idList([chatId])});`
	);
	return Number(total);
}

/** The chats among `chatIds` that are stored without an encrypted title or without a chat key. */
export function chatsStoredIncomplete(chatIds: string[]): { noTitle: string[]; noKey: string[] } {
	const without = (column: 'encrypted_title' | 'encrypted_chat_key') =>
		sql(`SELECT id FROM public.chats WHERE id::text IN (${idList(chatIds)}) AND COALESCE(${column}, '') = '';`).filter((id) => UUID.test(id));
	return { noTitle: without('encrypted_title'), noKey: without('encrypted_chat_key') };
}

/** What the database keeps of each result (embed) of a chat: the stored content and type name, as they lie there. */
export function storedEmbeds(chatId: string): { content: string; type: string }[] {
	if (!UUID.test(chatId)) throw new Error('Expected a chat id.');
	return sql(
		`SELECT json_build_object('content', COALESCE(encrypted_content, ''), 'type', COALESCE(encrypted_type, ''))
		 FROM public.embeds WHERE hashed_chat_id = encode(sha256('${chatId}'::bytea), 'hex');`
	).map((line) => JSON.parse(line));
}

/** Age in days of chat `index` (0 = newest) of `count`: the first tenth stays today, the rest spreads evenly. */
export function ageInDays(index: number, count: number, spanDays: number): number {
	const today = Math.ceil(count / 10);
	return index < today ? 0 : ((index - today + 1) / (count - today)) * spanDays;
}

/**
 * Gives every chat of `times` (chat id to Unix seconds) exactly that time and drops the server's
 * cached chat lists, so the next sign-in reads the new times. Returns the number of distinct days.
 */
export async function setChatTimes(times: Record<string, number>): Promise<number> {
	const chatIds = Object.keys(times);
	const ids = idList(chatIds);
	if (!Object.values(times).every(Number.isSafeInteger)) throw new Error('Expected whole Unix seconds.');
	// Chats are persisted by a background job: wait until every row exists before changing dates.
	const deadline = Date.now() + 120_000;
	let stored = 0;
	while (stored < chatIds.length) {
		stored = Number(sql(`SELECT count(*) FROM public.chats WHERE id::text IN (${ids});`)[0]);
		if (stored >= chatIds.length) break;
		if (Date.now() > deadline) throw new Error(`Only ${stored} of ${chatIds.length} chats were persisted.`);
		await new Promise((resolve) => setTimeout(resolve, 3_000));
	}
	const values = chatIds.map((id) => `('${id}', ${times[id]})`).join(',');
	const changed = sql(
		`WITH d(id, at) AS (VALUES ${values}), u AS (
			UPDATE public.chats c SET last_edited_overall_timestamp = d.at, last_message_timestamp = d.at,
				updated_at = d.at, created_at = d.at
			FROM d WHERE c.id::text = d.id RETURNING d.at)
		 SELECT count(*) || ' ' || count(DISTINCT to_timestamp(at)::date) FROM u;`
	)[0].split(' ').map(Number);
	if (changed[0] !== chatIds.length) throw new Error(`Dates changed for ${changed[0]} of ${chatIds.length} chats.`);
	composeExec([
		'api', 'python', '-c',
		[
			'import os, redis',
			"r = redis.Redis(host='cache', password=os.environ['DRAGONFLY_PASSWORD'])",
			"patterns = ['user:*:chat_ids_versions', 'user:*:chat:*:list_item_data', 'user:*:cache_status:primed_flag']",
			'[r.delete(k) for p in patterns for k in list(r.scan_iter(p, count=500))]'
		].join('\n')
	]);
	return changed[1];
}

/**
 * Spreads `chatIds` (oldest first) over the last `spanDays` days, see `setChatTimes`.
 * Returns the number of distinct days.
 */
export async function spreadChatsOverDays(chatIds: string[], spanDays: number): Promise<number> {
	const now = Math.floor(Date.now() / 1000);
	const newestFirst = [...chatIds].reverse();
	return setChatTimes(
		Object.fromEntries(newestFirst.map((id, i) => [id, now - 60 * (i + 1) - Math.floor(ageInDays(i, newestFirst.length, spanDays) * DAY_S)]))
	);
}
