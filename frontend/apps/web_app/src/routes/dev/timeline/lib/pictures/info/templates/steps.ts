/** A way to do something: the title and what to do, one step after the other. */
import { paint, type Colours, type Role } from '../colours';
import { defineTemplate } from '../template';
import type { InfoBase } from '../types';

export interface StepsInfo extends InfoBase {
	template: 'steps';
	/** At most 40 letters: "Change the bicycle tube". */
	title: string;
	/** What it is about or for, at most 40 letters. */
	text?: string;
	/** For the whole; without it the number of the steps stands large on the card. */
	emoji?: string;
	/** In their order, 2 to 8. `title` at most 30 letters, `text` at most 80. */
	steps: { title: string; text?: string; emoji?: string }[];
}

const COUNT: Record<string, string> = { en: 'steps', de: 'Schritte' };

/** How many, as words: "5 steps". Nothing in a language whose word is not known here, so no picture mixes two languages. */
export function countOf(data: StepsInfo): string | undefined {
	const word = COUNT[(data.lang ?? 'en').slice(0, 2)];
	return word ? `${data.steps.length} ${word}` : undefined;
}

/** The colours of the steps in turn. In a project's colours `b` and `c` are the same, so they are never neighbours. */
const TURN: [Role, 'bg' | 'second'][] = [['contrast', 'bg'], ['main', 'bg'], ['b', 'bg'], ['d', 'bg'], ['main', 'second'], ['c', 'bg']];

/** The colours of one step, as variables for its styles. */
export function groundOf(colours: Colours, i: number): string {
	const [role, on] = TURN[i % TURN.length];
	return paint(colours[role], on);
}

export default defineTemplate<StepsInfo>({
	name: 'steps',
	theme: { main: 'sand', contrast: 'rose', a: 'peach', b: 'sun', c: 'leaf', d: 'sky' }
});
