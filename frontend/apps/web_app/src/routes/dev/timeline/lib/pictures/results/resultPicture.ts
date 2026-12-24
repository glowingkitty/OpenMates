/**
 * The newest result of a chat as a drawing (contract "Third round", picture order b): opens the
 * results behind a search through the reader it is given, hands the app's own table and code
 * parsers to the pure mapping (draw.ts) and asks the server for nothing itself.
 * `undefined` means the result holds nothing readable; the card then draws the answer.
 */
import { parseCodeEmbedContent } from '@openmates/ui/src/components/embeds/code/codeEmbedContent';
import { parseSheetEmbedContent, stripInlineMarkdown } from '@openmates/ui/src/components/embeds/sheets/sheetEmbedContent';
import { openEmbed, type EmbedReader, type OpenedEmbed } from '../../card/result';
import type { DrawnPicture } from '../../core/types';
import { draw, type Parsers } from './draw';
import { childIds, text } from './fields';

/** A drawing shows at most six lines; more results are not opened. */
const MAX_CHILDREN = 6;

const parsers: Parsers = {
	sheet(c) {
		const { title, parsedTable } = parseSheetEmbedContent(c);
		const cells = (row: { content: string }[]) => row.map((cell) => stripInlineMarkdown(cell.content).trim());
		return { title: title ?? '', headers: cells(parsedTable.headers), rows: parsedTable.rows.map(cells) };
	},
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
	read?: EmbedReader
): Promise<DrawnPicture | undefined> {
	const ids = read && embed.key.startsWith('app:') ? childIds(embed.content).slice(0, MAX_CHILDREN) : [];
	const opened = read ? await Promise.all(ids.map((id) => openEmbed(id, read))) : [];
	return draw(embed, opened.flatMap((child) => (child ? [child.content] : [])), tint, parsers);
}
