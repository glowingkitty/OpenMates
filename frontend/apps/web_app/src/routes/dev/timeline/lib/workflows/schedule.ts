/**
 * When a workflow runs, in plain words and in the time of this device: "Every week, Friday 17:00".
 * The server keeps a time in the workflow's own zone (none means UTC, as its scheduler reads it),
 * so 7:00 in Berlin reads 6:00 in London, and the weekday moves along with it.
 */
import type { WorkflowNode } from '@repo/ui';
import { clock as clockText } from '../data/clock';
import { S } from './strings';

const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const DAY_MS = 86_400_000;
const rec = (v: unknown): Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** What a clock on the wall in `zone` shows at `at`, written as if it were UTC. */
function wall(at: number, zone: string | undefined): number {
	const parts = new Intl.DateTimeFormat('en-US', {
		timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric'
	}).formatToParts(new Date(at));
	const n = (type: string): number => Number(parts.find((p) => p.type === type)?.value);
	return Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'));
}

/** The moment at which the wall clock in `zone` shows `shown`. */
function momentOf(shown: number, zone: string): number {
	const first = shown - (wall(shown, zone) - shown);
	return shown - (wall(first, zone) - first);
}

const clockOf = (shown: number): string => clockText(shown, 'UTC');
const dayOf = (shown: number): number => (new Date(shown).getUTCDay() + 6) % 7;
const named = (day: number): string => DAYS[day][0].toUpperCase() + DAYS[day].slice(1);

function known(zone: string): boolean {
	try {
		new Intl.DateTimeFormat('en-US', { timeZone: zone });
		return true;
	} catch (error) {
		if (error instanceof RangeError) return false;
		throw error;
	}
}

/** The time of a schedule on this device; without a zone the device knows, the time is left out. */
export function scheduleWords(schedule: unknown, now = Date.now(), device?: string): string {
	const sch = rec(schedule);
	const type = str(sch.type);
	const zone = str(sch.timezone) || 'UTC';
	const [, hour, minute] = /^(\d{1,2}):(\d{2})/.exec(str(sch.time)) ?? [];
	const timed = hour !== undefined && known(zone);
	/** The wall clock here at the next time it is that hour in the zone, `days` from its today. */
	const here = (days: number): number => {
		const midnight = Math.floor(wall(now, zone) / DAY_MS) * DAY_MS;
		return wall(momentOf(midnight + days * DAY_MS + Number(hour) * 3_600_000 + Number(minute) * 60_000, zone), device);
	};
	if (type === 'hourly') return S.everyHour;
	if (type === 'monthly') return S.everyMonth;
	if (type === 'daily') return timed ? `${S.everyDay}${clockOf(here(0))}` : S.everyDay.replace(/, $/, '');
	if (type === 'weekly') {
		const days = (Array.isArray(sch.weekdays) ? sch.weekdays : []).map((d) => DAYS.indexOf(str(d).toLowerCase())).filter((d) => d >= 0);
		if (!timed) return [S.everyWeek, days.sort((a, b) => a - b).map(named).join(', ')].filter(Boolean).join(', ');
		const today = dayOf(wall(now, zone));
		const times = days.map((d) => here((d - today + 7) % 7)).sort((a, b) => dayOf(a) - dayOf(b));
		const clock = clockOf(times[0] ?? here(0));
		if (times.length === 7) return `${S.everyDay}${clock}`;
		return `${S.everyWeek}, ${[times.map((t) => named(dayOf(t))).join(', '), clock].filter(Boolean).join(' ')}`;
	}
	if (type === 'once') {
		const at = str(sch.at);
		// A moment without an offset is meant in the zone of the workflow.
		const zoned = /(Z|[+-]\d\d:?\d\d)$/i.test(at);
		const moment = Date.parse(zoned ? at : `${at}Z`);
		if (!at || Number.isNaN(moment) || (!zoned && !known(zone))) return '';
		const exact = zoned ? moment : momentOf(moment, zone);
		const date = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: device }).format(exact);
		return `${S.oncePrefix}${date}, ${clockText(exact, device)}`;
	}
	return '';
}

/** Schedule of a schedule-trigger node in plain words, empty when unknown. */
export const scheduleOfNode = (node: WorkflowNode | undefined): string =>
	node?.type === 'schedule_trigger' ? scheduleWords(node.config?.schedule) : '';

/**
 * The same from the list, which has no schedule but "daily at 07:00" without its zone. The next run
 * is an exact moment, so its time is right here; without one no time stands there.
 */
export function summaryWords(summary: string, nextRunAt: number | null | undefined, device?: string): string | undefined {
	const time = nextRunAt ? clockText(nextRunAt * 1000, device) : '';
	switch (summary.split(' ')[0]) {
		case 'hourly':
			return S.everyHour;
		case 'daily':
			return time ? `${S.everyDay}${time}` : S.everyDay.replace(/, $/, '');
		case 'weekly':
			return [S.everyWeek, time].filter(Boolean).join(', ');
		case 'monthly':
			return S.everyMonth;
		default:
			return undefined;
	}
}
