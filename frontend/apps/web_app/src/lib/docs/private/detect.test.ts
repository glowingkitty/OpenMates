import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { coveredKinds, findPrivate, partsOf, partsOfPlaceholders, restorePIIInText } from './detect';
import { lockedText, messageScenes, SENTENCE } from './MessageScenes';

// The encryption asks `window` for btoa, as in a browser.
beforeEach(() => vi.stubGlobal('window', globalThis));
afterEach(() => vi.unstubAllGlobals());

describe('findPrivate', () => {
	// contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude
	it('finds a phone number and replaces it as the composer does', async () => {
		const text = 'My number is 0151 2345678, call me tomorrow';
		const found = await findPrivate(text);
		expect(found.matches.map((m) => m.type)).toEqual(['PHONE']);
		expect(found.matches[0].match).toBe('0151 2345678');
		expect(found.sent).toBe(`My number is ${found.matches[0].placeholder}, call me tomorrow`);
		expect(found.matches[0].placeholder).toMatch(/^\[PHONE_1_678\]$/);
		expect(restorePIIInText(found.sent, found.mappings)).toBe(text);
	});

	// contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude
	it('numbers each type from 1 and ends the placeholder with the last three characters', async () => {
		const found = await findPrivate('Mail a@wolf.de and b@wolf.com');
		expect(found.matches.map((m) => m.placeholder)).toEqual(['[EMAIL_1_.de]', '[EMAIL_2_com]']);
	});

	// contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude
	it('returns the text unchanged when nothing private is in it', async () => {
		const found = await findPrivate('Hello there, how are you today?');
		expect(found).toMatchObject({ matches: [], sent: 'Hello there, how are you today?', parts: [{ text: 'Hello there, how are you today?' }] });
	});

	// contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude
	it('cuts the text at the finds without losing a character', async () => {
		const text = 'Mail a@wolf.de now';
		const found = await findPrivate(text);
		expect(partsOf(text, found.matches).map((p) => p.text).join('')).toBe(text);
		expect(found.parts.filter((p) => p.placeholder)).toHaveLength(1);
	});

	// contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude
	it('answers for the empty text', async () => {
		expect((await findPrivate('')).sent).toBe('');
	});

	// contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude
	it('lists only kinds that have a way to be found, names and addresses only with the model', () => {
		const ids = (names: boolean) => coveredKinds(names).map((k) => k.id);
		expect(ids(false)).toEqual(['emails', 'phones', 'cards', 'keys', 'ids', 'banks']);
		expect(ids(true)).toEqual(['names', 'emails', 'phones', 'addresses', 'cards', 'keys', 'ids', 'banks']);
	});
});

describe('message scenes', () => {
	// contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude
	it('derives every scene from the real functions', async () => {
		const scenes = await messageScenes();
		const ph = scenes.found.matches[0].placeholder;
		expect(scenes.sentence).toBe(SENTENCE);
		expect(scenes.sent).toBe(`Tell ${ph} that I am ten minutes late`);
		expect(scenes.answer).toContain(ph);
		expect(scenes.restored).toContain('anna@wolf.de');
		expect(scenes.restored).not.toContain(ph);
		expect(partsOfPlaceholders(scenes.answer, scenes.found.mappings).some((p) => p.placeholder === ph && p.text === 'anna@wolf.de')).toBe(true);
	});

	// contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude
	it('locks the sentence so that the stored form does not contain it', async () => {
		const a = await lockedText(SENTENCE);
		const b = await lockedText(SENTENCE);
		expect(a).not.toContain('anna');
		expect(a).not.toBe(b);
	});
});

describe('nothing typed leaves the browser', () => {
	// contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude
	it('makes no request, beacon, socket or storage write while finding, replacing, restoring and locking', async () => {
		const forbidden = vi.fn(() => {
			throw new Error('typed text must not leave the page');
		});
		vi.stubGlobal('fetch', forbidden);
		vi.stubGlobal('XMLHttpRequest', forbidden);
		vi.stubGlobal('WebSocket', forbidden);
		vi.stubGlobal('EventSource', forbidden);
		vi.stubGlobal('Worker', forbidden);
		if (typeof navigator !== 'undefined') vi.stubGlobal('navigator', { ...navigator, sendBeacon: forbidden });
		const store = { setItem: forbidden, removeItem: forbidden, clear: forbidden, getItem: () => null };
		vi.stubGlobal('localStorage', store);
		vi.stubGlobal('sessionStorage', store);
		vi.stubGlobal('indexedDB', { open: forbidden });
		const log = vi.spyOn(console, 'log');
		const warn = vi.spyOn(console, 'warn');
		const info = vi.spyOn(console, 'info');
		const found = await findPrivate('Call 0151 2345678 or mail a@wolf.de');
		restorePIIInText(found.sent, found.mappings);
		await messageScenes();
		await lockedText(SENTENCE);
		expect(forbidden).not.toHaveBeenCalled();
		for (const spy of [log, warn, info]) expect(spy).not.toHaveBeenCalled();
	});
});
