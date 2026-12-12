// TS-generated parity vectors for the shared Rust offline-outbox decisions.
// The committed JSON (packages/openmates-rust/src/web_send_prep/ts_vectors.json)
// holds inputs plus the outcomes of orderOfflineChanges (offlineChangeOrder.ts)
// and decideOfflineBatchReceipt (offlineBatchReceipt.ts). This test fails if the
// TypeScript behaviour drifts from the vectors; web_send_prep/tests.rs replays
// the same file against Rust. It also checks the Worker handlers' marshalling.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { modelRoutingRestrictionsForTurn } from '../../modelRoutingRestrictions';
import { orderOfflineChanges } from '../../offlineChangeOrder';
import { decideOfflineBatchReceipt } from '../../offlineBatchReceipt';
import { isDeferredDeleteReplayable } from '../../deferredDeleteReplay';
import { createSendPrepHandlers } from '../send/sendPrepUnit';
import { isSendPrepBinding, type SendPrepBinding } from '../send/sendPrepProtocol';
import type { OfflineChange } from '../../../types/chat';

const vectors = JSON.parse(readFileSync(resolve(__dirname, '../../../../../../../packages/openmates-rust/src/web_send_prep/ts_vectors.json'), 'utf8'));

const routingVectors = JSON.parse(readFileSync(resolve(__dirname, '../../../../../../../packages/openmates-rust/src/web_send_prep/ts_routing_vectors.json'), 'utf8'));

describe('offline outbox vectors', () => {
	// contract-test: supporting surface=gui.web assertions=chats.message.identity-idempotent
	it('order equals the TypeScript service', () => {
		for (const c of vectors.order) {
			const changes = c.changes as OfflineChange[];
			const result = orderOfflineChanges(changes);
			expect(result.ready.map((x) => changes.indexOf(x)), c.name).toEqual(c.ready);
			expect(result.retainedCount, c.name).toBe(c.retained);
		}
	});
	// contract-test: supporting surface=gui.web assertions=chats.message.identity-idempotent
	it('receipt equals the TypeScript service', () => {
		for (const c of vectors.receipt) {
			const result = decideOfflineBatchReceipt(c.ids, c.term, c.ok, c.counts);
			expect(result.accepted, c.name).toEqual(c.accepted);
			expect(result.retiredConflictIds, c.name).toEqual(c.retired);
		}
	});
});

const deleteVectors = JSON.parse(readFileSync(resolve(__dirname, '../../../../../../../packages/openmates-rust/src/web_send_prep/ts_deferred_delete_vectors.json'), 'utf8'));

describe('deferred delete replay vectors', () => {
	// contract-test: supporting surface=gui.web assertions=chats.offline-outbox.ordered-replay
	it('equal the TypeScript service', () => {
		for (const c of deleteVectors) expect(isDeferredDeleteReplayable(c.input), c.name).toBe(c.eligible);
	});
});

describe('routing restriction vectors', () => {
	// contract-test: supporting surface=gui.web assertions=sdk.client.thin-platform-boundary
	it('equal the TypeScript service', () => {
		for (const c of routingVectors) {
			if (c.ok) expect(modelRoutingRestrictionsForTurn(c.profile), c.name).toEqual(c.restrictions);
			else expect(() => modelRoutingRestrictionsForTurn(c.profile), c.name).toThrow('Invalid model routing restrictions');
		}
	});
});

describe('sendPrep handlers', () => {
	const binding: SendPrepBinding = {
		send_prep_deferred_delete: () => JSON.stringify({ eligible: true }),
		send_prep_routing_restrictions: () => JSON.stringify({ ok: false }),
		send_prep_order_offline: (input) => JSON.stringify({ ready: [JSON.parse(input).rows.length - 1], retained: 0 }),
		send_prep_offline_receipt: () => { throw 'protocol'; },
		send_prep_turn_outcome: (input) => JSON.stringify({ outcome: JSON.parse(input).kind === 'error' ? 'rejected' : 'none' }),
		send_prep_reply_settled: (input) => JSON.stringify({ skip: JSON.parse(input).op === 'may_skip' }),
		send_prep_privacy_prewarm: (input) => JSON.stringify({ decision: JSON.parse(input).op === 'receipt' ? 'miss' : undefined }),
		send_prep_inline_context: () => JSON.stringify({ payload: null }),
	};
	// contract-test: supporting surface=gui.web assertions=chats.message.identity-idempotent
	it('forwards JSON text and maps binding rejection to protocol', async () => {
		expect(isSendPrepBinding(binding)).toBe(true);
		expect(isSendPrepBinding({})).toBe(false);
		const handlers = createSendPrepHandlers(binding);
		const order = await handlers.orderOffline({ rows: [{ chat_id: 'a', type: 'draft' }, { chat_id: 'b', type: 'draft' }] }, undefined as never);
		expect(order).toEqual({ ready: [1], retained: 0 });
		expect(await handlers.deferredDeleteReplay({ editorOnChat: false, editorUnsaved: false, localExists: true, hasDraft: false, hasPreview: false, draftVersion: null }, undefined as never)).toEqual({ eligible: true });
		expect(await handlers.routingRestrictions({}, undefined as never)).toEqual({ ok: false });
		expect(await handlers.replySettled({ op: 'may_skip' } as never, undefined as never)).toEqual({ skip: true });
		expect(await handlers.privacyPrewarm({ op: 'receipt' } as never, undefined as never)).toEqual({ decision: 'miss' });
		expect(await handlers.turnOutcome({ kind: 'error', payload: { retryable: false }, chatId: 'c', messageId: 'm', turnId: 't' }, undefined as never)).toEqual({ outcome: 'rejected' });
		await expect(Promise.resolve().then(() => handlers.offlineReceipt({ changeIds: [], terminalConflictDeleteIds: [], successfulIds: [], counts: null }, undefined as never)))
			.rejects.toMatchObject({ code: 'protocol' });
		await expect(Promise.resolve().then(() => handlers.orderOffline('x' as never, undefined as never))).rejects.toMatchObject({ code: 'protocol' });
	});
});
