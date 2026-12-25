/**
 * Times and curves of the first screen of a new account, taken as they are from the approved file
 * docs/design-concepts/timeline-2026-12/first-steps/index.html (TIME, idle() and seek()).
 * Everything here is computed from a moment, so any moment can be drawn and compared.
 */
export type Span = readonly [number, number];

/** Seconds after the question was asked. */
export const TIME = {
	press: [0, 0.25],
	texts: [0, 0.3],
	chosen: [0.15, 0.45],
	shrink: [0.25, 1.2],
	controls: [0.7, 1.2],
	bubble: [1.15, 1.5],
	ideas: 1.1,
	ideaStep: 0.12,
	ideaLen: 0.6,
	/** The answer's own picture never comes earlier than this. */
	answerFrom: 1.9,
	answerLen: 0.6
} as const;

/** The size the scene is drawn in; a wide screen shows more of it to both sides. */
export const SCENE = { w: 406, h: 876, wide: 1640 } as const;

export const clamp = (v: number): number => Math.max(0, Math.min(1, v));
export const ease = (v: number): number => (v < 0.5 ? 4 * v ** 3 : 1 - (-2 * v + 2) ** 3 / 2);
export const mix = (a: number, b: number, v: number): number => a + (b - a) * v;
export const span = (s: number, [a, b]: Span): number => clamp((s - a) / (b - a));

export interface Box {
	x: number;
	y: number;
	w: number;
	h: number;
}

export const fullScale = (w: number, h: number): number => Math.max(h / SCENE.h, w / SCENE.wide);

/** Half the width of the two question cards, and the free space between them and the balloon. */
const CARDS = 225;
const BESIDE = 30;
/** Half the width of the balloon, and how far it sways to each side, in the scene. */
const BALLOON = 42;
const SWAY = 20;

/**
 * Where the balloon hovers. On a wide screen the question cards reach up to it, so it stands to the
 * left of them (owner, 25 Dec); where that has no room it is where the file has it. On its way into
 * the card (`e` from 0 to 1) it comes back there, because the card shows only the middle of the scene.
 */
function balloonAt(w: number, h: number, e: number): number {
	const k = fullScale(w, h);
	const beside = CARDS + BESIDE + (BALLOON + SWAY) * k;
	const drawn = 96;
	return w / 2 < beside + (BALLOON + SWAY) * k ? drawn : mix(SCENE.w / 2 - beside / k, drawn, e);
}

/** On a phone: where the words end from the top when each has its usual lines, and where the cards begin from the bottom. */
const PHONE = { below: 700, words: 234, cards: 337 };
/** The height of the balloon, the free space above and below it, and how far it floats up and down, in the scene. */
const TALL = 114;
const AIR = 4;
const FLOAT = 24;
const HOVER = 268;
/** The highest point the birds and the clouds reach, in the scene. */
const SKY = 243;

/**
 * How high the balloon hovers, how large it is and how much of its floating is left. As the file has
 * it wherever that fits; on a short phone it stays between the words and the cards, a little smaller.
 */
function heightAt(w: number, h: number, e: number, words: number): { y: number; size: number; float: number } {
	if (w >= PHONE.below) return { y: HOVER, size: 1, float: 1 };
	const k = fullScale(w, h);
	const top = words / k;
	const room = (h - PHONE.cards) / k - top;
	const size = Math.max(0.5, Math.min(1, (room - 6 * AIR) / TALL));
	const float = clamp((room - 2 * AIR - size * TALL) / 2 / FLOAT);
	const y = float < 1 ? top + AIR + float * FLOAT : Math.max(HOVER, top + FLOAT);
	return { y: mix(y, HOVER, e), size: mix(size, 1, e), float: mix(float, 1, e) };
}

/** How much lower the birds and the clouds are on a short phone, so they too stay below the words. */
function skyAt(w: number, h: number, e: number, words: number): number {
	return w >= PHONE.below ? 0 : mix(Math.max(0, words / fullScale(w, h) - SKY), 0, e);
}

/**
 * Where the moving things are `t` seconds after the start, on a screen `w` by `h`. `words` is where
 * the words end from the top; in some languages they take a line more.
 */
export function idleAt(t: number, w: number, h: number, e = 0, words: number = PHONE.words) {
	const right = w / fullScale(w, h) / 2 + SCENE.w / 2;
	const length = right * 2 + 320;
	const high = heightAt(w, h, e, words);
	const lower = skyAt(w, h, e, words);
	let train = -190 + t * 95;
	if (train > right + 20) train -= length * Math.ceil((train - right - 20) / length);
	return {
		train: { x: train, y: 473 },
		balloon: {
			x: balloonAt(w, h, e) + Math.sin(t * 0.25) * SWAY,
			y: high.y - (Math.sin(t * 1.1) * 9 + Math.sin(t * 0.2) * 15) * high.float,
			size: high.size
		},
		clouds: { x: Math.sin(t * 0.1) * 40, y: lower },
		birds: { x: -Math.sin(t * 0.13) * 100, y: lower + Math.sin(t * 2) * 4 - Math.sin(t * 0.2) * 10 },
		/** Size of the light around the sun, 1 = as drawn. */
		glow: (66 + Math.sin(t * 1.6) * 7) / 66
	};
}

/** The picture `s` seconds after the question, on its way from the full screen into `slot`. */
export function pictureAt(s: number, w: number, h: number, slot: Box | null) {
	const e = slot ? ease(span(s, TIME.shrink)) : 0;
	const to = slot ?? { x: 0, y: 0, w, h };
	const x = mix(0, to.x, e);
	const y = mix(0, to.y, e);
	const pw = mix(w, to.w, e);
	const ph = mix(h, to.h, e);
	const k = mix(fullScale(w, h), to.w / SCENE.w, e);
	return {
		clip: `inset(${y}px ${w - x - pw}px ${h - y - ph}px ${x}px round ${mix(0, 20, e)}px)`,
		world: `translate(${x + pw / 2 - (SCENE.w / 2) * k}px, ${y + ph / 2 - (SCENE.h / 2) * k}px) scale(${k})`
	};
}

/** The words and the buttons of the first screen. `chosen` is the button that was tapped. */
export function wordsAt(s: number) {
	const gone = span(s, TIME.texts);
	return {
		hello: { opacity: 1 - gone, y: -18 * gone },
		other: { opacity: 1 - gone, y: 20 * gone },
		chosen: { opacity: 1 - span(s, TIME.chosen), scale: 1 - Math.sin(span(s, TIME.press) * Math.PI) * 0.05 }
	};
}

/** How far the idea at this place under For you has come in. */
export function ideaAt(s: number, place: number) {
	const v = ease(clamp((s - TIME.ideas - place * TIME.ideaStep) / TIME.ideaLen));
	return { opacity: v, y: 26 * (1 - v) };
}

/** How much of the answer's own picture shows; `ready` = seconds after the question it was there. */
export const answerAt = (s: number, ready: number): number => clamp((s - Math.max(ready, TIME.answerFrom)) / TIME.answerLen);
