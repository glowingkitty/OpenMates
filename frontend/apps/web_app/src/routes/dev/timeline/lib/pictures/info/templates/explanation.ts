/** Something explained in a few words: the subject, the whole answer in one sentence, and the two or three parts that matter most. */
import { defineTemplate } from '../template';
import type { InfoBase } from '../types';

export interface ExplanationInfo extends InfoBase {
	template: 'explanation';
	/** The subject, at most 30 letters: "Why the sky is blue". */
	title: string;
	/** The whole answer in one sentence, at most 90 letters. */
	short: string;
	emoji?: string;
	/** Two or three. `title` at most 20 letters, `text` at most 60. */
	parts: { title: string; text: string; emoji?: string }[];
}

export default defineTemplate<ExplanationInfo>({
	name: 'explanation',
	theme: { main: 'leaf', contrast: 'sun', a: 'rose', b: 'sky', c: 'sea', d: 'lilac' }
});
