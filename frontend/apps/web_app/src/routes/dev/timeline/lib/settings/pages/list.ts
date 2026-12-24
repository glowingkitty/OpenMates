/** The pages of Settings that work, joined from their owners' lists. */
import type { SettingsPage } from '../pageList';
import { S } from '../strings';

export const PAGES: readonly SettingsPage[] = [
	{ id: 'ai', title: S.cards.ai.title, glyph: 'sp', load: () => import('./Ai.svelte') },
	{ id: 'interface', title: S.cards.look.title, glyph: 'zpa', also: ['interface/dark_mode', 'interface/font'], load: () => import('./Look.svelte') },
	{ id: 'interface/language', title: S.look.language, glyph: 'gl', parent: 'interface', load: () => import('./Language.svelte') }
];
