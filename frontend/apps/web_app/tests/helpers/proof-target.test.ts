// contract-test-file: tooling
/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * Unit tests for the proof-target helper: env-derived stack, no dev default.
 */
import { describe, expect, it } from 'vitest';

const { resolveProofTarget } = require('./proof-target');

describe('resolveProofTarget', () => {
	it('uses the CI stack from the environment', () => {
		expect(resolveProofTarget({
			PLAYWRIGHT_TEST_BASE_URL: 'http://localhost:5173/',
			OPENMATES_E2E_API_URL: 'http://localhost:8000',
		})).toEqual({ baseUrl: 'http://localhost:5173', apiUrl: 'http://localhost:8000' });
	});

	it('falls back to OPENMATES_API_URL, then to the api host of an app host', () => {
		expect(resolveProofTarget({
			PLAYWRIGHT_TEST_BASE_URL: 'http://localhost:5173', OPENMATES_API_URL: 'http://localhost:8001',
		}).apiUrl).toBe('http://localhost:8001');
		expect(resolveProofTarget({ PLAYWRIGHT_TEST_BASE_URL: 'https://app.example.org' }).apiUrl)
			.toBe('https://api.example.org');
	});

	it('refuses to run without a base URL', () => {
		expect(() => resolveProofTarget({})).toThrow(/PLAYWRIGHT_TEST_BASE_URL/);
	});
});
