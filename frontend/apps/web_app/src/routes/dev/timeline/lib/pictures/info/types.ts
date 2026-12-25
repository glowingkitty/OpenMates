/**
 * The data of an answer's picture. One object gives all four sizes: watch card, card, large picture
 * and large picture on the watch. It holds words and numbers only. Colours are roles that the
 * templates name (colours.ts), so another colour style changes old pictures at once.
 * What is not known is left out; a template never fills a gap.
 */
export type InfoSize = 'watch' | 'card' | 'watchLarge' | 'large';

/** A part of the large picture below the template's own parts. */
export type Band =
	| { kind: 'tiles'; title?: string; items: { emoji?: string; value?: string; text: string }[] }
	| { kind: 'number'; title: string; value: string; text?: string; emoji?: string }
	| { kind: 'note'; title: string; text?: string; emoji?: string }
	| { kind: 'bars'; title: string; items: { name: string; text: string; v: number; best?: boolean }[] }
	| { kind: 'pair'; title?: string; items: { emoji?: string; title: string; text?: string; value?: string }[] }
	| { kind: 'list'; title: string; items: { title: string; text?: string; label?: string; value?: string }[] }
	| { kind: 'words'; title?: string; text: string };

/** What every picture has. Each template adds its own fields in `templates/<name>.ts`. */
export interface InfoBase {
	/** Language of the words. */
	lang?: string;
	/**
	 * The colour of the project's family that is the ground: light, strong, dark or bright. Any other
	 * word is ignored. Without it the ground differs from picture to picture. Never a real colour.
	 */
	ground?: string;
	more?: Band[];
	/**
	 * The stored results this picture shows, by id. `part`: not everything of it is in the picture,
	 * so the result keeps its own place in the answer.
	 */
	shows?: { id: string; part?: true }[];
}

/** A picture of any template; the template's own fields are known to its own files only. */
export interface InfoPicture extends InfoBase {
	template: string;
}
