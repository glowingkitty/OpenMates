/** The map of the documentation and the apps, made at build time by scripts/process-docs.js. */
import siteData from '$lib/generated/docs-site.json';
import appsData from '$lib/generated/docs-apps.json';
import modelsData from '$lib/generated/docs-models.json';
import type { App, Model, PageEntry, Section } from './types';

export const sections = siteData.sections as Section[];
export const commit: string = siteData.commit;
export const apps = appsData as App[];
export const models = modelsData as { groups: { level: Model['level']; title: string; line: string }[]; list: Model[] };
export const repository = 'https://github.com/glowingkitty/OpenMates';

export const entryOf = (href: string): { section: Section; page: PageEntry } | undefined => {
	for (const section of sections) for (const page of section.pages) if (page.href === href.split('#')[0]) return { section, page };
	return undefined;
};

/** The address of every page of the documentation, for the sitemap. */
export function docsPaths(): string[] {
	return [
		'/docs',
		...sections.flatMap((section) => [`/docs/${section.id}`, ...section.pages.filter((page) => page.title).map((page) => page.href)]),
		'/docs/models',
		'/docs/apps',
		...apps.flatMap((app) => [`/docs/apps/${app.id}`, ...app.skills.map((skill) => `/docs/apps/${app.id}/${skill.id}`)])
	];
}
