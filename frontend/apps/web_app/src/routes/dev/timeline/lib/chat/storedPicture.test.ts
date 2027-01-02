// contract-test-file: tooling
import { beforeEach, describe, expect, it, vi } from 'vitest';

const kept = vi.hoisted(() => ({ value: undefined as unknown }));
vi.mock('@repo/ui', () => ({ chatDB: { getChat: async () => ({ messages_v: 3 }) } }));
vi.mock('../data/pictureStore', () => ({ keptPicture: async () => kept.value }));

import { storedPictureOf } from './storedPicture';

const drawn = { layout: 'results', info: { template: 'fact', about: 'Einstein', answer: '1879' }, heading: 'Einstein' };

describe('the picture stored for an answer', () => {
	beforeEach(() => (kept.value = undefined));

	it('is used for the answer it was made for and counts as a real picture', async () => {
		kept.value = { picture: { drawn, answer: 'a1' }, current: true };
		const made = await storedPictureOf('c', 'a1', 'x');
		expect(made?.stored).toBe(true);
		expect(made?.picture.drawn?.info).toEqual(drawn.info);
	});

	it('is never put above an answer it was not made for', async () => {
		kept.value = { picture: { drawn, answer: 'a1' }, current: true };
		expect(await storedPictureOf('c', 'a2', 'x')).toBeUndefined();
	});

	it('ignores a kept question or a real visual', async () => {
		kept.value = { picture: { message: 'hi', answer: 'a1' }, current: true };
		expect(await storedPictureOf('c', 'a1', 'x')).toBeUndefined();
	});
});
