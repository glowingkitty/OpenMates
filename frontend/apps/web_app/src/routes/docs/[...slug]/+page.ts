/** One page of the documentation, or the overview of one part. All of them are built once. */
import { error } from '@sveltejs/kit';
import { sections } from '$lib/docs/data';
import type { Page } from '$lib/docs/types';

export const prerender = true;
export const ssr = true;

export async function load({ fetch, params }: { fetch: typeof globalThis.fetch; params: { slug: string } }) {
	const [id, name, more] = params.slug.split('/');
	const section = sections.find((entry) => entry.id === id);
	if (!section || more) error(404, 'This page does not exist.');
	if (!name) return { section };
	const entry = section.pages.find((page) => page.id === name && page.title);
	if (!entry) error(404, 'This page does not exist.');
	const response = await fetch(`/generated/docs/pages/${id}__${name}.json`);
	if (!response.ok) error(response.status, 'This page could not be loaded.');
	return { section, entry, page: (await response.json()).page as Page };
}

export function entries() {
	return sections.flatMap((section) => [{ slug: section.id }, ...section.pages.filter((page) => page.title).map((page) => ({ slug: `${section.id}/${page.id}` }))]);
}
