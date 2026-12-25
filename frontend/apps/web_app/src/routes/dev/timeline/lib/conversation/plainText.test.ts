/** The words of an answer in the conversation and the call bar. */
import { describe, expect, it, vi } from 'vitest';
import { plainText } from './plainText';

// The unit setup does not resolve the package by name: this is the real one, by path.
vi.mock('@openmates/ui/src/message_parsing/voiceDeliveryCues', () =>
	import('../../../../../../../../packages/ui/src/message_parsing/voiceDeliveryCues')
);

describe('plainText', () => {
	// contract-test: tooling
	it('never shows the marks for the voice in an answer from a call', () => {
		expect(plainText('They flew home.\n\n<!-- voice:thoughtful -->After that they landed. <!-- voice:short pause -->All were well.')).toBe(
			'They flew home.\nAfter that they landed. All were well.'
		);
	});

	// contract-test: tooling
	it('hides a mark that is still arriving', () => {
		expect(plainText('They flew home. <!-- voice:thou')).toBe('They flew home.');
	});

	// contract-test: tooling
	it('keeps an ordinary answer as it is', () => {
		expect(plainText('Use **two cups** of water.\n\n- Rinse the rice')).toBe('Use two cups of water.\nRinse the rice');
	});
});
