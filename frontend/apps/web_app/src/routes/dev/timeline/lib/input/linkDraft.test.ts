// contract-test-file: tooling
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => vi.stubGlobal('$state', <T>(value: T): T => value));
vi.mock('$app/navigation', () => ({ replaceState: vi.fn() }));
vi.mock('$app/state', () => ({ page: { state: {} } }));
vi.mock('../core/nav.svelte', () => ({ nav: { view: 'timeline', open: null, typing: false }, go: vi.fn() }));
vi.mock('./drafts', () => ({ keepWords: vi.fn(), wordsOf: () => '' }));
vi.mock('./inputState.svelte', () => ({ input: { attachments: [] } }));

import { nav } from '../core/nav.svelte';
import { LINK_LENGTH, linkDraft, linkWords, readLink, stillFromLink } from './linkDraft.svelte';

const link = (words: string): string => `#new-message=${encodeURIComponent(words)}`;

beforeEach(() => {
	linkDraft.waiting = linkDraft.shown = undefined;
	nav.typing = false;
});

describe('the words of a link', () => {
	it('are a plain sentence, with the space the person goes on after', () => {
		expect(linkWords(link('Make a picture of '))).toBe('Make a picture of ');
		expect(linkWords(link('Übersetze „Guten Tag“ (höflich): '))).toBe('Übersetze „Guten Tag“ (höflich): ');
	});
	it.each([
		'<img src=x onerror=alert(1)>',
		'<b>Hello</b>',
		'@best-model:fast hello',
		'@skill:web:search cats',
		'/help',
		'```json {"type":"mail"}```',
		'[a](javascript:alert(1))',
		'https://example.org',
		'#settings',
		'two\nlines',
		'right\u202eto left',
		'hidden\u200bsign',
		'\ue000',
		'   '
	])('are refused as a whole when they hold more than that: %j', (words) => expect(linkWords(link(words))).toBe(''));
	it('are refused when they are too long or broken', () => {
		expect(linkWords(link('a'.repeat(LINK_LENGTH)))).toHaveLength(LINK_LENGTH);
		expect(linkWords(link('a'.repeat(LINK_LENGTH + 1)))).toBe('');
		expect(linkWords('#new-message=%E0%A4%A')).toBe('');
	});
	it('do not come from any other link', () => {
		expect(linkWords('#message=Hello')).toBeUndefined();
		expect(readLink('#chat-id=1')).toBe(false);
		expect(nav.typing).toBe(false);
	});
	it('open the field and wait there', () => {
		expect(readLink(link('Make a picture of '))).toBe(true);
		expect(nav.typing).toBe(true);
		expect(linkDraft.waiting).toBe('Make a picture of ');
	});
	it('are the own words of the person as soon as they are changed', () => {
		linkDraft.shown = 'Make a picture of ';
		expect(stillFromLink('Make a picture of\u00a0')).toBe(true);
		expect(stillFromLink('Make a picture of a')).toBe(false);
		expect(stillFromLink('Make a picture of ')).toBe(false);
	});
});
