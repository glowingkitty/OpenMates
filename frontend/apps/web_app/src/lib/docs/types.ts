/** The data of the documentation as scripts/docs-site.mjs and scripts/docs-apps.mjs write it. */
export interface Item {
	title: string;
	/** HTML made by the build from the Markdown of the repository. */
	text: string;
	href?: string;
	value?: string;
	icon?: string;
	end?: string;
	show?: string;
}
export type Block =
	| { kind: 'head'; text: string; icon?: string; id: string }
	| { kind: 'text' | 'note'; html: string }
	| { kind: 'code'; parts: string[]; shell: boolean; lang: string }
	| { kind: 'links'; items: { title: string; href: string }[] }
	| { kind: 'steps' | 'rows' | 'facts' | 'bars'; items: Item[] };
export interface CodeLink {
	title: string;
	href: string;
	path: string;
}
export interface Page {
	title: string;
	intro: string;
	blocks: Block[];
	code: CodeLink[];
	checked: string;
}
export type Tint = 'p1' | 'p2' | 'p3' | 'p4' | 'p5';
export interface PageEntry {
	id: string;
	menu: string;
	tint: Tint;
	href: string;
	title?: string;
	intro?: string;
}
export interface Section {
	id: string;
	title: string;
	intro: string;
	icon: string;
	featured: string[];
	pages: PageEntry[];
}
export interface Skill {
	id: string;
	name: string;
	what: string;
	/** The beginning of a message about this skill, which the person finishes. */
	start: string;
	free: boolean;
	needsAccount: string | null;
	price: string;
	models: { name: string; price: string }[];
	questions: string[];
	companies: string[];
	example: unknown;
	source: string | null;
}
export interface App {
	id: string;
	icon: string;
	name: string;
	what: string;
	free: boolean;
	skills: Skill[];
}
export interface Model {
	id: string;
	name: string;
	logo: string;
	level: 'low' | 'medium' | 'high' | 'max';
	/** Where the text is processed first, and what else can happen to it. */
	flag: string;
	country: string;
	goes: string;
	/** Who processes the text first, and the address of that company's own privacy policy. */
	host: string;
	policy?: string;
	/** Every server that can get the text is in the EU. */
	eu: boolean;
	/** Words for 1 euro, as shown. */
	writes: string;
	/** Tokens for 1 credit, as shown. */
	tokens: { read: string; write: string };
	group: number;
	current: boolean;
}
