/** What a template says about itself. Its drawing is the component of the same name beside it. */
import type { Content } from '../results/fields';
import type { Theme } from './colours';
import type { InfoPicture } from './types';

/** A picture made of stored results, and which of them it shows. */
export interface Filled<T extends InfoPicture> {
	picture: T;
	shown: Content[];
}

export interface Template<T extends InfoPicture = InfoPicture> {
	/** As in the data's `template`. The drawing is `templates/<Name>.svelte`, with a capital letter. */
	name: T['template'];
	/** Which colours its roles have in the drawings. */
	theme: Theme;
	/** The stored results it can be filled from: `app:skill` of a search, registry name of a single result. */
	results?: readonly string[];
	/** Fills it from such results, those named in the answer first; undefined when a needed part is missing. */
	fill?: (found: Content[], locale?: string) => Filled<T> | undefined;
}

export const defineTemplate = <T extends InfoPicture>(template: Template<T>): Template<T> => template;
