/**
 * The colour families of projects, the only table of them. A project stores the name of its family;
 * the colours are filled in when something is drawn, so a chat that moves into a project changes its
 * colours at once and nothing is made again. The small dot beside a project's name is `bright`.
 */
export type FamilyRole = 'light' | 'strong' | 'dark' | 'bright';
export const FAMILY_ROLES: readonly FamilyRole[] = ['light', 'strong', 'dark', 'bright'];
export type Family = Record<FamilyRole, string>;

export const FAMILIES = {
	blue: { light: '#dfe7fb', strong: '#3553c4', dark: '#1d2a66', bright: '#8fb0ff' },
	berry: { light: '#ffdfe6', strong: '#b8325c', dark: '#5a1733', bright: '#ff9db5' },
	green: { light: '#dcefe2', strong: '#187a48', dark: '#12402b', bright: '#7fdca6' },
	amber: { light: '#ffe9bd', strong: '#b14a00', dark: '#5c2a06', bright: '#ffbf3d' },
	violet: { light: '#eadfff', strong: '#6a35c9', dark: '#35196b', bright: '#c3a0ff' },
	teal: { light: '#d3f3f0', strong: '#0d7a75', dark: '#0b3f3f', bright: '#63d8d0' },
	orange: { light: '#ffdccc', strong: '#c2410c', dark: '#5e2109', bright: '#ff9a6b' },
	slate: { light: '#e6e9ef', strong: '#465067', dark: '#232a3a', bright: '#aab6cf' }
} as const satisfies Record<string, Family>;
export type FamilyName = keyof typeof FAMILIES;
export const FAMILY_NAMES = Object.keys(FAMILIES) as FamilyName[];

/** The family a stored value names; undefined for a missing or unknown one, which means mixed colours. */
export function familyOf(value: unknown): FamilyName | undefined {
	return FAMILY_NAMES.find((name) => name === value);
}

/** The role a picture names for its ground; anything but the four words is ignored. */
export function familyRoleOf(value: unknown): FamilyRole | undefined {
	return FAMILY_ROLES.find((role) => role === value);
}

const VARIED: readonly FamilyRole[] = ['light', 'dark', 'bright'];

/** A ground for a picture that names none: differs from picture to picture and stays the same for one. */
export function variedRole(seed: string): FamilyRole {
	let sum = 7;
	for (let i = 0; i < seed.length; i++) sum = (sum * 31 + seed.charCodeAt(i)) >>> 0;
	return VARIED[sum % VARIED.length];
}
