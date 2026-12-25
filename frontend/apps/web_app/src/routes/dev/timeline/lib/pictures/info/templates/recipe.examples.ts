/** Invented examples: no real person, place or offer. `hard` has long words and missing parts. */
import type { RecipeInfo } from './recipe';

export const normal: RecipeInfo = {
	template: 'recipe',
	lang: 'en',
	title: 'Tomato bread soup',
	text: 'Thick, with basil and garlic',
	emoji: '🍲',
	time: { value: '35', unit: 'minutes', minutes: 35 },
	serves: 'For 3 people',
	servesText: 'Good for bread from yesterday',
	partsTitle: 'What goes in',
	parts: [
		{ emoji: '🍅', name: 'Tomatoes', amount: '800 g' },
		{ emoji: '🍞', name: 'Bread', amount: '250 g' },
		{ emoji: '🧄', name: 'Garlic', amount: '3 cloves' },
		{ emoji: '🌿', name: 'Basil', amount: '1 bunch' }
	],
	more: [
		{
			kind: 'pair',
			title: 'Or without cooking',
			items: [
				{ emoji: '🥗', title: 'Bread salad', value: '15 minutes' },
				{ emoji: '🥪', title: 'Tomato toast', value: '5 minutes' }
			]
		}
	]
};

export const hard: RecipeInfo = {
	template: 'recipe',
	lang: 'de',
	title: 'Kartoffel-Zucchini-Auflauf mit Schafskäse und Kräuterkruste',
	time: { value: '1:45', unit: 'Stunden', minutes: 105 },
	serves: 'Für 12 Personen',
	parts: ['Festkochende Kartoffeln', 'Zucchini', 'Schafskäse', 'Semmelbrösel', 'Knoblauchzehen', 'Olivenöl', 'Schnittlauch', 'Muskatnuss'].map((name) => ({ name, amount: '1 Stück' }))
};

/** Words of the usual length that just fit: nothing of them is left out on a card. */
export const tight: RecipeInfo = {
	template: 'recipe',
	lang: 'en',
	title: 'Green Chopped Spinach Salad with Chickpeas',
	time: { value: '10', unit: 'minutes', minutes: 10 }
};
