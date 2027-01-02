/**
 * The picture of a project file: its first lines, rows or points in the drawing every answer has.
 * Kinds that are something to look at themselves (pictures, PDFs, recordings) have none here; the
 * existing file preview shows those.
 */
import { normalizeEmbedType } from '@openmates/ui/src/data/embedRegistry.generated';
import { resolveRegistryKey } from '@openmates/ui/src/services/embedFullscreenResolver';
import type { DrawnPicture } from '../core/types';
import { resultPicture } from '../pictures/results/resultPicture';

/** Files that are written. Without a single word in them they are drawn with their name. */
const WRITTEN = /^(?:code-code|docs-doc|sheets-sheet|mail-email)$/;

export interface ProjectFile {
	id: string;
	name: string;
	type: string;
	content: Record<string, unknown>;
}

/** `tint`: the project's id, so that its files share one colour. */
export async function filePicture(file: ProjectFile, tint: string): Promise<DrawnPicture | undefined> {
	const key = resolveRegistryKey(normalizeEmbedType(file.type), file.content);
	if (!key) return undefined;
	const drawn = await resultPicture({ embedId: file.id, key, kind: 'text', title: file.name, content: file.content }, tint);
	return drawn ?? (WRITTEN.test(key) ? { layout: 'text', heading: file.name, tint } : undefined);
}
