/**
 * The colours of the pictures. A template names roles ("main", "contrast"), never a colour. What a
 * role looks like depends on the template, on the family of the chat's project (families.ts) and on
 * the person's colour style, and is worked out when the picture is drawn, so another style or
 * project changes every old picture at once.
 */
import { blend, clear, contrast, fromHsl, onto, toHsl } from './colourMath';
import { FAMILIES, type Family, type FamilyName, type FamilyRole } from './families';

export type ColourStyle = 'colourful' | 'soft' | 'one' | 'simple';
export const COLOUR_STYLES: readonly ColourStyle[] = ['colourful', 'soft', 'one', 'simple'];

/** `main`: the picture itself. `contrast`: what stands against it. `a` to `d`: further parts. */
export type Role = 'main' | 'contrast' | 'a' | 'b' | 'c' | 'd';

export interface Tone {
	/** The ground, and the text on it. */
	bg: string;
	ink: string;
	/** The loudest text or shape, and the text on such a shape. */
	strong: string;
	on: string;
	/** The ground a step deeper, for quiet shapes and a second band. */
	second: string;
	/** A field on the ground, for tiles. */
	field: string;
}
type Raw = Omit<Tone, 'on'>;

/** The colours of the confirmed drawings (version 16). */
const TONES = {
	sun: { bg: '#ffd77a', ink: '#40280c', strong: '#a34400', second: '#ffbf3d', field: '#fff4d6' },
	amber: { bg: '#f7c843', ink: '#3b2a05', strong: '#8a3b1c', second: '#ffdf8a', field: '#fff3c4' },
	peach: { bg: '#ffb98a', ink: '#45200b', strong: '#8f3508', second: '#ffcf9e', field: '#ffe3cd' },
	leaf: { bg: '#dcefe2', ink: '#0f2e1f', strong: '#187a48', second: '#b4dcc3', field: '#ffffff' },
	rose: { bg: '#ffd9cc', ink: '#45140b', strong: '#b83415', second: '#ffb9a3', field: '#ffffff' },
	sand: { bg: '#efe3cf', ink: '#2b2118', strong: '#8a3b1c', second: '#dcc9a8', field: '#ffffff' },
	sky: { bg: '#dfe7fb', ink: '#141c38', strong: '#3553c4', second: '#bccbf5', field: '#ffffff' },
	mint: { bg: '#7fe0c8', ink: '#0d2a30', strong: '#0b5a4b', second: '#a9ecdb', field: '#d9f7ef' },
	pink: { bg: '#ff9cc9', ink: '#4a0f2c', strong: '#8f1450', second: '#ffc0dd', field: '#ffe0ee' },
	lilac: { bg: '#b9b3ff', ink: '#1a1445', strong: '#3a2fa0', second: '#d3cfff', field: '#eceaff' },
	brown: { bg: '#8a3b1c', ink: '#ffffff', strong: '#f7c843', second: '#7a3216', field: '#a04a28' },
	night: { bg: '#2f2a6b', ink: '#ffffff', strong: '#f7c843', second: '#4a4496', field: '#443e8c' },
	sea: { bg: '#12343b', ink: '#f2fbfa', strong: '#7fe0c8', second: '#1f4f58', field: '#1f4f58' },
	violet: { bg: '#1a1033', ink: '#ffffff', strong: '#7fe0c8', second: '#2b1d52', field: '#3a2a68' },
	magenta: { bg: '#ff4fa3', ink: '#3a0620', strong: '#5c0b33', second: '#ff8cc3', field: '#ffd0e6' },
	/** Two halves of a journey: light by day, dusk by night. `second` is the sky near the ground. */
	day: { bg: '#58b1f0', ink: '#0d2f4d', strong: '#0d2f4d', second: '#c9e8fb', field: '#e6f4fd' },
	dusk: { bg: '#5d4a97', ink: '#ffffff', strong: '#ffe0cc', second: '#a95f5c', field: '#7a66b0' }
} satisfies Record<string, Raw>;
export type ToneName = keyof typeof TONES;
/** Which colours the roles of a template have in the drawings. */
export type Theme = Record<Role, ToneName>;

/** The tone of the "One colour" style until the person picks another: the app's blue. */
export const OWN_HUE = 226;

const least = (color: string, grounds: string[]): number => Math.min(...grounds.map((ground) => contrast(color, ground)));

/** Text is readable on everything it stands on, whatever a style made of the colours. */
function settled(raw: Raw): Tone {
	const grounds = [raw.bg, raw.second, raw.field];
	const ink = least(raw.ink, grounds) >= 4.5 ? raw.ink : onto(...grounds);
	// A hue that is bright by itself (yellow, cyan) gives way: its grounds get darker or lighter.
	const [bg, second, field] = grounds.map((ground) => clear(ground, [ink]));
	const strong = clear(raw.strong, [bg, field]);
	return { bg, ink, strong, on: onto(strong), second, field };
}

/** The same steps of light and dark, all in one hue; without saturation it is black, white and grey. */
function inHue(raw: Raw, hue: number, saturation: number): Raw {
	const dark = contrast(raw.bg, '#ffffff') > 4.5;
	const [, , light] = toHsl(raw.bg);
	const at = (l: number, s = saturation) => fromHsl(hue, s, l);
	if (dark) {
		const l = 0.14 + light * 0.28;
		return { bg: at(l), ink: '#ffffff', strong: at(0.84), second: at(l + 0.08), field: at(l + 0.09) };
	}
	const l = 0.72 + light * 0.22;
	return { bg: at(l), ink: at(0.1, saturation * 0.6), strong: at(0.3), second: at(l - 0.1), field: at(0.97) };
}

function soften(raw: Raw): Raw {
	const dark = contrast(raw.bg, '#ffffff') > 4.5;
	const [hue, saturation] = toHsl(raw.bg);
	const bg = blend(raw.bg, '#ffffff', dark ? 0.82 : 0.5);
	return {
		bg,
		ink: fromHsl(hue, Math.min(saturation, 0.45), 0.15),
		strong: dark ? fromHsl(hue, Math.min(saturation, 0.5), 0.38) : blend(raw.strong, bg, 0.12),
		second: blend(bg, raw.bg, dark ? 0.14 : 0.35),
		field: blend(bg, '#ffffff', 0.72)
	};
}

function styled(raw: Raw, style: ColourStyle, hue: number): Raw {
	if (style === 'soft') return soften(raw);
	if (style === 'one') return inHue(raw, hue, 0.62);
	return style === 'simple' ? inHue(raw, 0, 0) : raw;
}

/** The four colours of a family, each as a ground with what stands on it. */
function familyTones({ light, strong, dark, bright }: Family): Record<FamilyRole, Raw> {
	return {
		light: { bg: light, ink: dark, strong, second: blend(light, bright, 0.4), field: '#ffffff' },
		strong: { bg: strong, ink: '#ffffff', strong: light, second: blend(strong, dark, 0.45), field: blend(strong, dark, 0.3) },
		dark: { bg: dark, ink: '#ffffff', strong: bright, second: blend(dark, strong, 0.45), field: blend(dark, strong, 0.35) },
		bright: { bg: bright, ink: dark, strong: dark, second: blend(bright, light, 0.5), field: light }
	};
}

/** Which colour of the family each role gets on which ground. `a` is always lighter than `b`: day and night of a flight. */
const IN_FAMILY: Record<FamilyRole, Record<Role, FamilyRole>> = {
	light: { main: 'light', contrast: 'strong', a: 'bright', b: 'dark', c: 'dark', d: 'bright' },
	strong: { main: 'strong', contrast: 'light', a: 'bright', b: 'dark', c: 'dark', d: 'bright' },
	dark: { main: 'dark', contrast: 'bright', a: 'light', b: 'strong', c: 'strong', d: 'light' },
	bright: { main: 'bright', contrast: 'dark', a: 'light', b: 'strong', c: 'strong', d: 'light' }
};

/** The colours of a project: its family, and which of the four is the ground of this picture. */
export interface ProjectColours {
	family: FamilyName;
	ground: FamilyRole;
}

export type Colours = Record<Role, Tone>;

/** Without a project the picture has the mixed colours of its template. The styles "one" and "simple" go before a project's colours. */
export function coloursFor(theme: Theme, style: ColourStyle = 'colourful', hue = OWN_HUE, project?: ProjectColours): Colours {
	const own = project && (style === 'colourful' || style === 'soft') ? project : undefined;
	const tones = own && familyTones(FAMILIES[own.family]);
	const roles = Object.entries(theme) as [Role, ToneName][];
	const raw = (role: Role, name: ToneName): Raw => (own && tones ? tones[IN_FAMILY[own.ground][role]] : TONES[name]);
	return Object.fromEntries(roles.map(([role, name]) => [role, settled(styled(raw(role, name), style, hue))])) as Colours;
}

/** The colours of one part, as variables for its styles. The loud colour is readable on the ground it stands on. */
export function paint(tone: Tone, ground: 'bg' | 'second' = 'bg'): string {
	const strong = ground === 'bg' ? tone.strong : clear(tone.strong, [tone.second]);
	return `--bg:${tone[ground]};--ink:${tone.ink};--strong:${strong};--on:${onto(strong)};`
		+ `--second:${ground === 'bg' ? tone.second : tone.bg};--field:${tone.field};`;
}
