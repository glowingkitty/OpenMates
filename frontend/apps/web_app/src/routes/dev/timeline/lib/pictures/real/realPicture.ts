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
import { EMBROIDERY_FABRIC_COLOUR } from '@openmates/ui/src/components/embeds/design/embroideryDesign';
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
import { STITCHES } from '../made';
import { appScreenshot } from './appScreenshot';
import { measure, type Measured } from './pageReach';

/** Keeps the shared cache's pictures alive for one card. */
export type PictureOwner = ReturnType<typeof createImageUrlOwner>;

export interface LoadedPicture {
	url: string;
	/** The address was made here for this card and has to be revoked by it. */
	own: boolean;
}

/** Width a written page is laid out for; the card's shape is 1.6 to 1. */
const PAGE = { width: 1024, height: 640 };
/** Widths a page is laid out for one after the other, until what it shows fills the card. */
const PAGE_WIDTHS = [PAGE.width, 768, 576, 432, 324];
/** How far down the card a page has to reach to be its picture. */
const FILLS = 0.75;
/** Width of the small drawing a page is measured on; it is a quarter wider than the page. */
const MEASURED = 640;
const WIDER = 1.25;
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

/** What a page shows when it is drawn `WIDER` than it is laid out for; undefined when the browser cannot draw it. */
async function measured(svg: string): Promise<Measured | undefined> {
	const image = new Image();
	image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
	if (!(await image.decode().then(() => true, () => false))) return undefined;
	const canvas = document.createElement('canvas');
	canvas.width = MEASURED;
	canvas.height = Math.round((MEASURED / WIDER) / RATIO);
	const context = canvas.getContext('2d');
	if (!context) return undefined;
	context.fillStyle = '#fff';
	context.fillRect(0, 0, canvas.width, canvas.height);
	context.drawImage(image, 0, 0, canvas.width, canvas.height);
	let dots: Uint8ClampedArray;
	try {
		dots = context.getImageData(0, 0, canvas.width, canvas.height).data;
	} catch (error) {
		// A browser that does not let a drawn page be read shows it as it is.
		if (error instanceof DOMException && error.name === 'SecurityError') return { reach: 1, content: 1, tooWide: false };
		throw error;
	}
	return measure(dots, canvas.width, canvas.height, Math.round(MEASURED / WIDER));
}

/**
 * A page the assistant wrote, laid out from its own HTML and CSS. As a picture nothing in it can
 * run or load anything. A page that is low for its width is laid out narrower, so that it fills the
 * card. A coloured page whose words never do is drawn at its full width. Pages that show nothing
 * further down, or that build themselves with a script, have no picture.
 */
async function drawPage(html: string): Promise<LoadedPicture | undefined> {
	const doc = new DOMParser().parseFromString(html, 'text/html');
	doc.querySelectorAll('script, noscript, iframe, object, embed, link, meta, base, template').forEach((el) => el.remove());
	if (!doc.body.textContent?.trim() && !doc.body.querySelector('svg, img')) return undefined;
	for (const el of doc.querySelectorAll('*')) {
		// Names HTML allows but a picture's stricter format does not.
		for (const { name } of [...el.attributes]) if (!/^[A-Za-z_][\w.-]*$/.test(name)) el.removeAttribute(name);
	}
	const base = doc.createElement('style');
	doc.head.prepend(base);
	let ground: string | undefined;
	for (const width of PAGE_WIDTHS) {
		const height = width / RATIO;
		base.textContent = `html{background:#fff;color:#000}body{min-height:${height}px;box-sizing:border-box}`;
		// Control characters are not allowed in the picture's format either.
		// eslint-disable-next-line no-control-regex -- exactly these characters are taken out
		const page = new XMLSerializer().serializeToString(doc.documentElement).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
		const picture = (wider: number, over = ''): string =>
			`<svg xmlns="http://www.w3.org/2000/svg" width="${PAGE.width * wider}" height="${PAGE.height}" viewBox="0 0 ${width * wider} ${height}">` +
			`<rect width="100%" height="100%" fill="#fff"/>` +
			`<foreignObject width="${width}" height="${height}"${wider > 1 ? ' style="overflow:visible"' : ''}>${page}</foreignObject>${over}</svg>`;
		const seen = await measured(picture(WIDER));
		if (!seen) return undefined;
		// Laid out narrower, something would be cut off at the side.
		if (width < PAGE.width && seen.tooWide) break;
		if (seen.reach < FILLS) continue;
		if (seen.content < FILLS) {
			ground ??= picture(1);
			continue;
		}
		const from = height * seen.reach - 1;
		const rest = seen.colour && `<rect y="${from}" width="${width}" height="${height - from}" fill="${seen.colour}"/>`;
		return drawn(picture(1, rest));
	}
	return ground ? drawn(ground) : undefined;
}

let diagrams = 0;

/** A diagram, drawn like the app's own diagram preview and fitted whole into the card's shape. Like every drawn picture it stays light in the dark look, on its own white ground. */
async function drawDiagram(content: Record<string, unknown>): Promise<LoadedPicture | undefined> {
	const [{ default: mermaid }, { normalizeMermaidContent, sanitizeMermaidSvg }] = await Promise.all([
		import('mermaid'),
		import('@openmates/ui/src/components/embeds/diagrams/mermaidDiagramContent')
	]);
	const source = normalizeMermaidContent(content).diagramCode.trim();
	if (!source) return undefined;
	mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'default' });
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
	root.setAttribute('style', 'background:#fff');
	return drawn(new XMLSerializer().serializeToString(doc));
}

const dataUrl = (blob: Blob): Promise<string> =>
	new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result));
		reader.onerror = () => reject(reader.error ?? new Error('The picture could not be read'));
		reader.readAsDataURL(blob);
	});

/** A stitch pattern, whole and in the middle of its fabric: a card cuts nothing of it off. */
async function drawStitches(fetchIt: () => Promise<Blob>): Promise<LoadedPicture> {
	const { width, height } = PAGE;
	const edge = height * 0.05;
	return drawn(
		`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
			`<rect width="100%" height="100%" fill="${EMBROIDERY_FABRIC_COLOUR}"/>` +
			`<image x="${edge}" y="${edge}" width="${width - 2 * edge}" height="${height - 2 * edge}" href="${await dataUrl(await fetchIt())}"/></svg>`
	);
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
	const stored = cardImageFile(content.files as StoredImageFiles | undefined);
	const fetchStored = (): Promise<Blob> =>
		stored
			? fetchAndDecryptImage(text(content.s3_base_url), stored.s3_key, aesKey, stored.aes_nonce ?? nonce, stored, stored.format)
			: Promise.reject(new Error('No picture is stored'));
	switch (kind) {
		case 'image':
			return stored && decrypted(owner, stored.s3_key, fetchStored);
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
		case 'app': {
			const shot = appScreenshot(content);
			if (!shot) return undefined;
			return decrypted(owner, shot.s3Key, () => fetchAndDecryptImage(shot.baseUrl, shot.s3Key, shot.aesKey, shot.nonce, shot.file));
		}
		case 'map':
			return proxied(text(content.map_image_url));
		case 'chart':
			if (key === STITCHES) return stored && drawStitches(fetchStored);
			return /diagram|mermaid/.test(key) ? drawDiagram(content) : undefined;
		default:
			return undefined;
	}
}
