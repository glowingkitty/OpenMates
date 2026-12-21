// figma-visual-proof: not-required. These tests check transport frames of a send.
import { afterEach, describe, expect, it, vi } from 'vitest';

const sendPrepCall = vi.fn();
vi.mock('./rustCore/send/sendPrepUnitClient', () => ({ sendPrepCall: (...args: unknown[]) => sendPrepCall(...args) }));

import { attachInlineAdmitDetails, attachUnfocusedInlineContext, watchInlineContextAcks } from './inlineAdmitDetails';

const identity = { chat_id: 'c', turn_id: 't', message_id: 'm', request_id: 'r' };

function events() {
	const handlers = new Set<(payload: unknown) => void>();
	return {
		on: (_: string, handler: (payload: unknown) => void) => handlers.add(handler),
		off: (_: string, handler: (payload: unknown) => void) => handlers.delete(handler),
		emit: (payload: unknown) => [...handlers].forEach((handler) => handler(payload)),
		size: () => handlers.size,
	};
}

/** Core stand-in with the same decisions as inline_context.rs. */
function coreAcks() {
	sendPrepCall.mockImplementation(async (_op: string, request: { ack: { phase: string; status: string } }) => {
		const { phase, status } = request.ack;
		const action = { accepted: 'stored', duplicate: 'stored', not_applied: 'resend', rejected: 'rejected' }[status];
		return { action, phase };
	});
}

afterEach(() => sendPrepCall.mockReset());

describe('inline admit details', () => {
	// contract-test: supporting surface=gui.web assertions=chats.send.immediate-admission
	it('settles when both inline phases are stored and ignores other turns', async () => {
		coreAcks();
		const source = events();
		const watch = watchInlineContextAcks(identity, source);
		source.emit({ ...identity, request_id: 'other', phase: 'routing', status: 'accepted' });
		source.emit({ ...identity, phase: 'routing', status: 'accepted' });
		source.emit({ ...identity, phase: 'details', status: 'accepted' });
		const result = await watch.result;
		expect(result).not.toBe('rejected');
		expect(result !== 'rejected' && result !== 'abandoned' && [...result.stored].sort()).toEqual(['details', 'routing']);
		expect(source.size()).toBe(0);
	});

	// contract-test: supporting surface=gui.web assertions=chats.send.immediate-admission
	it('reports a not-applied details phase for a fresh frame', async () => {
		coreAcks();
		const source = events();
		const watch = watchInlineContextAcks(identity, source);
		source.emit({ ...identity, phase: 'routing', status: 'accepted' });
		source.emit({ ...identity, phase: 'details', status: 'not_applied' });
		const result = await watch.result;
		expect(result !== 'rejected' && result !== 'abandoned' && [...result.resend]).toEqual(['details']);
	});

	// contract-test: supporting surface=gui.web assertions=chats.send.immediate-admission
	it('stops at a rejected phase and when the core refuses an ack', async () => {
		coreAcks();
		const rejected = events();
		const first = watchInlineContextAcks(identity, rejected);
		rejected.emit({ ...identity, phase: 'routing', status: 'rejected' });
		expect(await first.result).toBe('rejected');
		sendPrepCall.mockRejectedValueOnce(new Error('protocol'));
		const refused = events();
		const second = watchInlineContextAcks(identity, refused);
		refused.emit({ ...identity, phase: 'details', status: 'maybe' });
		expect(await second.result).toBe('rejected');
	});

	// contract-test: supporting surface=gui.web assertions=chats.send.immediate-admission
	it('attaches details, retains both phases and names the activation', async () => {
		sendPrepCall.mockResolvedValue({ payload: { turn_id: 't', inline_context: { details: { a: 1 } } } });
		const retained: Array<[string, unknown]> = [];
		const frame = await attachInlineAdmitDetails({
			frame: { turn_id: 't' }, activationId: 'act', identity, recordPhase: () => undefined,
			details: async () => ({ a: 1 }),
			retain: async (phase, proposed) => { retained.push([phase, proposed]); return true; },
		});
		expect(frame).toEqual({ turn_id: 't', inline_context: { details: { a: 1 } }, inline_context_activation_id: 'act' });
		expect(retained).toEqual([
			['routing', { ...identity, phase: 'routing', context: {} }],
			['details', { ...identity, phase: 'details', context: { a: 1 } }],
		]);
	});

	// contract-test: supporting surface=gui.web assertions=chats.send.immediate-admission
	it('retains both ordinary phases and discards an unsent phase when the directory changes', async () => {
		const routing = { project_focus_candidates: [] };
		const details = { memory_catalog: [] };
		const frame = { turn_id: 't' };
		const payload = { ...frame, inline_context: { routing, details } };
		sendPrepCall.mockResolvedValue({ payload });
		let current = true;
		const retain = vi.fn(async (phase: string, _frame: Record<string, unknown>) => phase);
		const discard = vi.fn(async (_phase: string, _sealed: string) => undefined);
		const input = { frame, identity, retain, discard, prepared: { routing, details, isCurrent: () => current } };

		expect(await attachUnfocusedInlineContext(input)).toEqual({ ...payload, inline_context_unfocused: true });
		expect(retain.mock.calls).toEqual([
			['routing', { ...identity, phase: 'routing', context: routing }],
			['details', { ...identity, phase: 'details', context: details }],
		]);
		expect(discard).not.toHaveBeenCalled();

		retain.mockImplementationOnce(async phase => { current = false; return phase; });
		expect(await attachUnfocusedInlineContext(input)).toBeNull();
		expect(discard.mock.calls).toEqual([['routing', 'routing']]);
	});

	// contract-test: supporting surface=gui.web assertions=chats.send.immediate-admission
	it('keeps the separate frames without an activation, details or room in the frame', async () => {
		const base = {
			frame: {}, identity, recordPhase: () => undefined,
			retain: async () => true, details: async () => ({ a: 1 }),
		};
		expect(await attachInlineAdmitDetails({ ...base, activationId: null })).toBeNull();
		expect(await attachInlineAdmitDetails({ ...base, activationId: 'act', details: async () => null })).toBeNull();
		sendPrepCall.mockResolvedValue({ payload: null });
		expect(await attachInlineAdmitDetails({ ...base, activationId: 'act' })).toBeNull();
	});
});
