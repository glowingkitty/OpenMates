/** The search of the documentation: every word must occur; a word in a title counts most. */
import { models } from './data';
import type { App } from './types';

export interface Hit {
	href: string;
	title: string;
	line: string;
	app?: { id: string; icon: string };
}
interface Text {
	slug: string;
	title: string;
	content: string;
}
const MOST = 20;

function points(words: string[], title: string, text: string): number {
	const head = title.toLowerCase();
	const body = text.toLowerCase();
	let sum = 0;
	for (const word of words) {
		if (head.startsWith(word)) sum += 12;
		else if (head.includes(word)) sum += 8;
		else if (body.includes(word)) sum += 2;
		else return 0;
	}
	return sum;
}

/** The part of the text around the first word that was found. */
function around(words: string[], text: string): string {
	const at = Math.max(0, ...words.map((word) => text.toLowerCase().indexOf(word)));
	const start = at > 40 ? text.indexOf(' ', at - 40) + 1 : 0;
	return `${start ? '… ' : ''}${text.slice(start, start + 110)}`;
}

export function find(query: string, texts: Text[], apps: App[]): Hit[] {
	const words = query.toLowerCase().split(/\s+/).filter((word) => word.length > 1);
	if (!words.length) return [];
	const hits: (Hit & { points: number })[] = [];
	for (const text of texts) {
		const score = points(words, text.title, text.content);
		if (score) hits.push({ href: `/docs/${text.slug}`, title: text.title, line: around(words, text.content.slice(text.title.length).trim()), points: score });
	}
	const model = points(words, 'AI models', `Prices of the models. ${models.list.map((entry) => entry.name).join(', ')}`);
	if (model) hits.push({ href: '/docs/models', title: 'AI models', line: 'Compare their prices', points: model });
	for (const app of apps) {
		const mark = { id: app.id, icon: app.icon };
		const score = points(words, app.name, app.what);
		if (score) hits.push({ href: `/docs/apps/${app.id}`, title: app.name, line: app.what, app: mark, points: score + 1 });
		for (const skill of app.skills) {
			const own = points(words, `${skill.name} ${app.name}`, `${skill.what} ${skill.questions.join(' ')}`);
			if (own) hits.push({ href: `/docs/apps/${app.id}/${skill.id}`, title: `${app.name}: ${skill.name}`, line: skill.what, app: mark, points: own });
		}
	}
	return hits.sort((a, b) => b.points - a.points).slice(0, MOST);
}
