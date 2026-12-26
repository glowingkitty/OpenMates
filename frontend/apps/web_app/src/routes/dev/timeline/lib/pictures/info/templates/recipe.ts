/** One dish: time, ingredients and steps. */
import { number, records, text, type Content } from '../../results/fields';
import { amountOf, lasting } from '../../results/amounts';
import { defineTemplate, type Filled } from '../template';
import type { Band, InfoBase } from '../types';

export interface RecipeInfo extends InfoBase {
	template: 'recipe';
	title: string;
	text?: string;
	emoji?: string;
	/** `minutes` draws the part of an hour around the number. */
	time?: { value: string; unit: string; minutes?: number };
	/** "For 2 people" */
	serves?: string;
	servesText?: string;
	partsTitle?: string;
	parts?: { emoji?: string; name: string; amount?: string }[];
}

/** The few words of its own that the picture adds (English like the prototype). */
const W = {
	parts: 'What goes in',
	howTo: 'How it is made',
	otherRecipes: 'Other recipes',
	serves: (n: number): string => (n === 1 ? 'For one person' : `For ${n} people`)
} as const;

/** How many results the large picture has room for. */
const MOST = 6;

/** Left out when there is nothing in it. */
const band = (all: Band[]): Band[] | undefined => (all.length ? all : undefined);

function recipeOf(found: Content[]): Filled<RecipeInfo> | undefined {
	const named = found.filter((r) => text(r, 'title')).slice(0, MOST);
	const c = named[0];
	if (!c) return undefined;
	const minutes = number(c, 'total_time_minutes');
	const parts = records(c.ingredients).flatMap((p) => {
		// Two forms are stored: name, amount, unit; and food, quantity, measure.
		const name = text(p, 'name', 'food');
		const amount = amountOf(number(p, 'amount', 'quantity') || text(p, 'amount'), text(p, 'unit', 'measure').replace('<unit>', ''));
		return name ? [{ name, amount: amount || undefined }] : [];
	});
	const serves = number(c, 'servings');
	const steps = records(c.instructions).map((s) => text(s, 'text')).filter(Boolean);
	const others = named.slice(1).map((o) => {
		const time = number(o, 'total_time_minutes');
		return { title: text(o, 'title'), value: time ? Object.values(lasting(time)).join(' ') : undefined };
	});
	const more: Band[] = [];
	if (steps.length) more.push({ kind: 'list', title: W.howTo, items: steps.map((step, i) => ({ title: step, label: String(i + 1) })) });
	if (others.length) more.push({ kind: 'list', title: W.otherRecipes, items: others });
	if (!minutes && !parts.length && !steps.length) return undefined;
	const picture: RecipeInfo = {
		template: 'recipe',
		title: text(c, 'title'),
		text: text(c, 'description') || undefined,
		time: minutes ? { ...lasting(minutes), minutes } : undefined,
		serves: serves ? W.serves(serves) : undefined,
		partsTitle: parts.length ? W.parts : undefined,
		parts,
		more: band(more)
	};
	return { picture, shown: named };
}

export default defineTemplate<RecipeInfo>({
	name: 'recipe',
	theme: { main: 'leaf', contrast: 'peach', a: 'sun', b: 'rose', c: 'sky', d: 'sand' },
	results: ['nutrition:search_recipes', 'nutrition-recipe'],
	fill: recipeOf
});
