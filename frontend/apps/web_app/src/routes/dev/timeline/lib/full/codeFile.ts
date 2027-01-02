/**
 * The page of one code file (drawing l80): its name, its language and length, and the code itself.
 * Files that today's view shows in another way keep that view: changes to a file, files with a
 * preview, files that are still being written, and files with earlier versions to go back to.
 */
import { countCodeLines, formatLanguageName, parseCodeEmbedContent } from '@openmates/ui/src/components/embeds/code/codeEmbedContent';
import { resolveCodePreviewKind } from '@openmates/ui/src/components/embeds/code/interactiveHtmlSandbox';
import type { CodeRunOutput } from '@openmates/ui/src/types/chat';
import { number, text, type Content } from '../pictures/results/fields';
import CodeText from './CodeText.svelte';
import type { ResultPage } from './resultPages';
import { S } from './strings';

export interface CodeFile {
	code: string;
	language: string;
}

export function codePage(content: Content): ResultPage | null {
	const file = parseCodeEmbedContent(typeof content.code === 'string' ? content.code : '', {
		language: text(content, 'language') || undefined,
		filename: text(content, 'filename') || undefined
	});
	const { code, language = '', filename = '' } = file;
	const changes = language.toLowerCase() === 'diff';
	if (!code.trim() || changes || text(content, 'status') === 'processing' || (number(content, 'version_number') ?? 1) > 1) return null;
	if (resolveCodePreviewKind(language, filename, code)) return null;
	const title = filename.split(/[/\\]/).at(-1) || S.codeWithoutName;
	const source = [formatLanguageName(language), S.lines(countCodeLines(code))].filter(Boolean).join(', ');
	const shown: CodeFile = { code: code.replace(/\n$/, ''), language };
	return {
		app: 'code',
		picture: { look: 'thing', title, detail: source, upright: false },
		plain: true,
		title,
		source,
		facts: [],
		pen: 'text',
		goInView: 'embed-run-button',
		goShowsView: true,
		body: CodeText,
		content: { file: shown },
		used: ''
	};
}

/** What the program itself wrote, without the lines about preparing and ending the run. */
export function writtenBy(run: Pick<CodeRunOutput, 'output' | 'events'>): string {
	const own = run.events?.filter((e) => e.kind === 'stdout' || e.kind === 'stderr');
	return (own ? own.map((e) => e.text).join('') : run.output).trimEnd();
}
