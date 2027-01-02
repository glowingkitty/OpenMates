/** Mixing of colours and the check that text can be read on them. */
const LIGHT = '#ffffff';
const DARK = '#17191e';

const channels = (color: string): number[] => [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));
const fromChannels = (values: number[]): string =>
	`#${values.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`;

export function blend(from: string, to: string, share: number): string {
	const target = channels(to);
	return fromChannels(channels(from).map((v, i) => v + (target[i] - v) * share));
}

function brightness(color: string): number {
	const [r, g, b] = channels(color).map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
	const [x, y] = [brightness(a), brightness(b)];
	return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** White or near black, whichever reads better on all of these backgrounds. */
export function onto(...backgrounds: string[]): string {
	const worst = (ink: string) => Math.min(...backgrounds.map((color) => contrast(color, ink)));
	return worst(LIGHT) >= worst(DARK) ? LIGHT : DARK;
}

/** Hue in degrees, saturation and lightness from 0 to 1. */
export function fromHsl(h: number, s: number, l: number): string {
	const part = (n: number) => {
		const k = (n + h / 30) % 12;
		return 255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
	};
	return fromChannels([part(0), part(8), part(4)]);
}

export function toHsl(color: string): [number, number, number] {
	const [r, g, b] = channels(color).map((v) => v / 255);
	const most = Math.max(r, g, b);
	const least = Math.min(r, g, b);
	const range = most - least;
	const sum = most + least;
	const turn = !range ? 220 / 60
		: most === r ? ((g - b) / range + 6) % 6
			: most === g ? (b - r) / range + 2 : (r - g) / range + 4;
	return [turn * 60, sum === 0 || sum === 2 ? 0 : range / (1 - Math.abs(sum - 1)), sum / 2];
}

/** The same colour, lighter or darker until it can be read on all of these backgrounds. */
export function clear(color: string, backgrounds: string[], least = 4.5): string {
	const [h, s, l] = toHsl(color);
	const step = onto(...backgrounds) === LIGHT ? 0.02 : -0.02;
	let light = l;
	let found = color;
	for (let i = 0; i < 50 && Math.min(...backgrounds.map((b) => contrast(found, b))) < least; i++) {
		light += step;
		found = fromHsl(h, s, Math.max(0, Math.min(1, light)));
	}
	return found;
}
