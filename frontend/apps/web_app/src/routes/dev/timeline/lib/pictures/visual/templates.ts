/**
 * The approved picture templates, copied from the design source (`tpl.js`) without redrawing them.
 * A template gets checked data and draws on a canvas of 1000 x 625. Differences from the source, each
 * for a reason: photos come only from the app, sums and clocks are computed, marks are set before
 * escaping, and `phrase` has no "Hear it" button because nothing plays inside a picture.
 */
import { EMOJI_FONT, MOODS, escapeHtml as esc, fit, label, marked, shorten, subject, svg, wide, type Mood, type Photo } from './canvas';
import { computeClocks, computeSum, formatNumber, type ClockSide, type SumStep } from './compute';

export type Scene = { mood: Mood; lang: string; photo?: Photo };
/** `mood` only where a template brings its own colours. */
export type Drawn = { html: string; mood?: Mood };
type Measure = { name: string; v: number };
type Side = { word: string; mark?: string; means: string; ex: string; exMark?: string };
type Block = { n: number; t: string };

export type DateData = { name?: string; emoji?: string; day?: string; year: string; place?: string; years?: { y: string; t: string }[] };
export type ScaleData = { shape?: 'height'; unit: string; unitLong?: string; main: Measure; other: Measure; note?: string };
export type ThreeData = { title: string; pick?: number; options: { n: string; t: string; emoji?: string; part?: number }[] };
export type YesNoData = { tone: 'good' | 'bad' | 'mind'; emoji?: string; answer: string; why: string; action?: string; also?: string };
export type ClocksData = { a: { place: string; zone: string; time: string }; b: { place: string; zone: string }; date: string };
export type StepsData = { title: string; time?: string; emoji?: string; steps: string[] };
export type FlowData = { title: string; emoji?: string; in: Block[]; out: Block[] };
export type VersusData = { a: Side; b: Side };
export type PhraseData = { title: string; parts: { o: string; s: string; m?: string }[] };
export type SumData = {
	title: string; rows: SumStep[]; total: string; decimals?: number; mark?: number; show?: 'total' | 'marked';
	lead?: string; unit?: string; tip?: string;
};
export type DayData = { word: string; line: string; emoji?: string; low?: boolean; limit: number; hours: { t: string; v: number }[] };
export type RankData = { title: string; unit?: string; rows: { t: string; v: number }[] };
export type FactData = { name?: string; emoji?: string; lead?: string; fact: string; line?: string };

const emoji = (text: string, size: number): string => `font:${size}px/1 ${EMOJI_FONT}">${esc(text)}`;

export function date(d: DateData, { mood: m, photo }: Scene): Drawn {
	const all = (d.years ?? []).slice(0, 3);
	// A year is never cut ("1000 v. Ch…" would be wrong): then the line of years is left out.
	const years = all.every((mark) => shorten(mark.y, 170) === mark.y) ? all : [];
	const last = years.length - 1;
	const long = (i: number) => !!years[i] && shorten(years[i].t, 150) !== years[i].t;
	const line = years.map((mark, i) => {
		const x = 424 + (i / last) * 520;
		const side = !i ? 'left' : i === last ? 'right' : 'center';
		const dot = x - { left: 0, center: 12, right: 24 }[side];
		const box = x - { left: 0, center: 95, right: 190 }[side];
		// Three labels share the line: a long one next to another long one gets less room, so that none touches the next.
		const beside = long(i - 1) || long(i + 1);
		const room = years.length < 3 ? 240 : !beside ? 172 : long(i) ? 150 : 138;
		return `<i style="position:absolute;left:${dot}px;top:477px;width:24px;height:24px;border-radius:50%;background:${m.ink}"></i>`
			+ `<div style="position:absolute;top:510px;width:190px;left:${box}px;text-align:${side};white-space:nowrap;${side === 'right' ? 'display:flex;flex-direction:column;align-items:flex-end' : ''}">`
			+ `<b style="font-size:${fit(mark.y, 33, wide(mark.y) > 8 ? 170 : 150)}px;display:block;line-height:1.15">${esc(mark.y)}</b>`
			+ `<span style="font-size:${fit(shorten(mark.t, room), 29, room)}px">${esc(shorten(mark.t, room))}</span></div>`;
	}).join('');
	// Words are wider than digits: they end before the edge and stand clear of the line above.
	const yearRoom = /\p{L}{4}/u.test(d.year) ? 520 : 560;
	const yearSize = fit(d.year, 190, yearRoom);
	return {
		html: subject(d.emoji ?? '⏳', photo, m, 0, 0, 370, 625)
			+ label(d.day ?? '', 416, 46, 540, 46)
			+ label(d.year, 408, 88 + Math.max(0, 130 - yearSize) / 2, yearRoom, 190, { b: 700, c: m.st, lh: 1 })
			+ label(d.place ?? '', 416, 296, 540, 44)
			+ (last > 0 ? `<i style="position:absolute;left:424px;right:56px;top:486px;height:6px;border-radius:3px;background:${m.st}"></i>${line}` : '')
	};
}

/** Sizes are always computed from the two values. */
export function scale(d: ScaleData, { mood: m, lang }: Scene): Drawn {
	const { main: A, other: B } = d;
	const big = Math.max(A.v, B.v);
	const long = d.unitLong || d.unit;
	const num = (value: number) => formatNumber(value, lang);
	if (d.shape === 'height') {
		const bar = (o: Measure, x: number, color: string) => {
			const h = Math.max(10, (o.v / big) * 410);
			return `<rect x="${x}" y="${500 - h}" width="150" height="${h}" rx="14" fill="${color}"/>`;
		};
		return {
			html: svg(`<rect y="500" width="1000" height="125" fill="${m.so}"/>${bar(A, 70, m.st)}${bar(B, 262, `${m.st}66`)}`)
				+ label(A.name, 40, 520, 210, 34, { a: 'center', b: 600 })
				+ label(B.name, 232, 520, 210, 34, { a: 'center' })
				+ label(`${num(B.v)} ${d.unit}`, 232, 564, 210, 30, { a: 'center' })
				+ label(num(A.v), 500, 96, 460, 180, { b: 700, c: m.st, lh: 1 })
				+ label(long, 506, 280, 450, 46)
				+ label(d.note ?? '', 506, 372, 440, 42, { lines: 2, lh: 1.2 })
		};
	}
	// Two things of similar size get smaller circles, so that the number keeps its place.
	const most = Math.min(215, 585 / (2 * (1 + Math.min(A.v, B.v) / big)));
	const ra = Math.max(6, (A.v / big) * most);
	const rb = Math.max(6, (B.v / big) * most);
	const [large, r, color, small, dot] = A.v >= B.v ? [A, ra, m.st, rb, m.ink] as const : [B, rb, `${m.st}55`, ra, m.st] as const;
	const x1 = 47 + r;
	const under = Math.min(480, 2 * (x1 - 22));
	const x2 = x1 + r + small + 34;
	const left = Math.max(640, x2 + small + 34);
	return {
		html: svg(`<circle cx="${x1}" cy="282" r="${r}" fill="${color}"/><circle cx="${x1 - r * 0.3}" cy="${282 - r * 0.34}" r="${r * 0.2}" fill="#fff" opacity=".22"/>`
			+ `<circle cx="${x2}" cy="282" r="${small}" fill="${dot}"/>`)
			+ label(`${large.name} ${num(large.v)} ${d.unit}`, x1 - under / 2, 540, under, 36, { a: 'center' })
			+ label(A.name, left, 150, 1000 - left - 34, 40)
			+ label(num(A.v), left - 4, 196, 1000 - left - 30, 120, { b: 700, lh: 1 })
			+ label(long, left, 330, 1000 - left - 34, 40)
			+ label(d.note ?? '', 560, 538, 400, 36, { a: 'right' })
	};
}

export function three(d: ThreeData, { mood: m }: Scene): Drawn {
	const options = d.options.slice(0, 3);
	const w = 1000 / options.length;
	return {
		html: label(d.title, 40, 38, 920, 42, { a: 'center' }) + options.map((o, i) => {
			const x = i * w + 22;
			const W = w - 44;
			const picked = i === d.pick;
			const c = picked ? m.on : 'inherit';
			return `<div style="position:absolute;left:${x}px;top:120px;width:${W}px;height:452px;border-radius:44px;background:${picked ? m.st : m.so}"></div>`
				+ (o.emoji
					? `<div style="position:absolute;left:${x}px;top:150px;width:${W}px;text-align:center;${emoji(o.emoji, 130)}</div>`
					: `<svg style="position:absolute;left:${x + W / 2 - 65}px;top:156px" width="130" height="130" viewBox="0 0 130 130">`
						+ `<circle cx="65" cy="65" r="52" fill="none" stroke="${picked ? '#ffffff40' : '#00000018'}" stroke-width="22"/>`
						+ `<circle cx="65" cy="65" r="52" fill="none" stroke="${picked ? m.on : m.st}" stroke-width="22" stroke-linecap="round" stroke-dasharray="${(o.part ?? (i + 1) / 3) * 326.7} 400" transform="rotate(-90 65 65)"/></svg>`)
				+ label(o.n, x + (/\p{L}{3}/u.test(o.n) ? 26 : 10), 312, W - (/\p{L}{3}/u.test(o.n) ? 52 : 20), 122, { a: 'center', b: 700, lh: 1.05, c })
				+ label(o.t, x + 14, 474, W - 28, 40, { a: 'center', c });
		}).join('')
	};
}

const TONES: Record<YesNoData['tone'], Mood> = {
	bad: { name: 'bad', bg: '#ffdcd6', ink: '#4a100c', st: '#c2211a', so: '#ffc0b6', on: '#fff' },
	good: { name: 'good', bg: '#d9f0e0', ink: '#0c3320', st: '#15783f', so: '#b3e0c2', on: '#fff' },
	mind: { name: 'mind', bg: '#ffe9bd', ink: '#40280c', st: '#a34a00', so: '#ffd27a', on: '#fff' }
};

export function yesno(d: YesNoData, { photo }: Scene): Drawn {
	const m = TONES[d.tone];
	// What to do is never cut: a long one takes a third line and the place of the addition below.
	const lines = d.action && shorten(d.action, 408, 2) !== d.action ? 3 : 2;
	const action = d.action && shorten(d.action, 408, lines);
	const sign = d.tone === 'bad'
		? `<g fill="none" stroke="${m.st}" stroke-width="26"><circle cx="254" cy="308" r="207"/><path d="M108 162l292 292"/></g>`
		: `<circle cx="254" cy="308" r="207" fill="none" stroke="${m.st}" stroke-width="22"/><circle cx="400" cy="462" r="62" fill="${m.st}"/>`
			+ (d.tone === 'good'
				? '<path d="M372 463l20 20 38-42" fill="none" stroke="#fff" stroke-width="15" stroke-linecap="round" stroke-linejoin="round"/>'
				: '<path d="M400 428v40M400 492v1" stroke="#fff" stroke-width="16" stroke-linecap="round"/>');
	return {
		mood: m,
		html: `<div style="position:absolute;left:44px;top:98px;width:420px;height:420px;border-radius:50%;background:${m.so}"></div>`
			+ (photo ? subject('', { url: photo.url }, m, 44, 98, 420, 420, 210)
				: `<div style="position:absolute;left:44px;top:98px;width:420px;height:420px;display:grid;place-items:center;${emoji(d.emoji ?? '', 230)}</div>`)
			+ svg(sign)
			// Below the sign, because the ring and the bar would cover it on the photo.
			+ (photo?.source ? label(photo.source, 44, 552, 420, 26, { a: 'center' }) : '')
			+ label(d.answer, 506, 52, 460, 150, { b: 700, c: m.st, lh: 1 })
			+ label(d.why, 508, 218, 440, 46, { lines: 3, lh: 1.2 })
			+ (action ? `<div style="position:absolute;left:506px;top:402px;width:456px;min-height:96px;background:${m.st};color:${m.on};border-radius:26px;padding:18px 24px;box-sizing:border-box;font-size:${fit(action, 37, 408, lines)}px;font-weight:600;line-height:1.2;display:flex;align-items:center;overflow-wrap:anywhere">${esc(action)}</div>` : '')
			+ label(lines === 3 ? '' : d.also ?? '', 508, 532, 450, 34)
	};
}

function sky(hour: number): readonly [string, string, string] {
	if (hour >= 7 && hour < 18) return ['#58b1f0', '#c9e8fb', '#0d2f4d'];
	if (hour >= 18 && hour < 21) return ['#5b4a8f', '#f7a072', '#ffffff'];
	return hour >= 5 && hour < 7 ? ['#6f7fb8', '#ffc9a0', '#1c2447'] : ['#0c1034', '#2c2f68', '#ffffff'];
}

export function clocks(d: ClocksData, { lang }: Scene): Drawn | null {
	const times = computeClocks(d.a, d.b, d.date, lang);
	if (!times) return null;
	const half = (side: ClockSide, i: number) => {
		const h = side.night;
		const s = sky(h);
		const night = h >= 21 || h < 5;
		return `<div style="position:absolute;left:${i * 500}px;top:0;width:500px;height:625px;background:linear-gradient(${s[0]},${s[1]});color:${s[2]}"><svg width="500" height="625" style="position:absolute;inset:0">`
			+ (night
				? `<circle cx="250" cy="150" r="54" fill="#f5edcf"/><circle cx="276" cy="134" r="50" fill="${s[0]}"/><g fill="#fff"><circle cx="70" cy="90" r="3"/><circle cx="140" cy="200" r="2.5"/><circle cx="410" cy="80" r="3"/><circle cx="450" cy="210" r="2.5"/></g>`
				: `<circle cx="250" cy="${h >= 18 || h < 7 ? 164 : 150}" r="62" fill="#ffd24a"/>`)
			+ `<path d="M0 625v-66h64v-44h54v44h52v-70h64v70h52v-34h66v34h58v-56h54v56h36v66z" fill="${night ? '#171a48' : '#00000026'}"/></svg>`
			+ label(side.place, 20, 250, 460, 42, { a: 'center' })
			+ label(side.time, 14, 296, 472, 150, { a: 'center', b: 700, lh: 1.05 })
			+ label(side.day ?? '', 20, 462, 460, 34, { a: 'center' }) + '</div>';
	};
	return {
		html: half(times.a, 0) + half(times.b, 1)
			+ `<div style="position:absolute;left:404px;top:40px;width:192px;height:76px;border-radius:38px;background:#fff;color:#17191e;font-size:${fit(times.diff, 39, 150)}px;font-weight:700;display:grid;place-items:center">${esc(times.diff)}</div>`
	};
}

export function steps(d: StepsData, { mood: m, photo }: Scene): Drawn {
	const list = d.steps.slice(0, 4).map((step) => shorten(step, 352, 2));
	const h = (560 - (d.time ? 206 : 150)) / list.length;
	const size = Math.min(36, ...list.map((step) => fit(step, 36, 352, 2)));
	return {
		html: subject(d.emoji ?? '📋', photo, m, 0, 0, 500, 625)
			+ label(d.title, 540, 44, 430, 58, { b: 700, lines: 2, lh: 1.06 })
			+ (d.time ? label(d.time, 540, 172, 430, 38, { b: 600, c: m.st }) : '')
			+ list.map((step, i) => {
				const y = (d.time ? 240 : 188) + i * h;
				return `<b style="position:absolute;left:540px;top:${y}px;width:58px;height:58px;border-radius:50%;background:${m.st};color:${m.on};font-size:33px;display:grid;place-items:center">${i + 1}</b>`
					+ `<div style="position:absolute;left:616px;top:${y}px;width:356px;min-height:58px;display:flex;align-items:center;font-size:${size}px;font-weight:500;line-height:1.14;overflow-wrap:anywhere">${esc(step)}</div>`;
			}).join('')
	};
}

export function flow(d: FlowData): Drawn {
	const inside = ['#5bb0e3', '#ffc93d', '#7cc58a'];
	const outside = ['#ee6a35', '#8a6ad0', '#5bb0e3'];
	const blocks = (list: Block[], x0: number, colors: string[]) => {
		const all = list.flatMap((group, i) => Array<string>(Math.min(12, group.n)).fill(colors[i % colors.length]));
		const columns = all.length > 16 ? 6 : all.length > 6 ? 4 : all.length > 1 ? 2 : 1;
		const s = all.length > 16 ? 36 : columns === 4 ? 56 : all.length === 1 ? 120 : 90;
		const width = columns * s + (columns - 1) * 10;
		const height = Math.ceil(all.length / columns) * (s + 10) - 10;
		return all.map((color, i) => `<rect x="${x0 - width / 2 + (i % columns) * (s + 10)}" y="${270 - height / 2 + Math.floor(i / columns) * (s + 10)}" width="${s}" height="${s}" rx="${s * 0.2}" fill="${color}"/>`).join('');
	};
	const names = (list: Block[], x: number, side: string, colors: string[]) => list.slice(0, 3).map((group, i) => {
		const text = shorten(group.t, 330);
		return `<div style="position:absolute;left:${x}px;top:${436 + i * 52}px;width:380px;display:flex;gap:14px;align-items:center;justify-content:${side};font-size:${fit(text, 40, 330)}px;font-weight:600;white-space:nowrap"><i style="width:26px;height:26px;border-radius:8px;background:${colors[i % colors.length]};flex:none"></i>${esc(text)}</div>`;
	}).join('');
	return {
		mood: { ...MOODS[1], name: 'flow', bg: '#fff', ink: '#1c2b38' },
		html: svg(`<rect width="500" height="625" fill="#dceefa"/><rect x="500" width="500" height="625" fill="#ffe6d6"/><rect x="396" y="166" width="208" height="208" rx="38" fill="#20303f"/>`
			+ '<g stroke="#20303f" stroke-width="12" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M316 270h52m-20-20l20 20-20 20M632 270h52m-20-20l20 20-20 20"/></g>'
			+ blocks(d.in, 168, inside) + blocks(d.out, 832, outside))
			+ `<div style="position:absolute;left:396px;top:166px;width:208px;height:208px;display:grid;place-items:center;${emoji(d.emoji ?? '⚙️', 112)}</div>`
			+ label(d.title, 40, 38, 920, 44, { a: 'center', b: 600 })
			+ names(d.in, 60, 'flex-start', inside) + names(d.out, 560, 'flex-end', outside)
	};
}

export function versus(d: VersusData): Drawn {
	const half = (o: Side, i: number) => {
		const [bg, ink, mark] = i ? ['#f7c843', '#2f2a6b', '#c33d17'] : ['#2f2a6b', '#ffffff', '#ff9c82'];
		const word = shorten(o.word, 400);
		const example = shorten(o.ex, 368, 3);
		// The marked words are bold and so a little wider: the longest one must still fit on a line.
		const size = Math.min(fit(example, 40, 368, 3), ...example.split(/\s+/).map((part) => fit(part, 40, 320)));
		return `<div style="position:absolute;left:${i * 500}px;top:0;width:500px;height:625px;background:${bg};color:${ink}">`
			+ `<div style="position:absolute;left:48px;top:62px;width:420px;font-size:${fit(word, 128, 400)}px;font-weight:700;letter-spacing:-.04em;line-height:1.1;white-space:nowrap">${marked(word, o.mark, `color:${mark}`)}</div>`
			+ label(o.means, 50, 218, 410, 46, { lines: 2, lh: 1.18, c: i ? '#4a3a05' : '#d8d4ff' })
			+ `<div style="position:absolute;left:40px;right:40px;bottom:46px;min-height:150px;border-radius:30px;background:${i ? '#ffffff66' : '#ffffff1f'};padding:24px 26px;font-size:${size}px;font-weight:500;line-height:1.25;display:flex;align-items:center;overflow-wrap:anywhere"><span>${marked(example, o.exMark, `color:${mark};font-weight:700`)}</span></div></div>`;
	};
	return { html: half(d.a, 0) + half(d.b, 1) };
}

export function phrase(d: PhraseData): Drawn | null {
	const colors = [['#dfe7fb', '#2647ac'], ['#ffe0c2', '#a84a06'], ['#dcefe6', '#14633a'], ['#f6dcec', '#99246b'], ['#ebe7de', '#55565e']];
	const parts = d.parts.slice(0, 5).map((part) => ({ ...part, m: part.m ?? '' }));
	const widths = parts.map((p) => Math.max(wide(p.o) * 1.05, wide(p.s) * 0.62, wide(p.m) * 0.45, 2.2));
	const total = widths.reduce((a, b) => a + b);
	const room = 1000 - 88 - (parts.length - 1) * 14;
	const size = Math.min(120, ...parts.map((p, i) => fit(p.o, 120, (widths[i] / total) * room - 26)));
	// Parts that would be cut even at the smallest size are better shown as one sentence.
	const cut = (text: string, i: number, less: number) => shorten(text, (widths[i] / total) * room - less) !== text;
	if (parts.some((p, i) => cut(p.o, i, 16) || cut(p.s, i, 12) || cut(p.m, i, 10))) return null;
	return {
		mood: { ...MOODS[0], name: 'phrase', bg: '#f8f4ec', ink: '#1b1b1f' },
		html: label(d.title, 46, 42, 900, 44)
			+ `<div style="position:absolute;left:44px;top:150px;width:912px;height:428px;display:flex;gap:14px">${parts.map((p, i) => {
				const w = (widths[i] / total) * room;
				const [bg, ink] = colors[i];
				return `<div style="width:${w}px;background:${bg};border-radius:32px;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;white-space:nowrap;overflow:hidden">`
					+ `<div style="font-size:${size}px;font-weight:700;line-height:1.3;color:${ink};font-family:'Lexend Deca','Noto Sans CJK JP','Noto Sans',sans-serif">${esc(p.o)}</div>`
					+ `<div style="font-size:${fit(p.s, 46, w - 22)}px;font-weight:600;margin-top:8px">${esc(p.s)}</div>`
					+ `<div style="font-size:${fit(p.m, 33, w - 20)}px;color:#55565e;margin-top:6px;min-height:40px">${esc(p.m)}</div></div>`;
			}).join('')}</div>`
	};
}

export function sum(d: SumData, { mood: m, lang }: Scene): Drawn | null {
	const result = computeSum(d.rows, lang, d.decimals, d.mark);
	const big = d.show === 'marked' ? result?.marked : result?.total;
	if (!result || !big) return null;
	const row = (t: string, v: string, size: number, room: number) => {
		const name = shorten(t, room - wide(`  ${v}`) * 26 * 0.585);
		return { name, size: fit(`${name}  ${v}`, size, room) };
	};
	const title = shorten(d.title, 350);
	const end = row(d.total, result.total, 46, 350);
	return {
		html: `<div style="position:absolute;left:58px;top:52px;width:430px;bottom:-20px;background:#fffdf6;color:#1c1f1d;border-radius:16px 16px 0 0;padding:36px 34px;box-sizing:border-box;box-shadow:0 18px 44px #0003">`
			+ `<div style="font-size:${fit(title, 42, 350)}px;font-weight:600;margin-bottom:20px;white-space:nowrap">${esc(title)}</div>`
			+ result.rows.map(({ t, v }, i) => {
				const line = row(t, v, 40, 356);
				return `<div style="display:flex;justify-content:space-between;gap:14px;font-size:${line.size}px;white-space:nowrap;padding:10px 14px;margin:4px -14px;border-radius:14px;${i === d.mark ? 'background:#ffe08a;font-weight:600' : ''}"><span>${esc(line.name)}</span><span>${esc(v)}</span></div>`;
			}).join('')
			+ '<div style="border-top:5px dashed #c9c5b6;margin:22px 0 18px"></div>'
			+ `<div style="display:flex;justify-content:space-between;font-size:${end.size}px;font-weight:700;white-space:nowrap"><span>${esc(end.name)}</span><span>${esc(result.total)}</span></div></div>`
			+ label(d.lead ?? '', 546, 108, 410, 44)
			+ label(big, 538, 164, 430, 170, { b: 700, lh: 1, c: m.st })
			+ label(d.unit ?? '', 546, 346, 410, 48)
			+ (d.tip ? `<div style="position:absolute;left:546px;top:462px;max-width:410px;box-sizing:border-box;background:${m.so};border-radius:24px;padding:16px 26px;font-size:${fit(shorten(d.tip, 356), 38, 356)}px;white-space:nowrap">${esc(shorten(d.tip, 356))}</div>` : '')
	};
}

export function day(d: DayData, { mood: m }: Scene): Drawn {
	const hours = d.hours.slice(0, 10);
	const most = Math.max(...hours.map((hour) => hour.v), 1e-9);
	const w = 884 / hours.length;
	const size = Math.min(...hours.map((hour) => fit(hour.t, 32, hour.t.length > 3 ? w - 14 : w)));
	return {
		html: `<div style="position:absolute;right:64px;top:44px;${emoji(d.emoji ?? '', 210)}</div>`
			+ label(d.word, 56, 38, 620, 150, { b: 700, lh: 1, c: m.st })
			+ label(d.line, 60, 206, 620, 48)
			+ hours.map((hour, i) => {
				const height = Math.max(8, (hour.v / most) * 210);
				const on = d.low ? hour.v <= d.limit : hour.v >= d.limit;
				return `<i style="position:absolute;left:${58 + i * w + 8}px;top:${545 - height}px;width:${w - 16}px;height:${height}px;border-radius:15px;background:${on ? m.st : m.so}"></i>`
					+ `<span style="position:absolute;left:${58 + i * w}px;top:556px;width:${w}px;text-align:center;white-space:nowrap;font-size:${size}px;font-weight:${on ? 700 : 400}">${esc(hour.t)}</span>`;
			}).join('')
	};
}

export function rank(d: RankData, { mood: m, lang }: Scene): Drawn {
	const rows = d.rows.slice(0, 5);
	const most = Math.max(...rows.map((row) => row.v), 1e-9);
	const h = 440 / rows.length;
	return {
		html: label(d.title, 50, 40, 900, 52, { b: 600 }) + rows.map((row, i) => {
			const y = 138 + i * h;
			const W = Math.max(26, (row.v / most) * 350);
			const b = i ? 500 : 700;
			return label(row.t, 50, y + h / 2 - 26, 280, 40, { b })
				+ `<i style="position:absolute;left:366px;top:${y + 8}px;width:${W}px;height:${h - 18}px;border-radius:18px;background:${i ? m.so : m.st}"></i>`
				+ label(formatNumber(row.v, lang) + (d.unit ? ` ${d.unit}` : ''), 366 + W + 16, y + h / 2 - 25, 1000 - 366 - W - 36, 40, { b });
		}).join('')
	};
}

export function fact(d: FactData, { mood: m, photo, lang }: Scene): Drawn {
	const longest = d.fact.split(/\s+|(?<=-)/).sort((a, b) => wide(b) - wide(a))[0];
	const area = Math.min(150, Math.round(Math.sqrt((470 * 290) / (wide(d.fact) * 0.72))));
	// A very long word breaks over two lines instead of becoming tiny.
	const size = Math.max(Math.min(area, fit(longest, 150, 466)), Math.min(area, 56));
	const lead = shorten(d.lead ?? '', 470);
	const line = shorten(d.line ?? '', 470, 3);
	return {
		html: subject(d.emoji ?? '💡', photo, m, 560, 0, 440, 625)
			+ '<div style="position:absolute;left:52px;top:54px;bottom:54px;width:476px;display:flex;flex-direction:column;gap:14px">'
			+ `<div style="font-size:${fit(lead, 40, 470)}px;font-weight:500">${esc(lead)}</div>`
			+ `<div lang="${esc(lang)}" style="hyphens:auto;-webkit-hyphens:auto;font-size:${size}px;font-weight:700;letter-spacing:-.035em;line-height:1.04;color:${m.st};overflow-wrap:anywhere">${esc(d.fact)}</div>`
			+ `<div style="margin-top:auto;font-size:${fit(line, 40, 470, 2)}px;font-weight:500;line-height:1.2;overflow-wrap:anywhere">${esc(line)}</div></div>`
	};
}
