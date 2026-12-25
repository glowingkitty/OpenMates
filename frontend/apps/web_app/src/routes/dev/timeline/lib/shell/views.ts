/** The four views of the view menu (prototype `VW`), with their glyphs. */
import type { View } from '../core/nav.svelte';

export const VIEW_ITEMS: readonly { view: View; label: string; glyph: string }[] = [
	{ view: 'timeline', label: 'Timeline', glyph: 'tl' },
	{ view: 'projects', label: 'Projects', glyph: 'al' },
	{ view: 'workflows', label: 'Workflows', glyph: 'wf' },
	{ view: 'tasks', label: 'Tasks', glyph: 'ta' }
];

/** The first name of the projects strip. */
export const ALL_PROJECTS = 'All projects';
