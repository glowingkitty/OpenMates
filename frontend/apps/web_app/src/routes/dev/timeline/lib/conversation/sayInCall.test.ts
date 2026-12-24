/** Words typed into a call: only what the complete check returns may reach the call. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ safe: vi.fn(), fresh: vi.fn(), filter: vi.fn(), submit: vi.fn(), team: null as string | null }));
vi.mock('@openmates/ui/src/components/enter_message/handlers/sendHandlers', () => ({ redactTextForRouting: h.safe }));
vi.mock('@openmates/ui/src/services/preparedPrivacyForSend', () => ({
	freshPersonalPrivacyForSend: h.fresh,
	filterWithFreshPersonalPrivacy: h.filter
}));
vi.mock('@openmates/ui/src/services/voiceCall', () => ({ voiceCallController: { submitText: h.submit } }));
vi.mock('@openmates/ui/src/stores/teamStore', () => ({ getActiveTeamContextSnapshot: () => ({ teamId: h.team, epoch: 0 }) }));
vi.mock('../input/settingsRest', () => ({
	settingsReady: async () => {},
	afresh: async () => {},
	tellChecking: () => () => {}
}));
vi.mock('./ready', () => ({
	stopIfChanged: (sameSender: () => boolean) => {
		if (!sameSender()) throw new Error('sender changed');
	}
}));

import { sayInCall } from './sayInCall';

const PRIVATE = ['Albert Einstein', 'albert@example.org', '+49 30 901820'];
const TYPED = `Tell ${PRIVATE[0]} at ${PRIVATE[1]} or ${PRIVATE[2]} about ramen`;
const SAFE = 'Tell [NAME_1] at [EMAIL_1] or [PHONE_1] about ramen';
const same = (): boolean => true;

function interrupted(name: string): Error {
	return Object.assign(new Error('interrupted'), { name });
}

describe('words typed during a call', () => {
	beforeEach(() => {
		for (const mock of [h.safe, h.fresh, h.filter, h.submit]) mock.mockReset();
		h.team = null;
		h.safe.mockResolvedValue(SAFE);
		h.fresh.mockResolvedValue('receipt');
		h.filter.mockImplementation((text: string) => ({ content: text, mappings: [] }));
		h.submit.mockResolvedValue(true);
	});

	// contract-test: tooling
	it('reach the call only with a name, an address and a number hidden', async () => {
		expect(await sayInCall('chat', TYPED, same)).toBe(true);
		expect(h.safe).toHaveBeenCalledWith(TYPED);
		expect(h.submit.mock.calls).toEqual([['chat', SAFE]]);
		for (const detail of PRIVATE) expect(JSON.stringify(h.submit.mock.calls)).not.toContain(detail);
	});

	// contract-test: tooling
	it('are compared with the newest own entries last, as every message is', async () => {
		h.filter.mockImplementation((text: string) => ({ content: text.replace('ramen', '[OWN_1]'), mappings: [] }));
		await sayInCall('chat', TYPED, same);
		expect(h.filter).toHaveBeenCalledWith(SAFE, 'receipt');
		expect(h.submit.mock.calls).toEqual([['chat', SAFE.replace('ramen', '[OWN_1]')]]);
	});

	// contract-test: tooling
	it('skip only that comparison in a team, as every message does', async () => {
		h.team = 'team';
		expect(await sayInCall('chat', TYPED, same)).toBe(true);
		expect(h.fresh).not.toHaveBeenCalled();
		expect(h.submit.mock.calls).toEqual([['chat', SAFE]]);
	});

	// contract-test: tooling
	it('are checked again when new settings end the check or are still loading', async () => {
		h.safe.mockRejectedValueOnce(interrupted('WebPIIResetError')).mockResolvedValueOnce(null);
		expect(await sayInCall('chat', TYPED, same)).toBe(true);
		expect(h.safe).toHaveBeenCalledTimes(3);
		expect(h.submit.mock.calls).toEqual([['chat', SAFE]]);
	});

	// contract-test: tooling
	it('stay on the device when the check keeps failing', async () => {
		h.safe.mockRejectedValue(new Error('scan failed'));
		await expect(sayInCall('chat', TYPED, same)).rejects.toThrow('did not finish');
		expect(h.submit).not.toHaveBeenCalled();
	});

	// contract-test: tooling
	it('stay on the device when the newest entries cannot be read', async () => {
		h.fresh.mockRejectedValue(new Error('no answer'));
		await expect(sayInCall('chat', TYPED, same)).rejects.toThrow('did not finish');
		expect(h.submit).not.toHaveBeenCalled();
	});

	// contract-test: tooling
	it('stay on the device when the check is interrupted until the time is over', async () => {
		vi.useFakeTimers();
		try {
			h.safe.mockImplementation(async () => {
				vi.advanceTimersByTime(10_000);
				throw interrupted('PrivacySendContextChangedError');
			});
			await expect(sayInCall('chat', TYPED, same)).rejects.toThrow('did not finish');
			expect(h.submit).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});

	// contract-test: tooling
	it('stay on the device when the account or team changes during the check', async () => {
		let unchanged = true;
		h.safe.mockImplementation(async () => {
			unchanged = false;
			return SAFE;
		});
		await expect(sayInCall('chat', TYPED, () => unchanged)).rejects.toThrow('sender changed');
		expect(h.submit).not.toHaveBeenCalled();
	});

	// contract-test: tooling
	it('are reported as not sent when the call does not take them', async () => {
		h.submit.mockResolvedValue(false);
		expect(await sayInCall('chat', TYPED, same)).toBe(false);
	});
});

// Every source file of the timeline, as text.
const SOURCES = import.meta.glob<string>(['../../**/*.{ts,svelte}', '!../../**/*.test.ts'], {
	query: '?raw',
	import: 'default',
	eager: true
});

/** The two ways to hand typed words to a call: the call's own function, and its message by name. */
const TO_THE_CALL = /\bsubmitText\b|\btext_input\b/;

describe('the way of typed words into a call', () => {
	// contract-test: tooling
	it('is this one function: no other file of the timeline goes around the privacy check', () => {
		expect(Object.keys(SOURCES).length, 'the timeline is really read').toBeGreaterThan(50);
		const senders = Object.keys(SOURCES).filter((file) => TO_THE_CALL.test(SOURCES[file]));
		expect(senders).toEqual(['./sayInCall.ts']);
	});
});
