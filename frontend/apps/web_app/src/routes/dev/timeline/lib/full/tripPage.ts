/** The page of one connection (drawings l23 and l24). */
import type { Content } from '../pictures/results/fields';
import { lasting } from './connection';
import type { ResultPage } from './resultPages';
import { S } from './strings';
import { changesOf, linesOf, tripOf } from './trip';
import TripText from './TripText.svelte';

/** A longer price, such as a pass, does not fit into a fact and is written out below. */
const FACT = 12;

/** Null without times: the current app's view stays. */
export function connectionPage(content: Content, locale?: string): ResultPage | null {
	const trip = tripOf(content, locale);
	if (!trip) return null;
	const { line } = trip;
	const title = S.journey(line.leaves, line.arrives);
	const lines = linesOf(trip);
	const end = trip.legs[0].rides.at(-1)?.to;
	const facts: ResultPage['facts'] = [];
	if (line.minutes) facts.push([lasting(line.minutes), S.travelTime]);
	facts.push(changesOf(trip));
	const short = line.price.length <= FACT;
	if (line.price && short) facts.push([line.price, trip.way]);
	const notes = [short ? '' : `${line.price}, ${trip.way.toLowerCase()}`, ...trip.notes].filter(Boolean);
	return {
		app: 'travel',
		picture: { look: 'thing', title, detail: line.from && line.to ? S.journey(line.from, line.to) : '', upright: false },
		pins: end?.at && lines.length ? [{ ...end.at, label: end.station }] : undefined,
		lines,
		title,
		source: trip.day,
		facts,
		pen: 'text',
		go: trip.href ? { label: S.bookOn(trip.seller), href: trip.href } : undefined,
		goInView: 'booking-cta',
		body: TripText,
		content: { trip: { ...trip, notes } },
		used: ''
	};
}
