/**
 * What the entries of the menu on a result do, each with the function the current app has for it.
 * Everything happens on this device. Success and failure are told by the app's own notices.
 */
import { get } from 'svelte/store';
import { embedStore, notificationStore, text } from '@repo/ui';
import { copyImageEmbed, downloadImageEmbed } from '@openmates/ui/src/components/embeds/images/imageEmbedActions';
import { prepareDocsDownload, triggerDocsDownload } from '@openmates/ui/src/components/embeds/docs/docsDownload';
import { writeEmbedToClipboard } from '@openmates/ui/src/message_parsing/serializers';
import type { EmbedNodeAttributes } from '@openmates/ui/src/message_parsing/types';
import { dispatchEmbedFullscreen } from '@openmates/ui/src/services/embedFullscreenController';
import { decodeToonContent, resolveEmbed } from '@openmates/ui/src/services/embedResolver';
import type { Result } from './resultMenu.svelte';
import { resultText, tableText, transcriptText, type Content } from './resultText';

/** Words can name a result by a short name; the store knows its id. */
const idOf = (result: Result): string => embedStore.resolveByRef(result.embedId) ?? result.embedId;

async function contentOf(result: Result): Promise<Content> {
	const embed = await resolveEmbed(idOf(result));
	const content: unknown = typeof embed?.content === 'string' ? await decodeToonContent(embed.content) : embed?.content;
	if (!content || typeof content !== 'object') throw new Error('The result is not on this device');
	return content as Content;
}

export function viewResult(result: Result): void {
	dispatchEmbedFullscreen({
		embedId: idOf(result),
		embedType: result.type || null,
		attrs: { ...result.attrs, app_id: result.appId, skill_id: result.skillId || undefined },
		embedData: null,
		decodedContent: null
	});
}

const isPicture = (result: Result): boolean => result.appId === 'images' && result.skillId !== 'search';

/** The clipboard is asked before anything is awaited: Safari allows it only within the press. */
function writeCopy(result: Result): Promise<void> {
	const id = idOf(result);
	const attrs = { ...result.attrs, id, type: result.type || 'app-skill-use', contentRef: `embed:${id}`, app_id: result.appId, skill_id: result.skillId || undefined } as EmbedNodeAttributes;
	if (isPicture(result)) return copyImageEmbed(id, attrs);
	const link = result.type === 'videos-video' && typeof result.attrs.url === 'string' ? result.attrs.url : '';
	const words = link
		? Promise.resolve(link)
		: contentOf(result).then((content) => {
				const said = resultText(result.appId, result.skillId, content);
				if (!said) throw new Error('The result has no words to copy');
				return said;
			});
	return Promise.all([writeEmbedToClipboard(attrs, words), words]).then(() => undefined);
}

export async function copyResult(result: Result): Promise<void> {
	try {
		await writeCopy(result);
		notificationStore.success(get(text)('embeds.copied_to_clipboard'));
	} catch (error) {
		console.error('[timeline/chat] copying a result failed', error);
		notificationStore.error(get(text)('embeds.copy_failed'));
	}
}

function saveFile(words: string, type: string, name: string): void {
	if (!words) throw new Error('The result has nothing to download');
	triggerDocsDownload({ filename: name, blob: new Blob([words], { type }) });
}

const fileName = (title: unknown, otherwise: string): string =>
	(typeof title === 'string' && title ? title : otherwise).replace(/[^a-z0-9]/gi, '_').toLowerCase();

/** Returns the app's sentence for this kind of file; the transcript has none there. */
async function writeDownload(result: Result): Promise<string | undefined> {
	if (isPicture(result)) {
		await downloadImageEmbed(idOf(result));
		return 'Image downloaded';
	}
	const content = await contentOf(result);
	const said = (key: string): string => (typeof content[key] === 'string' ? (content[key] as string) : '');
	if (result.appId === 'docs') {
		triggerDocsDownload(
			await prepareDocsDownload({
				filename: said('filename') || said('title') || undefined,
				title: said('title') || undefined,
				htmlContent: said('html'),
				docxS3Key: said('docx_s3_key') || undefined,
				aesKey: said('aes_key') || undefined
			})
		);
		return 'Document downloaded';
	}
	if (result.appId === 'sheets') {
		saveFile(tableText(content), 'text/tab-separated-values;charset=utf-8', `${fileName(content.title, 'table')}.tsv`);
		return 'Table downloaded';
	}
	if (result.appId === 'videos') {
		const first = (content.results as { metadata?: { title?: string }; url?: string }[] | undefined)?.[0];
		saveFile(transcriptText(content), 'text/markdown', `${fileName(first?.metadata?.title || first?.url, 'Video Transcript')}_transcript.md`);
		return undefined;
	}
	if (!said('code')) throw new Error('The result has nothing to download');
	const { downloadCodeFile } = await import('@openmates/ui/src/services/zipExportService');
	await downloadCodeFile(said('code'), said('language') || 'text', said('filename') || undefined);
	return get(text)('embeds.code_file_downloaded');
}

export async function downloadResult(result: Result): Promise<void> {
	try {
		const done = await writeDownload(result);
		if (done) notificationStore.success(done);
	} catch (error) {
		console.error('[timeline/chat] downloading a result failed', error);
		notificationStore.error(get(text)('embeds.action_failed'));
	}
}
