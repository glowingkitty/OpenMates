/**
 * The newest result of a chat, found in its real answers on this device. Walks the assistant
 * messages from the newest back and resolves their embeds through the existing embed store:
 * the newest picture, page, video, map or chart wins; without one, the newest other embed;
 * without any embed there is no result and the card shows the answer's words instead.
 * Pictures and videos are decrypted by the existing media loaders; everything else is drawn by the
 * existing embed preview, so nothing about the content is re-implemented or made up here.
 */
import { embedStore } from '@repo/ui';
import { cardImageFile, type StoredImageFiles } from '@openmates/ui/src/components/embeds/images/cardImageFile';
import { fetchAndDecryptImage } from '@openmates/ui/src/components/embeds/images/imageEmbedCrypto';
import type { VideoFiles, VideoFileVariant } from '@openmates/ui/src/components/embeds/videos/videoGenerateCard';
import { resolveRegistryKey } from '@openmates/ui/src/services/embedFullscreenResolver';
import {
	decodeToonContent,
	extractEmbedReferences,
	resolveEmbed
} from '@openmates/ui/src/services/embedResolver';
import { hasMediaEncryptionMetadata } from '@openmates/ui/src/services/encryption/mediaEncryption';
import type { ThreadMessage } from '../chat/thread.svelte';
import { VISUAL_KINDS, type ResultKind } from '../core/types';

/** Where a made video lies and how it is decrypted on this device. */
export interface VideoSource {
	baseUrl: string;
	file: VideoFileVariant;
	aesKey: string;
	aesNonce: string;
}

export interface CardResult {
	kind: ResultKind;
	embedId: string;
	title: string;
	/** Decrypted picture; the caller makes and releases the object URL. */
	image?: Blob;
	video?: VideoSource;
	/** Source of a small page or app, run in the existing sandboxed frame. */
	html?: string;
	/** Words of the answer that carries the result, without its embeds; shown below it. */
	details?: string;
}

/** Older answers are not searched further back than this many embeds. */
const MAX_EMBEDS = 24;
const INLINE_REF = /\]\(embed:([^)\s]+)\)/g;

function embedIdsOf(message: ThreadMessage): string[] {
	const ids = extractEmbedReferences(message.content).map((r) => r.embed_id);
	for (const m of message.content.matchAll(INLINE_REF)) {
		const id = embedStore.resolveByRef(decodeURIComponent(m[1]));
		if (id) ids.push(id);
	}
	return [...new Set(ids)].reverse();
}

const JSON_BLOCK = /```json\n[\s\S]*?\n```/g;
const EMBED_LINK = /!?\[[^\]]*\]\(embed:[^)\s]+\)/g;

/** The answer's own words; only blocks that really are embed references are taken out. */
function wordsOf(markdown: string): string {
	return markdown
		.replace(JSON_BLOCK, (block) => (extractEmbedReferences(block).length > 0 ? '' : block))
		.replace(EMBED_LINK, '')
		.replace(/\n{3,}/g, '\n\n')
		.trim();
}

function kindOf(key: string): ResultKind {
	if (/video/.test(key)) return 'video';
	if (/^web-website|^news-article/.test(key)) return 'web_page';
	if (/map/.test(key)) return 'map';
	if (/diagram|mermaid|chart|plot/.test(key)) return 'chart';
	if (/doc|text|mail/.test(key)) return 'text';
	return 'list';
}

const text = (v: unknown): string => (typeof v === 'string' ? v : '');

async function readResult(embedId: string): Promise<CardResult | null> {
	const embed = await resolveEmbed(embedId);
	if (!embed || embed.status !== 'finished') return null;
	const content = (await decodeToonContent(embed.content)) ?? {};
	const title = text(content.title) || text(content.filename) || text(content.prompt);
	const file = cardImageFile(content.files as StoredImageFiles | undefined);
	const aesKey = text(content.aes_key);
	const isPicture = /image/.test(embed.type) || text(content.app_id) === 'images';
	if (isPicture && file && aesKey) {
		const image = await fetchAndDecryptImage(
			text(content.s3_base_url),
			file.s3_key,
			aesKey,
			file.aes_nonce ?? text(content.aes_nonce),
			file,
			file.format
		);
		return { kind: 'image', embedId, title, image };
	}
	const code = text(content.code);
	if (code && text(content.language).toLowerCase() === 'html') {
		return { kind: 'web_page', embedId, title, html: code };
	}
	const key = resolveRegistryKey(embed.type, content) ?? embed.type;
	const video = (content.files as VideoFiles | undefined)?.original;
	const aesNonce = text(content.aes_nonce);
	if (/video/.test(key) && video?.s3_key && aesKey && hasMediaEncryptionMetadata(video, aesNonce)) {
		const source = { baseUrl: text(content.s3_base_url), file: video, aesKey, aesNonce };
		return { kind: 'video', embedId, title, video: source };
	}
	return { kind: kindOf(key), embedId, title };
}

export async function newestResult(messages: ThreadMessage[]): Promise<CardResult | null> {
	let other: CardResult | null = null;
	let looked = 0;
	for (let i = messages.length - 1; i >= 0; i--) {
		if (messages[i].role !== 'assistant' || messages[i].streaming) continue;
		for (const id of embedIdsOf(messages[i])) {
			if (looked++ >= MAX_EMBEDS) return other;
			const read = await readResult(id);
			if (!read) continue;
			const result = { ...read, details: wordsOf(messages[i].content) };
			if (VISUAL_KINDS.includes(result.kind)) return result;
			other ??= result;
		}
	}
	return other;
}
