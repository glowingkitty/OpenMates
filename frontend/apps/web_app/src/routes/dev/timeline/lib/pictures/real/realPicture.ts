/**
 * Turns one real embed into the address of its picture, for the cards of the timeline. Each kind
 * goes through the loader the current app already uses for it: stored pictures, video stills and
 * document pages are decrypted into the app's shared picture cache; pictures of web pages, linked
 * videos and maps come through the app's preview address; pages and diagrams the assistant wrote
 * are drawn on this device from their own source. No picture: undefined, never a stand-in.
 */
import {
	cardImageFile,
	type StoredImageFiles
} from '@openmates/ui/src/components/embeds/images/cardImageFile';
import {
	fetchAndDecryptImage,
	getCachedImageUrl,
	type createImageUrlOwner
} from '@openmates/ui/src/components/embeds/images/imageEmbedCrypto';
import {
	loadVideoThumbnail,
	videoThumbnailSourceOf
} from '@openmates/ui/src/components/embeds/videos/videoGenerateCard';
import { getMetadataUrl, MAX_WIDTH_PREVIEW_THUMBNAIL, proxyImage } from '@openmates/ui/src/utils/imageProxy';
import { firstPageKey, type OpenedEmbed } from '../../card/result';
import { nav } from '../../core/nav.svelte';

/** Keeps the shared cache's pictures alive for one card. */
export type PictureOwner = ReturnType<typeof createImageUrlOwner>;

export interface LoadedPicture {
	url: string;
	/** The address was made here for this card and has to be revoked by it. */
	own: boolean;
}

/** Width a written page is laid out for; the card's shape is 1.6 to 1. */
const PAGE = { width: 1024, height: 640 };
const RATIO = PAGE.width / PAGE.height;

const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const shared = (url: string | undefined): LoadedPicture | undefined => (url ? { url, own: false } : undefined);
const proxied = (url: string): LoadedPicture | undefined =>
	shared(proxyImage(url, MAX_WIDTH_PREVIEW_THUMBNAIL) || undefined);

async function decrypted(
	owner: PictureOwner,
	s3Key: string,
	fetchIt: () => Promise<Blob>
): Promise<LoadedPicture | undefined> {
	if (!getCachedImageUrl(s3Key)) await fetchIt();
	owner.retain(s3Key);
	return shared(getCachedImageUrl(s3Key));
}

const drawn = (svg: string): LoadedPicture => ({
	url: URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' })),
	own: true
});

/**
 * A page the assistant wrote, laid out from its own HTML and CSS. As a picture nothing in it can
 * run or load anything. Pages that build themselves with a script have no picture.
 */
function drawPage(html: string): LoadedPicture | undefined {
	const doc = new DOMParser().parseFromString(html, 'text/html');
	doc.querySelectorAll('script, noscript, iframe, object, embed, link, meta, base, template').forEach((el) => el.remove());
	if (!doc.body.textContent?.trim() && !doc.body.querySelector('svg, img')) return undefined;
	for (const el of doc.querySelectorAll('*')) {
		// Names HTML allows but a picture's stricter format does not.
		for (const { name } of [...el.attributes]) if (!/^[A-Za-z_][\w.-]*$/.test(name)) el.removeAttribute(name);
	}
	const base = doc.createElement('style');
	base.textContent = `html{background:#fff;color:#000}body{min-height:${PAGE.height}px;box-sizing:border-box}`;
	doc.head.prepend(base);
	// Control characters are not allowed in the picture's format either.
	// eslint-disable-next-line no-control-regex -- exactly these characters are taken out
	const page = new XMLSerializer().serializeToString(doc.documentElement).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
	const { width, height } = PAGE;
	return drawn(
		`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
			`<foreignObject width="${width}" height="${height}">${page}</foreignObject></svg>`
	);
}

let diagrams = 0;

/** A diagram, drawn like the app's own diagram preview and fitted whole into the card's shape. */
async function drawDiagram(content: Record<string, unknown>): Promise<LoadedPicture | undefined> {
	const [{ default: mermaid }, { normalizeMermaidContent, sanitizeMermaidSvg }] = await Promise.all([
		import('mermaid'),
		import('@openmates/ui/src/components/embeds/diagrams/mermaidDiagramContent')
	]);
	const source = normalizeMermaidContent(content).diagramCode.trim();
	if (!source) return undefined;
	mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: nav.dark ? 'dark' : 'default' });
	const { svg } = await mermaid.render(`tl-card-diagram-${++diagrams}`, source);
	const doc = new DOMParser().parseFromString(sanitizeMermaidSvg(svg), 'image/svg+xml');
	const root = doc.documentElement;
	const box = (root.getAttribute('viewBox') ?? '').split(/[\s,]+/).map(Number);
	if (doc.querySelector('parsererror') || box.length !== 4 || !box.every(Number.isFinite)) return undefined;
	const [x, y, w, h] = box;
	const width = Math.max(w, h * RATIO) * 1.08;
	const height = width / RATIO;
	root.setAttribute('viewBox', [x - (width - w) / 2, y - (height - h) / 2, width, height].join(' '));
	root.setAttribute('width', String(PAGE.width));
	root.setAttribute('height', String(PAGE.height));
	const surface = document.querySelector('.tl-root');
	if (surface) root.setAttribute('style', `background:${getComputedStyle(surface).getPropertyValue('--card')}`);
	return drawn(new XMLSerializer().serializeToString(doc));
}

/** Address of the picture a linked page names for itself, stored with the embed or asked for it. */
async function pagePicture(content: Record<string, unknown>): Promise<LoadedPicture | undefined> {
	const stored = text(content.thumbnail_original) || text(content.image) || text(content.preview_image_url);
	if (stored) return proxied(stored);
	const url = text(content.url);
	// Like the app's page preview: only pages saved without any details are looked up.
	if (!url || text(content.title) || text(content.description)) return undefined;
	const response = await fetch(getMetadataUrl(url));
	if (!response.ok) throw new Error(`Page details: ${response.status}`);
	return proxied(text(((await response.json()) as { image?: unknown }).image));
}

/** Undefined when this embed has no picture. Rejects when it has one that cannot be loaded. */
export async function loadPicture(embed: OpenedEmbed, owner: PictureOwner): Promise<LoadedPicture | undefined> {
	const { kind, key, content } = embed;
	const aesKey = text(content.aes_key);
	const nonce = text(content.aes_nonce);
	const page = firstPageKey(content);
	if (page && aesKey) return decrypted(owner, page, () => fetchAndDecryptImage('', page, aesKey, nonce));
	switch (kind) {
		case 'image': {
			const file = cardImageFile(content.files as StoredImageFiles | undefined);
			if (!file) return undefined;
			return decrypted(owner, file.s3_key, () =>
				fetchAndDecryptImage(text(content.s3_base_url), file.s3_key, aesKey, file.aes_nonce ?? nonce, file, file.format)
			);
		}
		case 'video': {
			const still = await loadVideoThumbnail(videoThumbnailSourceOf(content), owner);
			if (still) return still.startsWith('blob:') ? shared(still) : proxied(still);
			const id = text(content.video_id);
			// Like the app's video preview: this still exists for every linked video.
			const linked = id && `https://img.youtube.com/vi/${encodeURIComponent(id)}/hqdefault.jpg`;
			return proxied(text(content.thumbnail) || text(content.thumbnail_url) || linked);
		}
		case 'web_page':
			return text(content.code) ? drawPage(text(content.code)) : pagePicture(content);
		case 'map':
			return proxied(text(content.map_image_url));
		case 'chart':
			return /diagram|mermaid/.test(key) ? drawDiagram(content) : undefined;
		default:
			return undefined;
	}
}
