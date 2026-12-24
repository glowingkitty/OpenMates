/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers expose CommonJS exports. */
/**
 * Finished chats with one result of each kind that can give a timeline card its picture, and some
 * without any. Stored encrypted through the paired CLI (store-finished-chats.ts).
 *
 * What is real, per kind (the isolated stack has no way to outside sites):
 *  - image, document page: really uploaded, scanned, encrypted and kept in the run's own object
 *    storage; the page has to fetch and decrypt them.
 *  - chart: the diagram text itself is stored; the page has to draw it.
 *  - web page, video, picture search: stored in the product's own shape, but their preview address
 *    is a picture this web app serves itself, not one of an outside site. That the preview server
 *    fetches outside pictures is NOT covered.
 *  - map: the stored map picture is a small drawing made for this test, not a map of a map provider.
 *
 * A test that uses this belongs to the CI groups `uploads` and `ai_committed_fixtures`: the isolated
 * stack has no image safety provider, and only the second group brings the stack's own answer for
 * synthetic test images (backend/shared/testing/upload_safety_fixture.py). Without it the upload is
 * refused with 503, as it should be.
 */
import type { Page } from '@playwright/test';
import type { FinishedChat, StoredEmbed } from './store-finished-chats';

const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { storeFinishedChats } = require('./store-finished-chats');

export type PictureKind = 'image' | 'flower' | 'video' | 'web' | 'chart' | 'map' | 'document' | 'image_search' | 'none';
export interface PictureChat {
	kind: PictureKind;
	chatId: string;
	title: string;
	/** The result whose picture the card should show; empty for a chat without one. */
	embedId: string;
}

const WEB_APP = path.resolve(__dirname, '../..', '..');
const PHOTO = path.join(WEB_APP, 'tests/fixtures/golden_gate_bridge.jpg');
const PAGE_PICTURE = path.join(WEB_APP, 'static/store-examples/community-garden-budget-page-1.png');
const FLOWER = path.join(WEB_APP, 'static/store-examples/community-garden-sunflower.webp');
const MIME: Record<string, string> = { '.webp': 'image/webp', '.jpg': 'image/jpeg', '.png': 'image/png' };

interface Upload {
	content_hash?: string;
	s3_base_url: string;
	files: Record<string, { s3_key: string; encryption?: string }>;
	aes_key: string;
	aes_nonce: string;
	vault_wrapped_aes_key?: string;
}

/** Sends a file through the product's encrypted upload as the account signed in on `page`. */
async function upload(page: Page, file: string): Promise<Upload> {
	const origin = new URL(process.env.PLAYWRIGHT_TEST_BASE_URL || page.url()).origin;
	const response = await page.request.post(`${origin}/v1/upload/file`, {
		headers: { Origin: origin },
		multipart: { file: { name: path.basename(file), mimeType: MIME[path.extname(file)], buffer: fs.readFileSync(file) } },
		timeout: 120_000
	});
	if (!response.ok()) throw new Error(`Upload of ${path.basename(file)} failed: HTTP ${response.status()} ${(await response.text()).slice(0, 200)}`);
	const stored = (await response.json()) as Upload;
	if (!stored.aes_key || !stored.files?.full?.s3_key) throw new Error(`Upload answer lacks fields, has ${Object.keys(stored).join(', ')}`);
	return stored;
}

const FENCE = '```';
const block = (reference: Record<string, unknown>) => `${FENCE}json\n${JSON.stringify(reference)}\n${FENCE}`;
const answer = (embed: StoredEmbed, words: string) =>
	`${block({ type: embed.type, embed_id: embed.id, ...(embed.type === 'app_skill_use' ? { app_id: embed.appId, skill_id: embed.skillId } : {}) })}\n\n${words}`;

const DIAGRAM = `pie title Where the monthly budget goes
    "Rent" : 45
    "Food" : 25
    "Travel" : 18
    "Savings" : 12`;

const MAP_PICTURE = `data:image/svg+xml,${encodeURIComponent(
	`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360"><rect width="640" height="360" fill="#e8efe0"/>
<path d="M0 250C140 210 210 300 340 250S560 180 640 210V290C540 260 460 330 340 320S120 290 0 330Z" fill="#a9d3ee"/>
<path d="M0 90H640M150 0V360M430 0V360M0 180L640 60" stroke="#fff" stroke-width="16" fill="none"/>
<rect x="190" y="110" width="110" height="56" rx="6" fill="#cfe3b4"/><circle cx="430" cy="100" r="18" fill="#d8372f"/><circle cx="430" cy="100" r="7" fill="#fff"/></svg>`
)}`;

type Result = { embeds: StoredEmbed[]; words: string };
const one = (type: string, appId: string, skillId: string, content: Record<string, unknown>, words: string): Result => ({
	embeds: [{ id: randomUUID(), type, appId, skillId, content: { ...content, status: 'finished' } }],
	words
});

function results(photo: Upload, page: Upload, flower: Upload | null): Record<Exclude<PictureKind, 'none'>, () => Result> {
	const keys = (u: Upload) => ({ s3_base_url: u.s3_base_url, aes_key: u.aes_key, aes_nonce: u.aes_nonce });
	return {
		image: () =>
			one('image', 'images', 'upload', {
				type: 'image', app_id: 'images', skill_id: 'upload', filename: 'golden_gate_bridge.jpg',
				content_hash: photo.content_hash, files: photo.files, vault_wrapped_aes_key: photo.vault_wrapped_aes_key, ...keys(photo)
			}, 'The bridge in the evening light, seen from the south.'),
		flower: () => {
			if (!flower) throw new Error('The flower picture was not uploaded');
			return one('image', 'images', 'upload', {
				type: 'image', app_id: 'images', skill_id: 'upload', filename: 'sunflower.webp',
				content_hash: flower.content_hash, files: flower.files, vault_wrapped_aes_key: flower.vault_wrapped_aes_key, ...keys(flower)
			}, 'The sunflower is taller than the fence by now.');
		},
		video: () =>
			one('video', 'videos', 'video', {
				url: 'https://example.org/videos/morning-in-the-hills', video_id: null, title: 'Morning in the hills',
				description: 'A quiet walk at sunrise.', channel_name: 'Slow walks', thumbnail: '/store-examples/video-generate-1-poster.webp',
				duration_seconds: 312, duration_formatted: '5:12'
			}, 'This five minute film fits a calm start.'),
		web: () =>
			one('website', 'web', 'website', {
				url: 'https://example.org/community-garden', title: 'How to start a community garden',
				description: 'Soil, tools and neighbours: a guide for the first season.', site_name: 'Garden guide',
				image: '/store-examples/community-garden-sunflower.webp', favicon: '/favicon.png'
			}, 'The guide covers the first season step by step.'),
		chart: () =>
			one('mermaid', 'diagrams', 'mermaid', {
				type: 'mermaid', app_id: 'diagrams', skill_id: 'mermaid', title: 'Where the monthly budget goes', diagram_kind: 'pie',
				diagram_code: DIAGRAM, line_count: DIAGRAM.split('\n').length, version_number: 1
			}, 'Rent takes almost half of the budget.'),
		map: () =>
			one('location', 'maps', 'location', {
				type: 'location', name: 'Old harbour', address: 'Harbour street 4', location_type: 'precise_location', place_type: 'harbour',
				precise_lat: 53.5453, precise_lon: 9.9664, map_image_url: MAP_PICTURE
			}, 'The old harbour is ten minutes on foot from the station.'),
		document: () =>
			one('document', 'docs', 'document', {
				type: 'document', app_id: 'docs', skill_id: 'document', title: 'Community garden budget', filename: 'garden-budget.docx',
				html: '<h1>Community garden budget</h1><p>Soil, tools and water for the first season.</p>', word_count: 12, page_count: 1,
				screenshot_s3_keys: { '1': page.files.full.s3_key }, ...keys(page)
			}, 'The budget fits on one page.'),
		image_search: () => {
			const parentId = randomUUID();
			const found = ['/store-examples/travel-stays-1.webp', '/store-examples/travel-stays-2.webp'].map((picture, i) => ({
				id: randomUUID(), type: 'image_result', appId: 'images', skillId: 'search', parentId,
				content: {
					type: 'image_result', app_id: 'images', skill_id: 'search', embed_ref: `quiet-stay-${i + 1}-${parentId.slice(0, 6)}`,
					title: `Quiet place to stay ${i + 1}`, image_url: picture, thumbnail_url: picture,
					source_page_url: `https://example.org/stays/${i + 1}`, source: 'example.org', status: 'finished'
				}
			}));
			return {
				embeds: [
					{
						id: parentId, type: 'app_skill_use', appId: 'images', skillId: 'search',
						content: {
							app_id: 'images', skill_id: 'search', status: 'finished', query: 'quiet places to stay by the sea', provider: 'Example search',
							embed_ids: found.map((f) => f.id).join('|'), result_count: found.length
						}
					},
					...found
				],
				words: 'Both places are quiet and close to the water.'
			};
		}
	};
}

const TEXTS: Record<PictureKind, [title: string, question: string, icon: string]> = {
	image: ['Bridge at sunset', 'Show me the bridge at sunset', 'image'],
	flower: ['Sunflower by the fence', 'Show me the sunflower by the fence', 'image'],
	video: ['Film for a calm morning', 'Find me a calm film for the morning', 'video'],
	web: ['Start a community garden', 'How do I start a community garden?', 'globe'],
	chart: ['Where the budget goes', 'Draw a chart of my monthly budget', 'chart-pie'],
	map: ['Way to the old harbour', 'Where is the old harbour?', 'map'],
	document: ['Garden budget document', 'Write the garden budget as a document', 'file-text'],
	image_search: ['Quiet places by the sea', 'Find pictures of quiet places by the sea', 'search'],
	none: ['Good words for a thank you', 'How do I thank my neighbour?', 'heart']
};

export const PICTURE_KINDS: PictureKind[] = ['image', 'none', 'video', 'web', 'chart', 'map', 'none', 'document', 'image_search'];

/**
 * Stores one finished chat per entry of `options.kinds` (default: every kind, two without a
 * picture) and returns them in that order, oldest first. `options.at(i)` gives the time of chat `i`
 * in Unix seconds; by default they lie a minute apart and end now.
 */
export async function seedPictureChats(
	page: Page,
	options: { kinds?: PictureKind[]; at?: (index: number) => number } = {}
): Promise<PictureChat[]> {
	const kinds = options.kinds ?? PICTURE_KINDS;
	const now = Math.floor(Date.now() / 1000);
	const make = results(await upload(page, PHOTO), await upload(page, PAGE_PICTURE), kinds.includes('flower') ? await upload(page, FLOWER) : null);
	const chats: FinishedChat[] = [];
	const made: PictureChat[] = [];
	kinds.forEach((kind, i) => {
		const [title, question, icon] = TEXTS[kind];
		const result = kind === 'none' ? null : make[kind]();
		const id = randomUUID();
		chats.push({
			id, title, question, icon, category: 'general_knowledge',
			at: options.at?.(i) ?? now - 60 * (kinds.length - i),
			answer: result ? answer(result.embeds[0], result.words) : 'A short note in your own words is enough: say what helped you and why it mattered.',
			embeds: result?.embeds ?? []
		});
		made.push({ kind, chatId: id, title, embedId: result?.embeds[0].id ?? '' });
	});
	await storeFinishedChats(page, chats);
	return made;
}

const TABLE = `| Bed | Plant | Sow | Harvest | Water a week |
| --- | --- | --- | --- | --- |
| North | Peas | March | June | 12 l |
| North | Lettuce | April | June | 15 l |
| East | Carrots | April | August | 10 l |
| East | Beetroot | May | September | 11 l |
| South | Tomatoes | May | September | 25 l |
| South | Basil | May | August | 8 l |
| West | Pumpkin | May | October | 30 l |
| West | Beans | May | August | 14 l |`;
const CODE = `${FENCE}python
from dataclasses import dataclass

@dataclass
class Bed:
    name: str
    litres: float

def weekly_water(beds: list[Bed], rain_mm: float) -> dict[str, float]:
    """Litres every bed still needs after the rain of the week."""
    needed = {}
    for bed in beds:
        needed[bed.name] = max(0.0, bed.litres - rain_mm * 1.5)
    return needed

beds = [Bed("North", 27), Bed("East", 21), Bed("South", 33), Bed("West", 44)]
for name, litres in weekly_water(beds, rain_mm=6).items():
    print(f"{name}: {litres:.1f} l")
${FENCE}`;
const PLAN = `## The first season

Start small: **four beds** are enough for eight people, and every bed has one person who looks after it.

1. Test the soil in *February*, before anything is ordered.
2. Build the beds in the first dry week of March.
3. Sow the hardy plants first, the others after the last frost.

> A bed that is too wide is walked on. Keep it below 1.2 metres.

- Tools are shared and hang in the shed
- Water comes from the roof, the tap is only the reserve`;

/** One long chat as people have them: headings, lists, tables, code and several results, newest last. */
export async function seedLongChat(page: Page): Promise<PictureChat> {
	const make = results(await upload(page, PHOTO), await upload(page, PAGE_PICTURE), null);
	const [image, web, video, chart, map, document] = [make.image(), make.web(), make.video(), make.chart(), make.map(), make.document()];
	const said = (r: Result, more: string) => answer(r.embeds[0], `${r.words}\n\n${more}`);
	const id = randomUUID();
	const title = 'Garden for the whole street';
	await storeFinishedChats(page, [
		{
			id, title, question: 'How do we start a garden for the whole street?', icon: 'image', category: 'general_knowledge',
			at: Math.floor(Date.now() / 1000) - 30,
			between: [
				{ role: 'assistant', content: said(web, PLAN) },
				{ role: 'user', content: 'What do we sow, and when?' },
				{ role: 'assistant', content: said(chart, TABLE) },
				{ role: 'user', content: 'Can you work out the water for me?' },
				{ role: 'assistant', content: said(map, `${CODE}\n\nWith six millimetres of rain the west bed still needs the most.`) },
				{ role: 'user', content: 'Is there a film about it?' },
				{ role: 'assistant', content: said(video, PLAN) },
				{ role: 'user', content: 'Write the budget as a document.' },
				{ role: 'assistant', content: said(document, TABLE) },
				{ role: 'user', content: 'And the picture from the south again, please, with the plan and the numbers.' }
			],
			answer: said(image, `${PLAN}\n\n${TABLE}\n\n${CODE}`),
			embeds: [web, chart, map, video, document, image].flatMap((r) => r.embeds)
		}
	]);
	return { kind: 'image', chatId: id, title, embedId: image.embeds[0].id };
}
