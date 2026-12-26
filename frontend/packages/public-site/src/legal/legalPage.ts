/**
 * A legal document as a page: its text up to the first part, then the parts with a fixed id and an icon.
 * It only cuts the rendered document. Every word comes from buildLegalContent.ts and stays as it is.
 */
import MarkdownIt from 'markdown-it';

export type LegalIcon = 'question' | 'all' | 'lock' | 'grid' | 'globe' | 'check' | 'cal' | 'out' | 'pen' | 'release' | 'ml' | 'euro' | 'bell' | 'code' | 'devices';
export interface LegalPart { id: string; title: string; icon: LegalIcon; html: string }

/** The headings by their key: the address inside the page, the same in every language, and the icon. */
const PARTS: Record<string, [id: string, icon: LegalIcon]> = {
	'legal.privacy.quick_answers.heading': ['answers', 'question'],
	'legal.privacy.overview.heading': ['overview', 'all'],
	'legal.privacy.protection.heading': ['protection', 'lock'],
	'legal.privacy.data_categories.heading': ['data', 'grid'],
	'legal.privacy.providers.heading': ['providers', 'globe'],
	'legal.privacy.security_measures.heading': ['security', 'check'],
	'legal.privacy.data_retention.heading': ['retention', 'cal'],
	'legal.privacy.limitations_of_erasure.heading': ['erasure', 'out'],
	'legal.privacy.legal_basis.heading': ['basis', 'pen'],
	'legal.privacy.legal_rights.heading': ['rights', 'release'],
	'legal.privacy.contact.heading': ['contact', 'ml'],
	'legal.terms.agreement.heading': ['agreement', 'check'],
	'legal.terms.about.heading': ['about', 'all'],
	'legal.terms.intellectual_property.heading': ['property', 'code'],
	'legal.terms.use_license.heading': ['license', 'pen'],
	'legal.terms.ai_accuracy.heading': ['accuracy', 'question'],
	'legal.terms.credits.heading': ['credits', 'euro'],
	'legal.terms.disclaimer.heading': ['disclaimer', 'bell'],
	'legal.terms.limitations.heading': ['limitations', 'grid'],
	'legal.terms.service_availability.heading': ['availability', 'devices'],
	'legal.terms.encryption_keys.heading': ['keys', 'lock'],
	'legal.terms.governing_law.heading': ['law', 'release'],
	'legal.terms.contact.heading': ['contact', 'ml'],
	'legal.imprint.information_tmg': ['information', 'all'],
	'legal.imprint.contact': ['contact', 'ml']
};

const ROLES: Record<string, string> = { table_open: 'table', thead_open: 'rowgroup', tbody_open: 'rowgroup', tr_open: 'row', th_open: 'columnheader', td_open: 'cell' };
/** Some headings carry their number in the text itself, others get it when the document is built. */
const unnumbered = (title: string) => title.replace(/^\d+\. /, '');
const markdown = new MarkdownIt({ html: false, linkify: true });

export function legalPage(body: string, slug: 'privacy' | 'terms' | 'imprint', t: (key: string) => string): { intro: string; parts: LegalPart[] } {
	const tokens = markdown.parse(body, {});
	const render = (from: number, to: number) => markdown.renderer.render(tokens.slice(from, to), markdown.options, {});
	const starts = tokens.flatMap((token, index) => (token.type === 'heading_open' && token.tag === 'h2' ? [index] : []));

	// On a phone a row of a table stands as a block; each cell then needs the name of its column, and
	// the roles keep it a table for screen readers.
	let columns: string[] = [];
	let column = 0;
	tokens.forEach((token, index) => {
		if (token.type in ROLES) token.attrSet('role', ROLES[token.type]);
		if (token.type === 'thead_open') columns = [];
		if (token.type === 'tr_open') column = 0;
		if (token.type === 'th_open') columns.push(tokens[index + 1].children?.map((child) => child.content).join('') ?? '');
		if (token.type === 'td_open') token.attrSet('data-label', columns[column++] ?? '');
	});

	const parts = starts.map((start, index) => {
		const title = tokens[start + 1].content;
		const key = Object.keys(PARTS).find((entry) => entry.startsWith(`legal.${slug}.`) && unnumbered(title) === unnumbered(t(entry)));
		if (!key) throw new Error(`legalPage.ts has no address and icon for "${title}" in ${slug}`);
		const [id, icon] = PARTS[key];
		return { id, title, icon, html: render(start, starts[index + 1] ?? tokens.length) };
	});
	return { intro: render(0, starts[0] ?? tokens.length), parts };
}

/** The same document in one piece, to compare. */
export const legalText = (body: string): string => markdown.render(body);
