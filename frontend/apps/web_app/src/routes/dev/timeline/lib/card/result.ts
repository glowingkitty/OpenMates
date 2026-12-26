/**
 * The newest result of a chat, found in its real answers on this device. Walks the assistant
 * messages from the newest back and resolves their embeds through the existing embed store. The
 * newest answer that has a result decides; in it what it made goes first (pictures/made.ts), then a
 * picture, page, video, map or chart, then any other embed. Without any embed there is no result
 * and the card shows the answer's words instead.
 * Pictures and videos are decrypted by the existing media loaders; everything else is drawn by the
 * existing embed preview, so nothing about the content is re-implemented or made up here.
 * The search itself (`embedsNewestFirst`, `isVisual`) also finds the picture of a card on the
 * timeline (data/cardPictures.svelte.ts), so both always look at the same results.
 */
import { embedStore } from '@repo/ui';
import { cardImageFile, type StoredImageFiles } from '@openmates/ui/src/components/embeds/images/cardImageFile';
import type { AIDetectionMetadata } from '@openmates/ui/src/components/embeds/images/imageAuthenticity';
import { fetchAndDecryptImage } from '@openmates/ui/src/components/embeds/images/imageEmbedCrypto';
import { generatedMediaChildIds, isGeneratedMediaSkill } from '@openmates/ui/src/components/embeds/generatedMediaGroup';
import type { VideoFiles, VideoFileVariant } from '@openmates/ui/src/components/embeds/videos/videoGenerateCard';
import { resolveRegistryKey } from '@openmates/ui/src/services/embedFullscreenResolver';
import {
	decodeToonContent,
	extractEmbedReferences,
	resolveEmbed,
	resolveEmbedForOpen,
	type EmbedData
} from '@openmates/ui/src/services/embedResolver';
import { svgImageSource } from '@openmates/ui/src/utils/svgImage';
import { hasMediaEncryptionMetadata } from '@openmates/ui/src/services/encryption/mediaEncryption';
import { stripVoiceDeliveryCues } from '@openmates/ui/src/message_parsing/voiceDeliveryCues';
import type { ThreadMessage } from '../chat/thread.svelte';
import { VISUAL_KINDS, type ResultKind } from '../core/types';
import { APP, isMade, madeFirst, STITCHES } from '../pictures/made';
import { isRecord } from '../pictures/results/draw';
import { appScreenshot } from '../pictures/real/appScreenshot';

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
	/** The same picture in its full size, loaded only when it is opened. */
	full?: () => Promise<Blob>;
	/** What the check of an uploaded picture said about where it comes from. */
	origin?: AIDetectionMetadata;
	video?: VideoSource;
	/** Source of a small page or app, run in the existing sandboxed frame. */
	html?: string;
	/** The answer that carries the result. */
	answerId?: string;
}

/** Older answers are not searched further back than this many embeds. */
const MAX_EMBEDS = 24;
const INLINE_REF = /\]\(embed:([^)\s]+)\)/g;

/** What the search needs of a message. */
export type AnswerMessage = Pick<ThreadMessage, 'role' | 'content' | 'streaming'>;

/** A finished embed of an answer, decoded; nothing of it is loaded yet. */
export interface OpenedEmbed {
	embedId: string;
	/** Name of the embed in the app's registry. */
	key: string;
	kind: ResultKind;
	title: string;
	content: Record<string, unknown>;
}

/** Reads one embed; null when it is not readable on this device (yet). */
export type EmbedReader = (embedId: string) => Promise<EmbedData | null>;

/** What a message names, in the order in which its result is looked for. */
export function embedIdsOf(message: Pick<AnswerMessage, 'content'>): string[] {
	const ids = extractEmbedReferences(message.content).map((r) => r.embed_id);
	for (const m of message.content.matchAll(INLINE_REF)) {
		const id = embedStore.resolveByRef(decodeURIComponent(m[1]));
		if (id) ids.push(id);
	}
	return [...new Set(ids)].reverse();
}

const JSON_BLOCK = /```json\n[\s\S]*?\n```/g;
const EMBED_LINK = /!?\[[^\]]*\]\(embed:[^)\s]+\)/g;

/**
 * The answer's own words: blocks that really are embed references are taken out, and the marks that
 * tell the voice how to say an answer of a call (`<!-- voice:thoughtful -->`).
 */
export function wordsOf(markdown: string): string {
	return stripVoiceDeliveryCues(markdown)
		.replace(JSON_BLOCK, (block) => (extractEmbedReferences(block).length > 0 ? '' : block))
		.replace(EMBED_LINK, '')
		.replace(/\n{3,}/g, '\n\n')
		.trim();
}

function kindOf(key: string): ResultKind {
	if (key === APP) return 'app';
	if (/video/.test(key)) return 'video';
	if (/^web-website|^news-article/.test(key)) return 'web_page';
	if (/map/.test(key)) return 'map';
	if (/diagram|mermaid|chart|plot/.test(key)) return 'chart';
	if (/doc|text|mail/.test(key)) return 'text';
	return 'list';
}

const text = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Page 1 of a document whose pages were stored as pictures. */
export function firstPageKey(content: Record<string, unknown>): string {
	return text((content.screenshot_s3_keys as Record<string, unknown> | undefined)?.['1']);
}

/** The embed shows something to look at, not only words or a list. */
export const isVisual = (e: OpenedEmbed): boolean =>
	VISUAL_KINDS.includes(e.kind) || !!firstPageKey(e.content);

export async function openEmbed(embedId: string, read: EmbedReader): Promise<OpenedEmbed | null> {
	const embed = await read(embedId);
	if (!embed || embed.status !== 'finished') return null;
	const content = (await decodeToonContent(embed.content)) ?? {};
	const key = resolveRegistryKey(embed.type, content) ?? embed.type;
	const title = text(content.title) || (key === APP && text(content.name)) || text(content.filename) || text(content.prompt);
	const isPicture = /image/.test(embed.type) || text(content.app_id) === 'images';
	let kind = kindOf(key);
	if (isPicture && cardImageFile(content.files as StoredImageFiles | undefined) && text(content.aes_key)) kind = 'image';
	// Its picture is on the card; opened it stays the pattern with its sizes, threads and files.
	else if (key === STITCHES && cardImageFile(content.files as StoredImageFiles | undefined) && text(content.aes_key)) kind = 'chart';
	else if (text(content.code) && text(content.language).toLowerCase() === 'html') kind = 'web_page';
	return { embedId, key, kind, title, content };
}

/**
 * The finished embeds of the answers, newest first. A made picture or video can hang below the
 * embed of its request; then the made ones come first. Stops after `MAX_EMBEDS`.
 */
export async function* embedsNewestFirst<M extends AnswerMessage>(
	messages: M[],
	read: EmbedReader
): AsyncGenerator<{ embed: OpenedEmbed; message: M }> {
	let looked = 0;
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i];
		if (message.role !== 'assistant' || message.streaming) continue;
		for (const id of embedIdsOf(message)) {
			if (looked++ >= MAX_EMBEDS) return;
			const embed = await openEmbed(id, read);
			if (!embed) continue;
			if (isGeneratedMediaSkill(embed.content.app_id, embed.content.skill_id)) {
				for (const childId of generatedMediaChildIds(embed.content)) {
					if (looked++ >= MAX_EMBEDS) return;
					const child = await openEmbed(childId, read);
					if (child) yield { embed: child, message };
				}
			}
			yield { embed, message };
		}
	}
}

/** The results of each answer, newest answer first; answers without any are left out. Stops after `MAX_EMBEDS`. */
export async function* answersNewestFirst<M extends AnswerMessage>(
	messages: M[],
	read: EmbedReader
): AsyncGenerator<{ message: M; embeds: OpenedEmbed[] }> {
	let looked = 0;
	for (let i = messages.length - 1; i >= 0 && looked < MAX_EMBEDS; i--) {
		const embeds: OpenedEmbed[] = [];
		for await (const { embed } of embedsNewestFirst([messages[i]], read)) embeds.push(embed);
		looked += embeds.length;
		if (embeds.length > 0) yield { message: messages[i], embeds };
	}
}

/** What stands for an answer; undefined when it only read or did something. */
export function resultOf(embeds: OpenedEmbed[]): OpenedEmbed | undefined {
	const [first] = madeFirst(embeds);
	if (first && isMade(first)) return first;
	return embeds.find(isVisual) ?? embeds.find((embed) => !isRecord(embed.key));
}

/** Loads what the opened card needs to show the embed large. */
async function loadResult(embed: OpenedEmbed): Promise<CardResult> {
	const { embedId, title, kind, key, content } = embed;
	const aesKey = text(content.aes_key);
	const aesNonce = text(content.aes_nonce);
	const file = cardImageFile(content.files as StoredImageFiles | undefined);
	if (kind === 'image' && file) {
		const image = await fetchAndDecryptImage(
			text(content.s3_base_url),
			file.s3_key,
			aesKey,
			file.aes_nonce ?? aesNonce,
			file,
			file.format
		);
		const files = content.files as StoredImageFiles;
		const large = files.full?.s3_key ? files.full : files.original?.format === 'svg' ? files.original : undefined;
		const full =
			large && large.s3_key !== file.s3_key
				? () => fetchAndDecryptImage(text(content.s3_base_url), large.s3_key, aesKey, large.aes_nonce ?? aesNonce, large, large.format)
				: undefined;
		const checked = content.ai_detection;
		return { kind, embedId, title, image, full, ...(checked && typeof checked === 'object' ? { origin: checked as AIDetectionMetadata } : {}) };
	}
	const shot = kind === 'app' ? appScreenshot(content) : undefined;
	if (shot) {
		const image = await fetchAndDecryptImage(shot.baseUrl, shot.s3Key, shot.aesKey, shot.nonce, shot.file);
		return { kind, embedId, title, image };
	}
	if (kind === 'web_page' && text(content.language).toLowerCase() === 'html') {
		return { kind, embedId, title, html: text(content.code) };
	}
	const video = (content.files as VideoFiles | undefined)?.original;
	if (/video/.test(key) && video?.s3_key && aesKey && hasMediaEncryptionMetadata(video, aesNonce)) {
		const source = { baseUrl: text(content.s3_base_url), file: video, aesKey, aesNonce };
		return { kind: 'video', embedId, title, video: source };
	}
	return { kind, embedId, title };
}

/** One picture of a message; null while it is not readable on this device or when it is no picture. */
export async function pictureOfEmbed(embedId: string, chatId?: string): Promise<CardResult | null> {
	// A drawing that stands in the message itself is no embed; its address says it all.
	if (embedId.startsWith(DRAWING)) return drawing(embedId, '', embedId);
	// Asked from the server for its chat where this device lacks it; without an answer its place would stay empty.
	const embed = await openEmbed(embedId, (id) => resolveEmbedForOpen(id, { chatId }));
	if (embed?.kind === 'image') return loadResult(embed);
	const address = embed && svgImageSource(text(embed.content.code));
	return address ? drawing(embedId, embed.title, address) : null;
}

const DRAWING = 'data:image/svg+xml;charset=utf-8,';
/** Only ever drawn as an image, where nothing in it can run. */
const drawing = (embedId: string, title: string, address: string): CardResult => ({
	kind: 'image',
	embedId,
	title,
	image: new Blob([decodeURIComponent(address.slice(DRAWING.length))], { type: 'image/svg+xml' })
});

/** Which embed is the result, known before its picture or video is loaded. */
export type FoundResult = Pick<CardResult, 'kind' | 'embedId' | 'answerId'>;

/** `onFound` tells which embed it is (null: there is none) as soon as that is clear. */
export async function newestResult(
	messages: ThreadMessage[],
	onFound: (found: FoundResult | null) => void
): Promise<CardResult | null> {
	for await (const { message, embeds } of answersNewestFirst(messages, (id) => resolveEmbed(id))) {
		const embed = resultOf(embeds);
		if (!embed) continue;
		onFound({ kind: embed.kind, embedId: embed.embedId, answerId: message.id });
		return { ...(await loadResult(embed)), answerId: message.id };
	}
	onFound(null);
	return null;
}

/** Address of the web page an embed shows; undefined for everything else. */
export async function pageOf(embedId: string): Promise<unknown> {
	const embed = await openEmbed(embedId, (id) => resolveEmbed(id));
	return embed?.content.source_page_url || embed?.content.url;
}
