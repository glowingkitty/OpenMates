/**
 * The main address shows the timeline and nothing else: the page names no previous page, and the
 * deployed configuration gives the address its Permissions-Policy (a prerendered page passes no
 * server hook).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../../../../..');
const read = (file: string): string => readFileSync(resolve(root, file), 'utf8');

describe('the main address', () => {
	// contract-test: tooling
	it('mounts the timeline and no other page', () => {
		const page = read('frontend/apps/web_app/src/routes/+page.svelte');
		expect(page).toContain('<TimelinePage />');
		expect(page).not.toMatch(/legacy|LegacyApp|import\(/i);
	});

	// contract-test: tooling
	it('allows the microphone and the camera for the page itself and nothing wider', () => {
		const config = JSON.parse(read('frontend/apps/web_app/vercel.json')) as { headers: { source: string; headers: { key: string; value: string }[] }[] };
		const rule = config.headers.find((entry) => entry.source === '/');
		const policy = rule?.headers.find((header) => header.key === 'Permissions-Policy')?.value ?? '';
		expect(policy).toContain('microphone=(self)');
		expect(policy).toContain('camera=(self)');
		expect(policy).not.toContain('*');
	});
});
