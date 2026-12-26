/** The symbol of a dish, read from its name (English and German); what it is comes before what is in it. */
const DISHES: [RegExp, string][] = [
	[/soup|stew|broth|chowder|suppe|eintopf/, '🍲'],
	[/salad|salat/, '🥗'],
	[/pancake|crêpe|crepe|pfannkuchen|eierkuchen/, '🥞'],
	[/waffle|waffel/, '🧇'],
	[/pizza/, '🍕'],
	[/burger/, '🍔'],
	[/sandwich|toast/, '🥪'],
	[/burrito|\bwraps?\b/, '🌯'],
	[/taco/, '🌮'],
	[/sushi/, '🍣'],
	[/ramen|noodle|nudel/, '🍜'],
	[/pasta|spag(h)?etti|lasagn|penne|tagliatelle|macaroni|carbonara|bolognese/, '🍝'],
	[/curry/, '🍛'],
	[/cookie|biscuit|keks|plätzchen/, '🍪'],
	[/cupcake|muffin/, '🧁'],
	[/\bpies?\b|\btarts?\b/, '🥧'],
	[/cake|brownie|kuchen|torte/, '🍰'],
	[/bread|brot/, '🍞'],
	[/risotto|paella|\brice\b|\breis\b/, '🍚'],
	[/omelet|frittata|\beggs?\b|rührei|spiegelei/, '🍳'],
	[/mushroom|pilz|champignon/, '🍄'],
	[/chicken|hähnchen|huhn/, '🍗'],
	[/steak|beef|rind/, '🥩'],
	[/salmon|\bfish|lachs|fisch/, '🐟'],
	[/shrimp|prawn|garnele/, '🍤'],
	[/potato|kartoffel/, '🥔']
];

export const dishSymbol = (name: string): string | undefined => {
	const words = name.toLowerCase();
	return DISHES.find(([dish]) => dish.test(words))?.[1];
};
