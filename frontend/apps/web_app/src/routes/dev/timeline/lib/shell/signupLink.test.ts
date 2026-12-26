/** The step that a sign-up address names. */
import { describe, expect, it } from 'vitest';
import { signupStepOf } from './signupLink';

describe('the sign-up address', () => {
	// contract-test: tooling
	it('names the step', () => {
		expect(signupStepOf('#signup/basics')).toBe('basics');
		expect(signupStepOf('#signup/one-time-codes')).toBe('one-time-codes');
	});
	// contract-test: tooling
	it('is nothing for another address or a step that is none', () => {
		for (const hash of ['', '#signup', '#signup/', '#signup/a/b', '#signup/a b', '#login', '#chat-id=c1']) expect(signupStepOf(hash)).toBeNull();
	});
});
