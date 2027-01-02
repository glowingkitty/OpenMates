// contract-test-file: tooling
import { expect, it } from 'vitest';
import { dishSymbol } from './dish';

it.each([
	['Fluffy pancakes', '🥞'],
	['Creamy mushroom pasta', '🍝'],
	['Mushroom soup', '🍲'],
	['Kartoffelsalat', '🥗'],
	['Baked mushrooms', '🍄'],
	['Something else', undefined]
])('the symbol of "%s"', (name, symbol) => expect(dishSymbol(name)).toBe(symbol));
