/**
 * Credits used on each of the last seven days, from the same answer of the server that the usage
 * page reads. The server counts days in UTC, so the names of the days are taken in UTC too.
 */
import { apiEndpoints, getApiEndpoint } from '@openmates/ui/src/config/api';

export const DAYS = 7;

export interface UsedDay {
	/** YYYY-MM-DD */
	date: string;
	credits: number;
}

interface Answer {
	days?: { date?: unknown; total_credits?: unknown }[];
}

/** The last seven days, oldest first; a day the server does not name had no use. */
export function weekOf(answer: Answer, now: Date): UsedDay[] {
	if (!Array.isArray(answer.days)) throw new Error('The answer holds no days');
	const used = new Map(answer.days.map((day) => [String(day.date), Number(day.total_credits) || 0]));
	return Array.from({ length: DAYS }, (_, i) => {
		const date = new Date(now.getTime() - (DAYS - 1 - i) * 86_400_000).toISOString().slice(0, 10);
		return { date, credits: used.get(date) ?? 0 };
	});
}

/** Height of a day's bar in percent of the busiest day; a used day is never invisible. */
export function heightOf(day: UsedDay, week: readonly UsedDay[]): number {
	const most = Math.max(...week.map(({ credits }) => credits));
	return day.credits > 0 && most > 0 ? Math.max(4, Math.round((day.credits / most) * 100)) : 0;
}

export const dayName = (date: string): string => new Intl.DateTimeFormat('en', { weekday: 'short', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));

export async function loadWeek(): Promise<UsedDay[]> {
	const response = await fetch(`${getApiEndpoint(apiEndpoints.usage.getDailyOverview)}?days=${DAYS}`, { credentials: 'include' });
	if (!response.ok) throw new Error(`The use of the week could not be loaded (${response.status})`);
	return weekOf((await response.json()) as Answer, new Date());
}
