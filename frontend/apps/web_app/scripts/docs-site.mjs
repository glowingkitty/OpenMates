/**
 * Builds the data of the online documentation: the map of the pages (docs/pages.yml with the title and
 * intro of each page), the parsed blocks of every page and the list of apps and skills. Called by
 * process-docs.js. Stops the build when a page breaks a rule of the format, links to a file that does not
 * exist or asks for an icon that the app does not have.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { buildApps } from './docs-apps.mjs';
import { buildModels, GROUPS } from './docs-models.mjs';
import { iconsOf, linkMaker, parsePage, readMap } from './docs-pages.mjs';

/** The commit the links to GitHub point at: fixed, so a link shows what the page was checked against. */
function commitOf(root) {
	const given = process.env.VERCEL_GIT_COMMIT_SHA || process.env.BUILD_COMMIT_SHA;
	if (given) return given;
	return fs.existsSync(path.join(root, '.git')) ? execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim() : 'main';
}

/** @returns {{ site: object, apps: object[], pages: Map<string, object> }} */
export function buildSite(root) {
	const docsRoot = path.join(root, 'docs');
	const commit = commitOf(root);
	const icons = new Set(fs.readdirSync(path.join(root, 'frontend/packages/ui/static/icons')).map((name) => name.replace(/\.svg$/, '')));
	const pages = new Map();
	const sections = readMap(docsRoot).map((section) => ({
		...section,
		pages: section.pages.map((entry) => {
			if (entry.href) return entry;
			const slug = `${section.id}/${entry.id}`;
			const page = parsePage(fs.readFileSync(path.join(docsRoot, `${slug}.md`), 'utf8'), { slug, link: linkMaker({ root, slug, commit }) });
			for (const icon of iconsOf(page)) if (!icons.has(icon)) throw new Error(`docs/${slug}.md asks for the icon "${icon}", which the app does not have`);
			pages.set(slug, page);
			return { ...entry, href: `/docs/${slug}`, title: page.title, intro: page.intro };
		})
	}));
	// README.md is the overview GitHub shows for the folder, written by docs-pictures.mjs.
	for (const section of sections) {
		const files = fs.readdirSync(path.join(docsRoot, section.id)).filter((name) => name.endsWith('.md') && name !== 'README.md').map((name) => name.slice(0, -3));
		const missing = files.filter((id) => !section.pages.some((page) => page.id === id));
		if (missing.length) throw new Error(`docs/pages.yml does not name ${section.id}/${missing.join(', ')}`);
	}
	return { site: { commit, sections }, apps: buildApps(root), models: { groups: GROUPS.map(({ level, title, line }) => ({ level, title, line })), list: buildModels(root) }, pages };
}

/** One short list of all pages for programs that read the documentation: /docs/index.md. */
export function indexMarkdown(site) {
	const lines = ['# OpenMates documentation', '', 'Every page also exists as plain Markdown: add `.md` to its address.'];
	for (const section of site.sections) {
		lines.push('', `## ${section.title}`, '', section.intro, '');
		for (const page of section.pages) lines.push(`- [${page.title ?? page.menu}](https://app.openmates.org${page.href}${page.title ? '.md' : ''})${page.intro ? `: ${page.intro}` : ''}`);
	}
	return `${lines.join('\n')}\n`;
}
