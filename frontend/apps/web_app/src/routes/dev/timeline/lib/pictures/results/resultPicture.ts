/**
 * The newest result of a chat as a drawing (contract "Third round", picture order b): opens the
 * results behind a search through the reader it is given, hands the app's own table and code
 * parsers to the pure mapping (draw.ts) and asks the server for nothing itself.
 * What was hidden from the AI is put back first: a drawing cuts its words, and a cut stand-in is not found.
 * `undefined` means the result holds nothing readable; the card then draws the answer.
 */
import { parseCodeEmbedContent } from '@openmates/ui/src/components/embeds/code/codeEmbedContent';
import { parseSheetEmbedContent, stripInlineMarkdown } from '@openmates/ui/src/components/embeds/sheets/sheetEmbedContent';
import { openEmbed, type EmbedReader, type OpenedEmbed } from '../../card/result';
import type { DrawnPicture } from '../../core/types';
import { withNames } from '../../data/hiddenNames';
import { draw, type Parsers } from './draw';
import { childIds, text } from './fields';

/** A drawing shows at most six lines; more results are not opened. */
const MAX_CHILDREN = 6;

/** A stored table as its title and the words of its cells. */
export const sheetOf: Parsers['sheet'] = (c) => {
	const { title, parsedTable } = parseSheetEmbedContent(c);
	const cells = (row: { content: string }[]) => row.map((cell) => stripInlineMarkdown(cell.content).trim());
	return { title: title ?? '', headers: cells(parsedTable.headers), rows: parsedTable.rows.map(cells) };
};

const parsers: Parsers = {
	sheet: sheetOf,
	code(c) {
		const file = parseCodeEmbedContent(typeof c.code === 'string' ? c.code : '', {
			language: text(c, 'language'),
			filename: text(c, 'filename')
		});
		return { code: file.code, filename: file.filename ?? '' };
	}
};

export async function resultPicture(
	embed: OpenedEmbed,
	tint: string,
	read?: EmbedReader,
	names: (text: string) => string = (text) => text
): Promise<DrawnPicture | undefined> {
	const ids = read && embed.key.startsWith('app:') ? childIds(embed.content).slice(0, MAX_CHILDREN) : [];
	const opened = read ? await Promise.all(ids.map((id) => openEmbed(id, read))) : [];
	const named = { ...embed, title: names(embed.title), content: withNames(embed.content, names) };
	return draw(named, opened.flatMap((child) => (child ? [withNames(child.content, names)] : [])), tint, parsers);
}
