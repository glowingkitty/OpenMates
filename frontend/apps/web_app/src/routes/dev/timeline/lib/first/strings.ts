/** Words of the first screen (packages/ui/src/i18n/sources/timeline_first_screen.yml). */
export interface Starter {
	/** An emoji; the umbrella names its coloured form, some systems draw it in black otherwise. */
	sign: string;
	/** Colour behind the sign, the same by day and night as in the approved file. */
	ground: string;
	words: string;
}
const starters: readonly Starter[] = [
	{ sign: '🍝', ground: '#ffd9cc', words: 'timeline_first_screen.question_cook' },
	{ sign: '🚆', ground: '#d3ecd9', words: 'timeline_first_screen.question_train' },
	{ sign: '🎁', ground: '#fbe6b0', words: 'timeline_first_screen.question_present' },
	{ sign: '\u2614\ufe0f', ground: '#cfd8fb', words: 'timeline_first_screen.question_umbrella' }
];
export const F = {
	title: 'timeline_first_screen.title',
	line: 'timeline_first_screen.line',
	lineVisitor: 'timeline_first_screen.line_visitor',
	ask: 'timeline_first_screen.ask',
	questions: [
		{ sign: '🌙', words: 'timeline_first_screen.question_moon' },
		{ sign: '🍝', words: 'timeline_first_screen.question_cook' }
	],
	terms: [
		{ words: 'timeline_first_screen.terms', page: 'terms' },
		{ words: 'timeline_first_screen.privacy', page: 'privacy' }
	],
	starters
} as const;
