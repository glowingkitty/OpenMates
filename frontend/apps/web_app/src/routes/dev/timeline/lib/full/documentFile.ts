/**
 * The page of one document (drawing l65): a sheet of paper with its text, its name and length in the
 * header. Documents that today's view shows in another way keep that view: those still being
 * written, those with earlier versions to go back to, and those stored only as pictures of pages.
 */
import { countDocWords, docxModelToHtml, extractDocumentFilename, extractDocumentTitle } from '@openmates/ui/src/components/embeds/docs/docsEmbedContent';
import { number, text, type Content } from '../pictures/results/fields';
import DocumentText from './DocumentText.svelte';
import type { ResultPage } from './resultPages';
import { S } from './strings';

/** How many pages it has; known once the server has drawn them. */
const pagesOf = (content: Content): number => {
	const drawn = content.screenshot_s3_keys;
	return drawn && typeof drawn === 'object' ? Object.keys(drawn).length : 0;
};

export function documentPage(content: Content, used: string): ResultPage | null {
	const html = text(content, 'html') || docxModelToHtml(content.docx_model);
	const words = countDocWords(html);
	if (!words || text(content, 'status') === 'processing' || (number(content, 'version_number') ?? 1) > 1) return null;
	const file = text(content, 'filename') || extractDocumentFilename(html) || '';
	const title = text(content, 'title') || extractDocumentTitle(html) || file.replace(/\.docx?$/i, '') || S.documentWithoutName;
	const pages = pagesOf(content);
	const source = pages ? S.pages(pages) : S.words(number(content, 'word_count') || words);
	return {
		app: 'docs',
		picture: { look: 'thing', title, detail: source, upright: false },
		plain: true,
		paper: true,
		name: title,
		title,
		source,
		facts: [],
		pen: 'text',
		download: 'embed-download-button',
		edit: 'docs-edit-button',
		body: DocumentText,
		content: { html },
		used
	};
}
