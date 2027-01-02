/** The list shown is the one the server accepts. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CALL_MODELS, callModel } from './callModels';

describe('the models for calls', () => {
	// contract-test: tooling
	it('are those of the server, in its order', () => {
		const file = resolve(__dirname, '../../../../../../../../../backend/shared/python_utils/fast_voice_settings.py');
		const line = /^CALL_MODELS: [^=]+= \((.+)\)$/m.exec(readFileSync(file, 'utf8'));
		expect(line?.[1].match(/[\w.-]+\/[\w.-]+/g)).toEqual([...CALL_MODELS]);
	});
	// contract-test: tooling
	it('fall back to the default for an unknown choice', () => {
		expect(callModel('anthropic/claude-haiku-5-5')).toBe('anthropic/claude-haiku-5-5');
		expect(callModel(null)).toBe('openai/gpt-6-luna');
		expect(callModel('other/model')).toBe('openai/gpt-6-luna');
	});
});
