/** Amounts and times as a person writes them: "4 cups", "½ Tasse", "13 h 15 min". */

const FRACTIONS: Record<string, string> = { '0.25': '¼', '0.33': '⅓', '0.5': '½', '0.67': '⅔', '0.75': '¾' };

/** Household units with their form for more than one, English and German. The others never change ("g", "tbsp", "EL", "Bund"). */
const MANY: Record<string, string> = {
	...Object.fromEntries(
		['cup', 'tablespoon', 'teaspoon', 'clove', 'can', 'slice', 'piece', 'stalk', 'sprig', 'head', 'package', 'packet', 'jar', 'bottle', 'bag', 'stick', 'fillet', 'handful', 'ounce', 'pound', 'pint', 'quart', 'liter', 'litre', 'gram'].map(
			(one) => [one, `${one}s`]
		)
	),
	pinch: 'pinches',
	bunch: 'bunches',
	dash: 'dashes',
	leaf: 'leaves',
	Tasse: 'Tassen',
	Zehe: 'Zehen',
	Knoblauchzehe: 'Knoblauchzehen',
	Dose: 'Dosen',
	Scheibe: 'Scheiben',
	Prise: 'Prisen',
	Stange: 'Stangen',
	Packung: 'Packungen',
	Flasche: 'Flaschen',
	Kugel: 'Kugeln',
	Knolle: 'Knollen',
	Zweig: 'Zweige',
	Blatt: 'Blätter'
};
const ONE = Object.fromEntries(Object.entries(MANY).map(([one, many]) => [many, one]));

/** 0.5 is "½" and 1.25 is "1¼"; every other number stays as it is stored. */
function written(value: number): string {
	const whole = Math.floor(value);
	const part = FRACTIONS[String(Math.round((value - whole) * 100) / 100)];
	return part ? `${whole || ''}${part}` : String(value);
}

/** An amount and its unit; either may be missing. Words such as "a little" stay as they are. */
export function amountOf(amount: string | number | undefined, unit: string): string {
	const said = String(amount ?? '').trim();
	const value = /^\d+(?:[.,]\d+)?$/.test(said) ? Number(said.replace(',', '.')) : undefined;
	if (value === undefined) return [said, unit].filter(Boolean).join(' ');
	const fits = value > 1 ? (MANY[unit] ?? unit) : value > 0 ? (ONE[unit] ?? unit) : unit;
	return [written(value), fits].filter(Boolean).join(' ');
}

/** Up to an hour and a half in minutes; longer ones as "2 hours", or "13 h" and "15 min". */
export function lasting(minutes: number): { value: string; unit: string } {
	const all = Math.round(minutes);
	if (all <= 90) return { value: String(all), unit: all === 1 ? 'minute' : 'minutes' };
	const [hours, rest] = [Math.floor(all / 60), all % 60];
	return rest ? { value: `${hours} h`, unit: `${rest} min` } : { value: String(hours), unit: 'hours' };
}
