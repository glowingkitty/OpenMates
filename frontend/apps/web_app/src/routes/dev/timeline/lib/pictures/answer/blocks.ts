/**
 * Reads an answer's markdown into the few blocks a card picture needs. Small on purpose: it
 * only has to find headings, lists, tables, quotes, code and paragraphs, never to render them.
 */

export interface ListItem {
	/** Raw inline markdown, so a bold lead term can still be recognised. */
	raw: string;
	/** Task list items: ticked or open; undefined for plain points. */
	done?: boolean;
}

export type Block =
	| { kind: 'heading'; level: number; raw: string }
	| { kind: 'text'; raw: string }
	| { kind: 'list'; ordered: boolean; items: ListItem[] }
	| { kind: 'table'; header: string[]; rows: string[][] }
	| { kind: 'quote'; raw: string }
	| { kind: 'code'; lang: string; code: string };

const FENCE = /^\s*(`{3,}|~{3,})\s*([^\s`]*)/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;
const ITEM = /^(\s*)(?:([-*+•])|(\d{1,3})[.)])\s+(.*)$/;
const RULE = /^\s*(?:[-*_]\s*){3,}$/;
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/;
/** A whole line in bold is a heading in many answers. */
const BOLD_LINE = /^\s*(?:\*\*|__)([^*_]{2,70}?):?(?:\*\*|__):?\s*$/;
/** Languages that hold written words, not program code. */
const WORDS = new Set(['', 'text', 'txt', 'plaintext', 'markdown', 'md']);

/** A picture shows a few lines; what stands further back in one block is never read. */
const READ = 1500;

/** Unwraps links, embed references, emphasis, formulas and tags; keeps only the words. */
export function plain(raw: string): string {
	const start = raw.length > READ ? raw.slice(0, raw.lastIndexOf(' ', READ) + 1 || READ) : raw;
	return start
		.replace(/!?\[!?\]\([^)]*\)/g, '')
		.replace(/!\[[^\]]*\]\([^)]*\)/g, '')
		.replace(/\[([^\]]+)\]\((?:[^()]|\([^()]*\))*\)/g, '$1')
		.replace(/\[(?:\d+|\^[^\]]+)\]/g, '')
		.replace(/<br\s*\/?>/gi, ' ')
		.replace(/<\/?[a-z][^>]*>/gi, '')
		.replace(/<?https?:\/\/[^\s>)]+>?/g, '')
		.replace(/\\text(?:bf|it)?\{([^}]*)\}/g, '$1')
		.replace(/\\d?frac\{([^}]*)\}\{([^}]*)\}/g, '$1/$2')
		.replace(/\\times/g, '×')
		.replace(/\\cdot/g, '·')
		.replace(/\\approx/g, '≈')
		.replace(/\$\$|\\[()[\]]/g, '')
		.replace(/\\([%$€#_*&])/g, '$1')
		.replace(/`+([^`]*)`+/g, '$1')
		.replace(/(\*\*\*|\*\*)(?=\S)(.*?\S)\1/g, '$2')
		// a star inside a word or a number is part of it ("4*5*6 cm")
		.replace(/(^|[^\p{L}\p{N}*])\*(?=[^\s*])(.*?[^\s*])\*(?![\p{L}\p{N}*])/gu, '$1$2')
		.replace(/\*\*/g, '')
		// a star without a partner: the text ended before it, or it marks a note
		.replace(/(^|[\s("“„«])\*(?=\p{L})/gu, '$1')
		.replace(/([\p{L}\p{N}.,!?)])\*(?=[\s.,;:!?)]|$)/gu, '$1')
		.replace(/~~(.*?)~~/g, '$1')
		.replace(/(^|[^\p{L}\p{N}_])_{1,2}(?=\S)(.*?\S)_{1,2}(?![\p{L}\p{N}_])/gu, '$1$2')
		.replace(/&nbsp;/g, ' ')
		.replace(/&amp;/g, '&')
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/\s+/g, ' ')
		.replace(/\s+([.,;:!?])(?=\s|$)/g, '$1')
		.replace(/^(?:\p{Extended_Pictographic}|\u200d|\ufe0f|\s)+/u, '')
		.trim();
}

/** App results are kept in the answer as JSON blocks; they are results, not words. */
const isEmbed = (code: string): boolean => /^\s*\{[\s\S]*"(?:embed_id|embed_ids|type)"\s*:/.test(code);

function cells(line: string): string[] {
	const inner = line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '');
	return inner.split(/(?<!\\)\|/).map((cell) => cell.replace(/\\\|/g, '|').trim());
}

export function readBlocks(markdown: string): Block[] {
	const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
	const blocks: Block[] = [];
	let words: string[] = [];
	const flush = () => {
		const raw = words.join(' ').trim();
		if (plain(raw)) blocks.push({ kind: 'text', raw });
		words = [];
	};

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const fence = FENCE.exec(line);
		if (fence) {
			flush();
			const body: string[] = [];
			while (++i < lines.length && !lines[i].trim().startsWith(fence[1])) body.push(lines[i]);
			const code = body.join('\n').replace(/^\n+|\s+$/g, '');
			const lang = fence[2].toLowerCase();
			if (!code || isEmbed(code)) continue;
			if (WORDS.has(lang) && !/[{};=<>$]|^\s{2,}\S/m.test(code)) {
				blocks.push({ kind: 'quote', raw: code.replace(/\n{2,}/g, '\n') });
			} else blocks.push({ kind: 'code', lang, code });
			continue;
		}
		if (!line.trim() || (RULE.test(line) && !line.includes('|'))) {
			flush();
			continue;
		}
		const heading = HEADING.exec(line) ?? null;
		const boldLine = heading ? null : BOLD_LINE.exec(line);
		if (heading || (boldLine && words.length === 0 && /^[^"“„«].*[^.!?]$/.test(boldLine[1]))) {
			const raw = heading ? heading[2] : boldLine![1];
			// a bold line on its own is only a heading when something follows it
			if (heading || lines.slice(i + 1).some((next) => next.trim())) {
				flush();
				if (plain(raw)) blocks.push({ kind: 'heading', level: heading ? heading[1].length : 7, raw });
				continue;
			}
		}
		if (line.includes('|') && TABLE_RULE.test(lines[i + 1] ?? '') && (lines[i + 1] ?? '').includes('-')) {
			const header = cells(line);
			if (header.length > 1) {
				flush();
				const rows: string[][] = [];
				i += 1;
				while (i + 1 < lines.length && lines[i + 1].includes('|')) rows.push(cells(lines[++i]));
				blocks.push({ kind: 'table', header, rows });
				continue;
			}
		}
		if (/^\s*>/.test(line)) {
			flush();
			const body = [line];
			while (/^\s*>/.test(lines[i + 1] ?? '')) body.push(lines[++i]);
			const raw = body.map((entry) => entry.replace(/^\s*(?:>\s?)+/, '')).join('\n').trim();
			if (plain(raw)) blocks.push({ kind: 'quote', raw });
			continue;
		}
		const item = ITEM.exec(line);
		if (item) {
			flush();
			i = readList(lines, i, item, blocks);
			continue;
		}
		words.push(line.trim());
	}
	flush();
	return blocks;
}

/** Reads one list from line `i`; nested points belong to their parent and are left out. */
function readList(lines: string[], i: number, first: RegExpExecArray, blocks: Block[]): number {
	const indent = first[1].length;
	const ordered = first[3] !== undefined;
	const items: ListItem[] = [];
	let end = i;
	for (let k = i; k < lines.length; k++) {
		const match = ITEM.exec(lines[k]);
		if (match && match[1].length <= indent + 1) {
			if ((match[3] !== undefined) !== ordered) break;
			const task = /^\[([ xX])\]\s+(.*)$/.exec(match[4]);
			items.push(task ? { raw: task[2], done: task[1] !== ' ' } : { raw: match[4] });
		} else if (!lines[k].trim()) {
			const next = lines.slice(k + 1).find((entry) => entry.trim());
			if (!next || !(ITEM.test(next) || /^\s{2,}/.test(next))) break;
		} else if (!match && !/^\s/.test(lines[k])) {
			break;
		}
		end = k;
	}
	const last = blocks[blocks.length - 1];
	const kept = items.filter((entry) => plain(entry.raw));
	if (kept.length) {
		if (ordered && last?.kind === 'list' && last.ordered) last.items.push(...kept);
		else blocks.push({ kind: 'list', ordered, items: kept });
	}
	return end;
}
