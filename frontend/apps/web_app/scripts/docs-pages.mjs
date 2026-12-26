/**
 * Turns the Markdown of one online documentation page into blocks that the docs route draws with
 * components. The Markdown stays plain: on GitHub it reads as it is. Rules of the format:
 * docs/contributing/guides/online-docs.md. A page that breaks a rule stops the build with its name.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';

export const REPOSITORY = 'https://github.com/glowingkitty/OpenMates';
const APP_DOCS = 'https://app.openmates.org/docs/';
/** The picture below the title, for GitHub only: online the page draws its own. */
export const withoutPicture = (markdown) => markdown.replace(/^<picture>.*<\/picture>\n\n/m, '');
const NOTE = /^> \*\*Note:\*\* /;
const SHELL_LINE = /^(npm|pip|curl|openmates|cargo) /;

const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const anchor = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export function readMap(docsRoot) {
	return parse(fs.readFileSync(path.join(docsRoot, 'pages.yml'), 'utf8')).sections;
}

/** `text <!-- icon second show:name -->` -> the text and what its comment says. */
function hints(line) {
	const found = line.match(/\s*<!--\s*([^>]*?)\s*-->\s*$/);
	const words = found ? found[1].split(/\s+/) : [];
	const show = words.find((word) => word.startsWith('show:'))?.slice(5);
	const [icon, end] = words.filter((word) => !word.startsWith('show:'));
	return { text: found ? line.slice(0, found.index).trimEnd() : line, icon, end, show };
}

/** Builds the address of a link written in a page: another page, or a file on GitHub at one commit. */
export function linkMaker({ root, slug, commit }) {
	return (target) => {
		if (target.startsWith(APP_DOCS)) return target.slice(APP_DOCS.length - '/docs/'.length);
		if (/^(https?:|mailto:|\/|#)/.test(target)) return target;
		const [file, hash] = target.split('#');
		const full = path.normalize(path.join('docs', path.dirname(slug), file));
		const absolute = path.join(root, full);
		// The image of the web app is built from a part of the repository: it cannot check the links.
		const whole = fs.existsSync(path.join(root, 'specifications'));
		if (whole && !fs.existsSync(absolute)) throw new Error(`docs/${slug}.md links to ${full}, which does not exist`);
		const page = full.match(/^docs\/((?:use|how|dev|own)\/[\w-]+)\.md$/);
		const suffix = hash ? `#${hash}` : '';
		if (page) return `/docs/${page[1]}${suffix}`;
		return `${REPOSITORY}/${path.extname(full) ? 'blob' : 'tree'}/${commit}/${full}${suffix}`;
	};
}

/** Bold, code and links; everything else is plain text. */
function inline(text, link) {
	return escape(text)
		.replace(/`([^`]+)`/g, '<code>$1</code>')
		.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
		.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, words, target) => {
			const href = link(target);
			return `<a href="${escape(href)}"${href.startsWith('http') ? ' target="_blank" rel="noopener"' : ''}>${words}</a>`;
		});
}

function row(line, link) {
	const { text, icon, end, show } = hints(line);
	const at = text.lastIndexOf('| ');
	const body = at >= 0 ? text.slice(0, at).trim() : text;
	const value = at >= 0 ? text.slice(at + 2).trim() : undefined;
	const parts = body.match(/^\*\*(.+?)\*\*\s*(.*)$/);
	if (!parts) throw new Error(`a row or step starts with bold words: "${line}"`);
	const titleLink = parts[1].match(/^\[(.+)\]\((.+)\)$/);
	return {
		title: titleLink ? titleLink[1] : parts[1],
		href: titleLink ? link(titleLink[2]) : undefined,
		text: parts[2] ? inline(parts[2], link) : '',
		value, icon, end, show
	};
}

/** @returns {{title: string, intro: string, blocks: object[], code: object[], checked: string}} */
export function parsePage(markdown, { slug, link }) {
	const lines = withoutPicture(markdown).split('\n').filter((line) => !/^<!-- \/?auto\b.*-->$/.test(line.trim()));
	const page = { title: '', intro: '', blocks: [], code: [], checked: '' };
	let inCode = false;
	let index = 0;
	const paragraph = () => {
		const words = [];
		while (index < lines.length && lines[index].trim()) words.push(lines[index++].trim());
		return words.join(' ');
	};
	while (index < lines.length) {
		const line = lines[index].trimEnd();
		if (!line.trim()) index++;
		else if (line.startsWith('# ')) {
			page.title = line.slice(2);
			index++;
		} else if (line.startsWith('## ')) {
			const { text, icon } = hints(line.slice(3));
			inCode = text === 'In the code';
			if (!inCode) page.blocks.push({ kind: 'head', text, icon, id: anchor(text) });
			index++;
		} else if (line.startsWith('```')) {
			const lang = line.slice(3).trim();
			const code = [];
			for (index++; index < lines.length && !lines[index].startsWith('```'); index++) code.push(lines[index]);
			index++;
			const commands = code.filter((entry) => entry.trim());
			const single = commands.length > 0 && commands.every((entry) => SHELL_LINE.test(entry) && !entry.endsWith('\\'));
			page.blocks.push({ kind: 'code', lang, parts: single ? commands : [code.join('\n')], shell: single });
		} else if (NOTE.test(line)) {
			page.blocks.push({ kind: 'note', html: inline(line.replace(NOTE, ''), link) });
			index++;
		} else if (/^(- |\d+\. )/.test(line)) {
			const steps = /^\d/.test(line);
			const items = [];
			while (index < lines.length && /^(- |\d+\. )/.test(lines[index])) items.push(lines[index++].replace(/^(- |\d+\. )/, ''));
			const links = items.map((item) => item.match(/^\[(.+)\]\((.+)\)$/));
			if (inCode) page.code.push(...links.map((found) => ({ title: found[1], href: link(found[2]), path: found[2].replace(/^(\.\.\/)+/, '') })));
			else if (links.every(Boolean)) page.blocks.push({ kind: 'links', items: links.map((found) => ({ title: found[1], href: link(found[2]) })) });
			else {
				const rows = items.map((item) => row(item, link));
				const facts = !steps && rows.length <= 3 && rows.every((item) => /^\d[\d.,]* /.test(item.title) && !item.value);
				const bars = rows.every((item) => /^[\d.]+ to [\d.]+ s$/.test(item.value ?? ''));
				page.blocks.push({ kind: steps ? 'steps' : facts ? 'facts' : bars ? 'bars' : 'rows', items: rows });
			}
		} else {
			const words = paragraph();
			const checked = words.match(/^Last checked against the code: (.+)$/);
			if (checked) page.checked = checked[1];
			else if (!page.intro) page.intro = words;
			else page.blocks.push({ kind: 'text', html: inline(words, link) });
		}
	}
	if (!page.title || !page.intro || !page.code.length || !page.checked) throw new Error(`docs/${slug}.md needs a title, an intro, "In the code" and the day it was checked`);
	return page;
}

/** Every icon a page asks for, to compare with the icons of the app. */
export function iconsOf(page) {
	return page.blocks.flatMap((block) => [block.icon, ...(block.items ?? []).flatMap((item) => [item.icon, item.end])]).filter(Boolean);
}
