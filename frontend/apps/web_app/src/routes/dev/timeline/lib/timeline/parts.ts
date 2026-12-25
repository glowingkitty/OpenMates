/**
 * The parts of the timeline that other areas build (see ../../CONTRACT.md, second round): what is
 * next, what is prepared for you, the morning and evening summary, and the quiet hours. A part
 * whose file is not there yet is left out; nothing stands in for it.
 */
import type { Component } from 'svelte';
import type { DayPart } from '../core/nav.svelte';
import type { TimelineCard } from '../core/types';
import { findCardsAlsoIn } from '../data/cards.svelte';
import { usualDayPart } from '../data/usualHours';

interface CardList {
	readonly ready: boolean;
	readonly cards: TimelineCard[];
	readonly error: string | null;
}

const next = import.meta.glob<{ nextUp: CardList; startNext: () => () => void }>('../data/next.svelte.ts', { eager: true });
const forYou = import.meta.glob<{ forYou: CardList; startForYou: () => () => void; seenForYou: (sourceId: string) => void }>('../data/forYou.svelte.ts', { eager: true });
const days = import.meta.glob<{ myDays: { morning: TimelineCard[]; evening: TimelineCard[] } }>('../data/myDays.svelte.ts', { eager: true });
const quiet = import.meta.glob<{ dayPartAt: (now: Date) => DayPart }>('../data/quietHours.svelte.ts', { eager: true });
const summary = import.meta.glob<{ default: Component<{ which: 'morning' | 'evening' }> }>('../summary/SummaryCard.svelte', { eager: true });
const idea = import.meta.glob<{ default: Component<{ card: TimelineCard; current: boolean; name?: string }> }>('../next/IdeaCard.svelte', { eager: true });
const section = import.meta.glob<{ default: Component }>('../night/QuietSection.svelte', { eager: true });

const one = <T>(found: Record<string, T>): T | undefined => Object.values(found)[0];

const nextUp = one(next)?.nextUp;
const prepared = one(forYou)?.forYou;
const myDays = one(days)?.myDays;
const dayPartAt = one(quiet)?.dayPartAt;

export const SummaryCard = one(summary)?.default;
export const QuietSection = one(section)?.default;
/** A question to ask, under For you; until its file is there the ideas are plan cards. */
export const IdeaCard = one(idea)?.default;

export const nextCards = (): TimelineCard[] => nextUp?.cards ?? [];
export const nextError = (): string | null => nextUp?.error ?? null;
export const forYouCards = (): TimelineCard[] => prepared?.cards ?? [];
export const forYouError = (): string | null => prepared?.error ?? null;

/** Starts reading what is next and what is there for you; returns the stop function. */
export function startParts(): () => void {
	const stops = [one(next)?.startNext(), one(forYou)?.startForYou()];
	return () => stops.forEach((stop) => stop?.());
}

/** Tells the ideas' own data that this one was really looked at. */
export const seenForYou = (sourceId: string): void => one(forYou)?.seenForYou(sourceId);

/** The summary that belongs to this part of the day; none while nothing was finished. */
export function summaryOf(part: DayPart): 'morning' | 'evening' | null {
	if (!SummaryCard || (part !== 'morning' && part !== 'evening')) return null;
	return (myDays?.[part].length ?? 0) > 0 ? part : null;
}

/** Morning, day, evening or night by the user's quiet hours; by the usual hours until that part is there. */
export const dayPartOf = (now: Date): DayPart => (dayPartAt ?? usualDayPart)(now);

// An opened card of these sections is found like one of a chat.
findCardsAlsoIn(() => [...nextCards(), ...forYouCards()]);
