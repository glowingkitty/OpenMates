/** A question with one short answer: a name, a place, a year. */
import { defineTemplate } from '../template';
import type { InfoBase } from '../types';

export interface FactInfo extends InfoBase {
	template: 'fact';
	/** The answer itself, at most 28 letters: "Canberra". */
	answer: string;
	/** What was asked, at most 34 letters: "Capital of Australia". */
	about?: string;
	/** One thing worth knowing about it, at most 80 letters. */
	text?: string;
	emoji?: string;
}

export default defineTemplate<FactInfo>({
	name: 'fact',
	theme: { main: 'lilac', contrast: 'sun', a: 'mint', b: 'rose', c: 'sand', d: 'sky' }
});
