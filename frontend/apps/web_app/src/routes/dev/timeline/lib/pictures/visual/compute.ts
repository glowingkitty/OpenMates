/**
 * What the app works out itself instead of trusting a model: the steps of a sum, the time in another
 * place and the difference between the two. `null` means that the data cannot be true.
 */
export type SumStep = { t: string; n: number; op?: 'add' | 'subtract' | 'times' | 'divide' | 'percent' };
export type SumResult = { rows: { t: string; v: string }[]; total: string; marked?: string };
export type ClockSide = { place: string; time: string; night: number; day?: string };

export const formatNumber = (value: number, lang: string, decimals?: number): string =>
	value.toLocaleString(lang, decimals === undefined
		? { maximumFractionDigits: 2 }
		: { minimumFractionDigits: decimals, maximumFractionDigits: decimals });

export function computeSum(steps: readonly SumStep[], lang: string, decimals?: number, mark?: number): SumResult | null {
	let total = 0;
	const amounts: number[] = [];
	for (const [index, step] of steps.entries()) {
		const op = index ? step.op ?? 'add' : 'add';
		const amount = op === 'percent' ? (total * step.n) / 100 : step.n;
		if (op === 'divide' && !step.n) return null;
		amounts.push(amount);
		if (op === 'subtract') total -= amount;
		else if (op === 'times') total *= amount;
		else if (op === 'divide') total /= amount;
		else total += amount;
	}
	if (!Number.isFinite(total)) return null;
	const whole = [total, ...amounts].every((value) => Number.isInteger(Math.round(value * 1e6) / 1e6));
	const places = decimals ?? (whole ? 0 : 2);
	const signs = { add: '', percent: '', subtract: '− ', times: '× ', divide: '÷ ' };
	const rows = steps.map((step, index) => {
		const op = index ? step.op ?? 'add' : 'add';
		// A factor or a number of people keeps its own form: "÷ 3", not "÷ 3.00".
		const value = op === 'times' || op === 'divide' ? formatNumber(step.n, lang) : formatNumber(amounts[index], lang, places);
		return { t: step.t, v: signs[op] + value };
	});
	return { rows, total: formatNumber(total, lang, places), marked: mark === undefined ? undefined : rows[mark]?.v };
}

const MINUTE = 60_000;

/** Minutes ahead of UTC in this zone at that moment; null for an unknown zone. */
function offset(zone: string, at: number): number | null {
	try {
		const parts = new Intl.DateTimeFormat('en-US', {
			timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric'
		}).formatToParts(at);
		const read = (type: string) => Number(parts.find((part) => part.type === type)?.value);
		return (Date.UTC(read('year'), read('month') - 1, read('day'), read('hour'), read('minute')) - at) / MINUTE;
	} catch (error) {
		if (error instanceof RangeError) return null; // the name of the zone does not exist
		throw error;
	}
}

/** The two clocks for "it is `time` in a: what time is it in b?" on `date` (YYYY-MM-DD). */
export function computeClocks(
	a: { place: string; zone: string; time: string }, b: { place: string; zone: string }, date: string, lang: string
): { a: ClockSide; b: ClockSide; diff: string } | null {
	const [year, month, day] = date.split('-').map(Number);
	const [hour, minute] = a.time.split(':').map(Number);
	const wall = Date.UTC(year, month - 1, day, hour, minute);
	const first = offset(a.zone, wall);
	if (Number.isNaN(wall) || first === null) return null;
	const own = offset(a.zone, wall - first * MINUTE); // again, for the night the clocks change
	if (own === null) return null;
	const moment = wall - own * MINUTE;
	const other = offset(b.zone, moment);
	if (other === null) return null;
	const there = new Date(moment + other * MINUTE);
	const days = Math.round((Date.UTC(there.getUTCFullYear(), there.getUTCMonth(), there.getUTCDate()) - Date.UTC(year, month - 1, day)) / 86_400_000);
	const difference = other - own;
	const hours = Math.floor(Math.abs(difference) / 60);
	const rest = Math.abs(difference) % 60;
	const word = days ? new Intl.RelativeTimeFormat(lang, { numeric: 'auto' }).format(days, 'day') : undefined;
	return {
		a: { place: a.place, time: a.time, night: hour },
		b: {
			place: b.place, night: there.getUTCHours(), day: word,
			time: `${there.getUTCHours()}:${String(there.getUTCMinutes()).padStart(2, '0')}`
		},
		diff: `${difference < 0 ? '−' : difference ? '+' : ''}${hours}${rest ? `:${String(rest).padStart(2, '0')}` : ''} h`
	};
}
