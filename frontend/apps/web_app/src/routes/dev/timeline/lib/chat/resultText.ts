/**
 * The words of a result, as the current app copies and downloads them from the menu on a result
 * (ChatMessage.svelte): code as code, a document without its markup, a table with one cell per
 * column, a search as its query and links, anything else field by field. Pure, so it is tested alone.
 */
export type Content = Record<string, unknown>;

/** Keys that open or locate an encrypted file; they never leave through the clipboard. */
const NEVER = new Set(['aes_key', 'aes_nonce', 's3_key', 's3_base_url', 'iv', 'thumbnail_s3_key', 'screenshot_s3_keys', 'thumbnail_url', 'docx_s3_key', 'pdf_s3_key']);
const FIRST = ['title', 'query', 'name', 'prompt', 'expression', 'plot_spec'];

const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const list = (content: Content): Content[] => (Array.isArray(content.results) ? (content.results as Content[]) : []);

/** A markdown table with tabs between the cells, which every spreadsheet takes as columns. */
export function tableText(content: Content): string {
	return (str(content.code) || str(content.table))
		.split('\n')
		.filter((line) => line.trim() && !/^[\s|:-]+$/.test(line))
		.map((line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim()).join('\t'))
		.join('\n');
}

export function transcriptText(content: Content): string {
	return list(content)
		.filter((r) => str(r.transcript))
		.map((r) => {
			const title = str((r.metadata as Content | undefined)?.title);
			const count = typeof r.word_count === 'number' ? `Word count: ${r.word_count.toLocaleString()}\n\n` : '';
			return `${title ? `# ${title}\n\n` : ''}${str(r.url) ? `Source: ${str(r.url)}\n\n` : ''}${count}${str(r.transcript)}`;
		})
		.join('\n\n---\n\n');
}

function searchText(content: Content): string {
	const provider = str(content.provider);
	const links = list(content).flatMap((r) => (str(r.url) ? [`- ${str(r.url)}`] : []));
	return [`*Query:*\n"${str(content.query)}"`, ...(provider ? [`*Provider:*\n${provider}`] : []), ['*Results:*', ...links].join('\n')].join('\n\n');
}

function readText(content: Content): string {
	return list(content)
		.map((r) => [str(r.title) && `# ${str(r.title)}`, str(r.url) && `*Source:* ${str(r.url)}`, str(r.markdown)].filter(Boolean).join('\n\n'))
		.filter(Boolean)
		.join('\n\n---\n\n');
}

function calculationText(content: Content): string {
	const title = str(content.title);
	const query = str(content.query);
	const lines = [title && `Title: ${title}`, query && `Expression: ${query}`];
	for (const r of list(content)) {
		if (str(r.title) !== title) lines.push(str(r.title) && `Title: ${str(r.title)}`);
		if (str(r.expression) !== query) lines.push(str(r.expression) && `  ${str(r.expression)}`);
		if (r.result) lines.push(`= ${String(r.result)}${str(r.result_type) ? ` (${str(r.result_type)})` : ''}`);
		if (str(r.error)) lines.push(`Error: ${str(r.error)}`);
		if (Array.isArray(r.steps)) lines.push(...r.steps.map((step, i) => `  Step ${i + 1}: ${String(step)}`));
	}
	return lines.filter(Boolean).join('\n');
}

function fieldsText(content: Content): string {
	const line = (key: string): string[] => {
		const value = content[key];
		if (typeof value === 'number') return [`${key}: ${value}`];
		return str(value).trim() ? [`${key}: ${str(value).trim()}`] : [];
	};
	const others = Object.keys(content).filter((key) => !NEVER.has(key) && !FIRST.includes(key));
	return [...FIRST, ...others].flatMap(line).join('\n');
}

/** The words of a document; its markup is read by the browser without running anything in it. */
const documentText = (content: Content): string =>
	new DOMParser().parseFromString(str(content.html), 'text/html').body.textContent ?? '';

/** Empty when there is nothing to copy. */
export function resultText(appId: string, skillId: string, content: Content): string {
	if (appId === 'code' && str(content.code)) return str(content.code);
	if (appId === 'docs' && str(content.html)) return documentText(content);
	if (appId === 'sheets') return tableText(content);
	if (appId === 'videos' && skillId === 'get_transcript') return transcriptText(content);
	if ((appId === 'web' || appId === 'news') && skillId === 'read') return readText(content);
	if (['web', 'news', 'videos'].includes(appId) && skillId === 'search' && Array.isArray(content.results)) return searchText(content);
	if (appId === 'math' && skillId === 'calculate') return calculationText(content);
	return fieldsText(content);
}
