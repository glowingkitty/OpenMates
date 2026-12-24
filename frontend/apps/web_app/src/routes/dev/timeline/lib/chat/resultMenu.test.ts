// contract-test-file: tooling
/** Which result a press on "..." means, and what may be done with it. */
import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
	vi.stubGlobal('$state', <T>(value: T): T => value);
});

const { mayDownload, maySave, resultOf } = await import('./resultMenu.svelte');

const rect = { left: 10, top: 20, width: 100, height: 40 };
/** Only what the code reads of an element: its attributes. */
const box = (attrs: Record<string, string>): Element => ({ getAttribute: (name: string) => attrs[name] ?? null }) as unknown as Element;
const press = (attrs: Record<string, unknown>, dom: Record<string, string>, at?: { x: number; y: number }) =>
	resultOf({ node: { type: { name: 'embed' }, attrs }, dom: box(dom), rect, ...at }, 'm1');

describe('the pressed result', () => {
	it('takes the stored id, not the id the editor made up', () => {
		const r = press({ type: 'code-code', id: 'made-up', contentRef: 'embed:e1' }, { 'data-embed-id': 'made-up' });
		expect(r).toMatchObject({ embedId: 'e1', type: 'code-code', appId: 'code', messageId: 'm1', x: 60, y: 40 });
	});
	it('in a group, takes the one under the finger', () => {
		const r = press(
			{ type: 'app-skill-use-group', contentRef: 'embed:first' },
			{ 'data-embed-id': 'second', 'data-app-id': 'web', 'data-skill-id': 'search' },
			{ x: 5, y: 6 }
		);
		expect(r).toMatchObject({ embedId: 'second', type: 'app-skill-use', appId: 'web', skillId: 'search', x: 5, y: 6 });
	});
	it('knows a large preview by its id or its short name', () => {
		expect(press({ embedRef: 'short-Ab1', appId: 'docs' }, {})).toMatchObject({ embedId: 'short-Ab1', type: '', appId: 'docs' });
	});
	it('leaves a focus mode and anything without an id alone', () => {
		expect(press({ type: 'focus-mode-activation', contentRef: 'embed:f' }, {})).toBeUndefined();
		expect(press({ type: 'website' }, {})).toBeUndefined();
	});
});

describe('what may be done with it', () => {
	const of = (appId: string, skillId = '') => press({ type: 'app-skill-use', contentRef: 'embed:e' }, { 'data-app-id': appId, 'data-skill-id': skillId })!;
	it('offers a download only where there is a file', () => {
		expect(['code', 'docs', 'sheets'].map((app) => mayDownload(of(app)))).toEqual([true, true, true]);
		expect(mayDownload(of('images', 'generate'))).toBe(true);
		expect(mayDownload(of('images', 'search'))).toBe(false);
		expect(mayDownload(of('videos', 'get_transcript'))).toBe(true);
		expect(mayDownload(of('web', 'search'))).toBe(false);
	});
	it('offers saving for the results the app can save', () => {
		expect(maySave(of('events', 'event'))).toBe(true);
		expect(maySave(of('events', 'search'))).toBe(false);
	});
});
