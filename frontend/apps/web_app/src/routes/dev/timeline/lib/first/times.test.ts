// contract-test-file: tooling
/** The first screen against the approved file: the same moments give the same picture. */
import { describe, expect, it } from 'vitest';
import { TIME, answerAt, ideaAt, idleAt, pictureAt, wordsAt } from './times';

const phone = { w: 406, h: 876 };
const slot = { x: 33, y: 143, w: 340, h: 202.5 };

describe('the first screen', () => {
	it('fills the screen until the question is saved, whatever time has passed', () => {
		const full = 'inset(0px 0px 0px 0px round 0px)';
		expect(pictureAt(0, phone.w, phone.h, null).clip).toBe(full);
		expect(pictureAt(9, phone.w, phone.h, null).clip).toBe(full);
		expect(pictureAt(TIME.shrink[0], phone.w, phone.h, slot).clip).toBe(full);
	});

	it('ends exactly on the picture of the card', () => {
		const { clip, world } = pictureAt(TIME.shrink[1], phone.w, phone.h, slot);
		expect(clip).toBe(`inset(143px 33px ${876 - 143 - 202.5}px 33px round 20px)`);
		expect(world).toContain(`scale(${340 / 406})`);
	});

	it('takes the words away first, the tapped question last', () => {
		expect(wordsAt(0)).toEqual({ hello: { opacity: 1, y: -0 }, other: { opacity: 1, y: 0 }, chosen: { opacity: 1, scale: 1 } });
		expect(wordsAt(0.3).hello.opacity).toBe(0);
		expect(wordsAt(0.3).chosen.opacity).toBeCloseTo(0.5);
	});

	it('never shows the answer earlier than 1.9 seconds after the question', () => {
		expect(answerAt(1.9, 0.4)).toBe(0);
		expect(answerAt(2.5, 0.4)).toBeCloseTo(1);
		expect(answerAt(5, Infinity)).toBe(0);
		expect(answerAt(5, 4.7)).toBeCloseTo(0.5);
	});

	it('brings the ideas in one after the other', () => {
		expect(ideaAt(1.1, 0)).toEqual({ opacity: 0, y: 26 });
		expect(ideaAt(1.4, 0).opacity).toBeCloseTo(0.5);
		expect(ideaAt(1.4, 1).opacity).toBeLessThan(0.5);
		expect(ideaAt(1.7, 0)).toEqual({ opacity: 1, y: 0 });
	});

	it('keeps the balloon beside the question cards on a laptop and as drawn on a phone', () => {
		for (const [w, h] of [[1180, 820], [1280, 800], [1440, 900], [1920, 1080]]) {
			const k = Math.max(h / 876, w / 1640);
			for (let t = 0; t < 30; t++) {
				const middle = w / 2 + (idleAt(t, w, h).balloon.x - 203) * k;
				expect(middle + 42 * k, 'left of the cards').toBeLessThanOrEqual(w / 2 - 225 - 29);
				expect(middle - 42 * k, 'on the screen').toBeGreaterThanOrEqual(0);
			}
			expect(idleAt(0, w, h, 1).balloon.x, 'on the card it is where the file has it').toBe(96);
		}
		expect(idleAt(0, phone.w, phone.h).balloon.x).toBe(96);
		expect(idleAt(0, 820, 1180).balloon.x).toBe(96);
	});

	it('keeps the balloon between the words and the cards on every phone', () => {
		for (const [w, h] of [[375, 667], [375, 812], [390, 844], [430, 932]]) {
			const k = h / 876;
			for (let t = 0; t < 120; t++) {
				const { y, size } = idleAt(t, w, h).balloon;
				expect(y * k, 'below the words').toBeGreaterThanOrEqual(234);
				expect((y + 114 * size) * k, 'above the cards').toBeLessThanOrEqual(h - 337);
			}
			expect(idleAt(0, w, h, 1).balloon, 'on the card it is as drawn').toMatchObject({ y: 268, size: 1 });
			expect(idleAt(0, w, h, 1).clouds.y, 'and so is the sky').toBe(0);
		}
		expect(idleAt(0, 390, 844).balloon, 'a usual phone shows it as drawn').toMatchObject({ y: 268, size: 1 });
		expect(idleAt(0, 390, 844).clouds.y).toBe(0);
	});

	it('keeps balloon, birds and clouds below words that take a line more on a phone', () => {
		for (const [w, h] of [[375, 667], [390, 844]])
			for (const words of [259, 284]) {
				const k = Math.max(h / 876, w / 1640);
				for (let t = 0; t < 60; t += 0.5) {
					const { balloon, birds } = idleAt(t, w, h, 0, words);
					expect(balloon.y * k, 'the balloon').toBeGreaterThanOrEqual(words);
					expect((257 + birds.y) * k, 'the birds').toBeGreaterThanOrEqual(words);
				}
			}
	});

	it('lets the train come back without end, on every width', () => {
		for (const [w, h] of [[406, 876], [1440, 900]]) {
			for (const t of [0, 10, 100, 1000]) {
				const { x } = idleAt(t, w, h).train;
				const right = w / Math.max(h / 876, w / 1640) / 2 + 203;
				expect(x).toBeLessThanOrEqual(right + 20);
				expect(x).toBeGreaterThan(-right - 360);
			}
		}
	});
});
