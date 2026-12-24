/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers expose CommonJS exports. */
/**
 * Makes a large account out of a small one in the DISPOSABLE database of an isolated CI run: stored
 * chats are copied row by row with new ids until the account has `total` chats. Titles, messages and
 * keys stay the ciphertext a client made, so a device has to open every copy like any other chat.
 *
 * Not real: the copies share their words with the originals, and the times are set. A report that
 * uses this must say so.
 */
const { randomUUID } = require('node:crypto');
const { setChatTimes, sql } = require('./isolated-chat-dates');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = 86_400;

/** Copies the rows of `table` that belong to a chat; `join` ties row `r` to the pair `p(old, new)`. */
const copyRows = (table: string, join: string, changes: string): string => `
	INSERT INTO public.${table}
	SELECT (jsonb_populate_record(NULL::public.${table}, to_jsonb(r.*) || jsonb_build_object(${changes}))).*
	FROM public.${table} r JOIN p ON ${join};`;

const sha = (column: string): string => `encode(sha256(p.${column}::bytea), 'hex')`;

/** All chat ids of the account afterwards, newest first; their times go back `spanDays` days. */
export async function growAccount(chatIds: string[], total: number, spanDays: number): Promise<string[]> {
	if (!chatIds.length || !chatIds.every((id) => UUID.test(id))) throw new Error('Expected chat ids.');
	const pairs = Array.from({ length: total - chatIds.length }, (_, i) => [chatIds[i % chatIds.length], randomUUID() as string]);
	sql(`BEGIN;
	CREATE TEMP TABLE p(old text, new text) ON COMMIT DROP;
	INSERT INTO p VALUES ${pairs.map(([from, to]) => `('${from}', '${to}')`).join(',')};
	${copyRows('chats', 'r.id::text = p.old', "'id', p.new, 'encrypted_slug', NULL, 'slug_lookup_hash', NULL")}
	${copyRows('messages', 'r.chat_id::text = p.old', "'id', gen_random_uuid(), 'chat_id', p.new, 'client_message_id', right(p.new, 10) || '-' || gen_random_uuid()")}
	${copyRows('chat_key_wrappers', `r.hashed_chat_id = ${sha('old')}`, `'id', gen_random_uuid(), 'hashed_chat_id', ${sha('new')}`)}
	${copyRows('embed_keys', `r.key_type = 'chat' AND r.hashed_chat_id = ${sha('old')}`, `'id', gen_random_uuid(), 'hashed_chat_id', ${sha('new')}`)}
	COMMIT;`);
	const all = [...chatIds, ...pairs.map(([, to]) => to)];
	const [found] = sql(`SELECT count(*) FROM public.chats WHERE id::text IN (${all.map((id) => `'${id}'`).join(',')});`);
	if (Number(found) !== total) throw new Error(`The account has ${found} of ${total} chats.`);
	const now = Math.floor(Date.now() / 1000);
	// Ten today, the others evenly over the days before.
	const at = (i: number): number => (i < 10 ? now - 600 * (i + 1) : now - DAY - Math.floor(((i - 10) / (total - 10)) * spanDays * DAY));
	await setChatTimes(Object.fromEntries(all.map((id, i) => [id, at(i)])));
	return all;
}
