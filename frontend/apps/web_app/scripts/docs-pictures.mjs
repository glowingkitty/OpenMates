/**
 * Photographs the pictures of the documentation for GitHub, where no Svelte runs, and writes the rows of
 * pictures in README.md, the overviews docs/<section>/README.md and the picture on top of each page.
 *   node scripts/docs-pictures.mjs --shoot http://127.0.0.1:4173   new pictures from a running web app, then the text
 *   node scripts/docs-pictures.mjs                                only the text
 *   node scripts/docs-pictures.mjs --check                        fails when text or pictures are behind the pages
 * README.md names the large pictures, <!-- picture: open | what it shows -->, and the pages: <!-- pictures: use calling projects --> … <!-- /pictures -->
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readMap, withoutPicture } from './docs-pages.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const TILES = path.join(ROOT, 'docs/images/pages');
const SITE = 'https://app.openmates.org';
const ABOUT = { use: 'about using OpenMates', how: 'about how it works', dev: 'for developers', own: 'about your own server' };
const LARGE = ['answers', 'open', 'privacy', 'architecture'];

const sections = readMap(path.join(ROOT, 'docs'));
const file = (section, page, theme) => `${section}-${page}-${theme}.webp`;
const exists = (section, page) => page.href || fs.existsSync(path.join(ROOT, 'docs', section, `${page.id}.md`));

function tile(section, id, up) {
	const page = sections.find((entry) => entry.id === section)?.pages.find((entry) => entry.id === id);
	if (!page) throw new Error(`docs/pages.yml has no page ${section}/${id}`);
	if (!exists(section, page)) return '';
	const href = page.href ? `${SITE}${page.href}` : `${up}docs/${section}/${id}.md`;
	const image = (theme) => `${up}docs/images/pages/${file(section, id, theme)}`;
	return `<a href="${href}"><picture><source media="(prefers-color-scheme: dark)" srcset="${image('dark')}"><img width="164" alt="${page.menu}" src="${image('light')}"></picture></a>`;
}
/** The page with its own picture below the title. */
function pageText(section, page) {
	const image = (theme) => `../images/pages/${file(section, page.id, theme)}`;
	const picture = `<picture><source media="(prefers-color-scheme: dark)" srcset="${image('dark')}"><img width="164" alt="${page.menu}" src="${image('light')}"></picture>`;
	return withoutPicture(fs.readFileSync(path.join(ROOT, 'docs', section, `${page.id}.md`), 'utf8')).replace(/^(# .+\n\n)/, (title) => `${title}${picture}\n\n`);
}
const row = (section, ids, up) => `<p align="center">\n${ids.map((id) => tile(section, id, up)).filter(Boolean).join('\n')}\n</p>`;

const large = (_, name, words) => {
	const image = (theme) => `./docs/images/readme/${name}-${theme}.webp`;
	return `<!-- picture: ${name} | ${words} -->\n<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="${image('dark')}"><img width="900" alt="${words}" src="${image('light')}"></picture></p>\n<!-- /picture -->`;
};

function readme(text) {
	return text.replace(/<!-- picture: (\w+) \| (.+?) -->[\s\S]*?<!-- \/picture -->/g, large).replace(/<!-- pictures: (\w+) ([\w ]+?) -->[\s\S]*?<!-- \/pictures -->/g, (_, section, ids) => {
		const all = sections.find((entry) => entry.id === section).pages.filter((page) => exists(section, page)).length;
		const chosen = ids.split(' ');
		const more = all > chosen.length ? `\n<p align="center"><a href="./docs/${section}/README.md">All ${all} pages ${ABOUT[section]}</a></p>\n` : '';
		return `<!-- pictures: ${section} ${ids} -->\n${row(section, chosen, './')}\n${more}<!-- /pictures -->`;
	});
}
const overview = (section) =>
	`# ${section.title}\n\n${section.intro}\n\n${row(section.id, section.pages.map((page) => page.id), '../../')}\n\nThe same pages online: ${SITE}/docs/${section.id}\n\n<!-- Written by frontend/apps/web_app/scripts/docs-pictures.mjs -->\n`;

async function shoot(base) {
	const { chromium } = await import('@playwright/test');
	// The windows below are taller than their pages: nothing is scrolled, so nothing is cut at an edge.
	const browser = await chromium.launch();
	fs.mkdirSync(TILES, { recursive: true });
	/** Asks the browser which fonts it really drew the letters with: a loaded font is not always a used one. */
	const drawnInOurFont = async (page, locator) => {
		const client = await page.context().newCDPSession(page);
		await client.send('DOM.enable');
		await client.send('CSS.enable');
		await locator.evaluate((node) => node.setAttribute('data-now', ''));
		let names = [];
		for (let round = 0; round < 40; round++) {
			const { root } = await client.send('DOM.getDocument', { depth: 0 });
			const { nodeIds } = await client.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: '[data-now], [data-now] *' });
			const used = await Promise.all(nodeIds.map((nodeId) => client.send('CSS.getPlatformFontsForNode', { nodeId })));
			names = [...new Set(used.flatMap((entry) => entry.fonts.map((font) => font.familyName)))];
			if (!names.some((name) => /Serif|Times|DejaVu Sans$/.test(name))) break;
			await page.waitForTimeout(500);
		}
		const state = await locator.evaluate((node) => {
			node.removeAttribute('data-now');
			const lexend = [...document.fonts].filter((face) => face.family.includes('Lexend')).map((face) => face.status);
			return `${getComputedStyle(node).fontFamily} | ${getComputedStyle(document.documentElement).getPropertyValue('--font-primary')} | ${lexend.join(' ')}`;
		});
		await client.detach();
		if (names.some((name) => /Serif|Times|DejaVu Sans$/.test(name))) throw new Error(`drawn with ${names.join(', ')}: ${state}`);
	};
	const save = async (page, locator, target) => {
		await drawnInOurFont(page, locator);
		const png = (await locator.screenshot({ omitBackground: true, animations: 'disabled' })).toString('base64');
		const webp = await page.evaluate(async (data) => {
			const image = new Image();
			image.src = `data:image/png;base64,${data}`;
			await image.decode();
			const canvas = document.createElement('canvas');
			canvas.width = image.width;
			canvas.height = image.height;
			canvas.getContext('2d').drawImage(image, 0, 0);
			return canvas.toDataURL('image/webp', 0.9).split(',')[1];
		}, png);
		fs.writeFileSync(target, Buffer.from(webp, 'base64'));
	};
	const open = async (page, address, theme, ready) => {
		await page.goto(`${base}${address}`, { waitUntil: 'domcontentloaded' });
		await page.locator(ready).first().waitFor({ timeout: 90_000 });
		// Without this the ground behind the rounded corners would be photographed too.
		await page.addStyleTag({ content: 'html, body, body *:has(.docs), .docs.frame { background: transparent !important }' });
		// The app sets its own theme while it starts, so ours comes last and has to stay.
		await page.waitForTimeout(1500);
		await page.evaluate((name) => document.documentElement.setAttribute('data-theme', name), theme);
		await page.waitForTimeout(600);
		const shown = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
		if (shown !== theme) throw new Error(`${address} is ${shown} instead of ${theme}`);
	};
	for (const theme of ['light', 'dark']) {
		const phone = await browser.newPage({ colorScheme: theme, viewport: { width: 390, height: 3000 }, deviceScaleFactor: 2.5 });
		for (const section of sections) {
			await open(phone, `/docs/${section.id}`, theme, '[data-testid=docs-tile]');
			for (const page of section.pages) await save(phone, phone.locator(`[data-page="${section.id}/${page.id}"]`), path.join(TILES, file(section.id, page.id, theme)));
		}
		const wide = await browser.newPage({ colorScheme: theme, viewport: { width: 1100, height: 5600 }, deviceScaleFactor: 2 });
		await open(wide, '/dev/docs-pictures', theme, '[data-picture]');
		for (const name of LARGE) await save(wide, wide.locator(`[data-picture="${name}"]`), path.join(ROOT, 'docs/images/readme', `${name}-${theme}.webp`));
	}
	const wide = await browser.newPage({ viewport: { width: 1100, height: 5600 }, deviceScaleFactor: 2 });
	for (const lang of ['en', 'de']) {
		await open(wide, `/dev/docs-pictures?lang=${lang}`, 'light', '[data-picture]');
		for (const picture of await wide.locator('[data-picture^="price-"], [data-picture^="site-"]').all()) await save(wide, picture, path.join(ROOT, 'frontend/apps/website/static/site', `${await picture.getAttribute('data-picture')}-${lang}.webp`));
	}
	await browser.close();
}

const at = process.argv.indexOf('--shoot');
if (at > 0) {
	fs.mkdirSync(path.join(ROOT, 'docs/images/readme'), { recursive: true });
	await shoot(process.argv[at + 1]);
}
const behind = [];
const put = (name, next) => {
	const target = path.join(ROOT, name);
	if (fs.existsSync(target) && fs.readFileSync(target, 'utf8') === next) return;
	behind.push(name);
	if (!process.argv.includes('--check')) fs.writeFileSync(target, next);
};
put('README.md', readme(fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8')));
for (const section of sections) {
	put(`docs/${section.id}/README.md`, overview(section));
	for (const page of section.pages) if (!page.href) put(`docs/${section.id}/${page.id}.md`, pageText(section.id, page));
}
for (const section of sections) for (const page of section.pages) for (const theme of ['light', 'dark']) if (!fs.existsSync(path.join(TILES, file(section.id, page.id, theme)))) behind.push(`docs/images/pages/${file(section.id, page.id, theme)} is missing`);
console.log(behind.length ? `Changed: ${behind.join(', ')}` : 'The pictures on GitHub are up to date');
if (behind.length && process.argv.includes('--check')) process.exit(1);
