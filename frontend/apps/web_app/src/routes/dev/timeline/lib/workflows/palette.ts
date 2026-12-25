/** Prototype-specific colours of the workflows area (design hook: no hex colours in .svelte). */
export const STEP_COLOR = {
	trigger: '#4867cd',
	app: '#0f7c8c',
	ai: '#7a46c9',
	check: '#7a5b12',
	message: '#4867cd',
	other: '#5a5f6a'
} as const;

/** The "Run now" button (prototype: every main action, light and dark). */
export const RUN_NOW = '#d2490c';
/** Outline of a step that was changed by voice or text. */
export const CHANGED_OUTLINE = '#5b82f0';
/** Text colour of a failed run (prototype ask text colour). */
export const FAILED_TEXT = '#8f3a05';
