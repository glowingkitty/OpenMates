/**
 * Which ideas "For you" shows and how they look. Pure functions; loading and asking are in
 * `ideas.svelte.ts`. The ideas are the app's own new chat suggestions, only shown as cards: the
 * person's own first, then the general ones. A question that does not fit two lines of a small
 * card is left out, never cut.
 */
import type { StartScreenSuggestion } from '@openmates/ui/src/services/startScreenSuggestions';
import type { TimelineCard } from '../core/types';

/** The word before every question, in the app's translations. */
export const ASK_KEY = 'timeline_first_screen.ask';
/** How many entries stand there, prepared ones included. */
export const ROOM = { phone: 4, laptop: 8 } as const;

/** What stands in the picture of an idea: one emoji on a soft colour. */
export interface IdeaLook {
	emoji: string;
	colour: string;
}

const RED = '#ffd9cc';
const GREEN = '#d3ecd9';
const BLUE = '#cfd8fb';
const SAND = '#e4e0d3';
const PINK = '#f6d3e6';
const YELLOW = '#fbe6b0';

/** The general suggestions by the last part of their translation key. */
const LOOKS: Record<string, IdeaLook> = {
	discover_web_search: { emoji: '🌍', colour: BLUE },
	discover_image_generate: { emoji: '🌄', colour: RED },
	discover_news_search: { emoji: '📰', colour: SAND },
	discover_video_search: { emoji: '🎬', colour: PINK },
	discover_math_calculate: { emoji: '🧮', colour: YELLOW },
	quantum_computing: { emoji: '⚛️', colour: BLUE },
	plan_trip_japan: { emoji: '🗾', colour: GREEN },
	ai_news: { emoji: '🤖', colour: SAND },
	photosynthesis: { emoji: '🌱', colour: GREEN },
	professional_email: { emoji: '✉️', colour: BLUE },
	healthy_breakfast: { emoji: '🥣', colour: RED },
	blockchain: { emoji: '🔗', colour: SAND },
	learn_spanish: { emoji: '💃', colour: PINK },
	ml_vs_ai: { emoji: '🧠', colour: PINK },
	improve_productivity: { emoji: '⏱️', colour: YELLOW },
	theory_relativity: { emoji: '🌌', colour: BLUE },
	workout_plan: { emoji: '🏋️', colour: GREEN },
	cybersecurity: { emoji: '🔒', colour: SAND },
	learn_coding: { emoji: '💻', colour: PINK },
	use_openmates_cli_api: { emoji: '⌨️', colour: SAND },
	stock_market: { emoji: '📈', colour: YELLOW },
	cover_letter: { emoji: '📄', colour: SAND },
	writing_prompts: { emoji: '✍️', colour: RED },
	carbon_footprint: { emoji: '👣', colour: GREEN },
	internet_history: { emoji: '🌐', colour: BLUE },
	meal_prep: { emoji: '🥗', colour: YELLOW }
};

/** Undefined for a person's own suggestion: its card shows the app's icon. */
export const lookOf = (id: string): IdeaLook | undefined => LOOKS[id.split('.').pop() ?? ''];

/** Width of one card (timeline.css `.g` and `.fy`, shell.css): two columns on the phone, four on the laptop. */
export const cellWidth = (page: number, device: 'phone' | 'laptop'): number =>
	device === 'phone' ? (page - 58) / 2 : (Math.min(860, page - 128) - 72) / 4;

/** How wide words are in the font of the card: the question, and the bold word before it. */
export interface Widths {
	question: (words: string) => number;
	label: (words: string) => number;
}

/** Between which characters a line may break: at spaces, and anywhere in Chinese, Japanese and Korean. */
const PIECES = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]|[^\s\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]+\s*|\s+/g;

/** Whether the question stands in two lines of the card without being cut. */
export function fitsTwoLines(label: string, question: string, cell: number, widths: Widths): boolean {
	let line = widths.label(label) + widths.question(' ');
	let lines = 1;
	for (const piece of question.match(PIECES) ?? []) {
		const wide = widths.question(piece.trimEnd());
		if (wide > cell) return false;
		if (line + wide > cell) {
			lines += 1;
			line = 0;
		}
		line += widths.question(piece);
	}
	return lines <= 2;
}

/** The ideas that can be shown: they fit, were not asked before, and each question stands once. */
export function askable(
	own: StartScreenSuggestion[],
	general: StartScreenSuggestion[],
	asked: ReadonlySet<string>,
	fits: (question: string) => boolean
): StartScreenSuggestion[] {
	const seen = new Set<string>();
	return [...own, ...general].filter(({ id, text }) => {
		if (asked.has(id) || seen.has(text) || !fits(text)) return false;
		seen.add(text);
		return true;
	});
}

/** Prepared things first, then as many ideas as there is room for. */
export const forYouList = (prepared: TimelineCard[], ideas: TimelineCard[], room: number): TimelineCard[] => [
	...prepared,
	...ideas.slice(0, Math.max(0, room - prepared.length))
];

export const ideaCard = ({ id, text }: StartScreenSuggestion): TimelineCard => ({
	id: `idea-${id}`,
	source: 'suggestion',
	state: 'for_you',
	forYouKind: 'idea',
	title: text,
	time: 0,
	sourceId: id
});
