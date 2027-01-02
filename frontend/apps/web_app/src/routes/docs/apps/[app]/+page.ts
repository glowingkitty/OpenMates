import { error } from '@sveltejs/kit';
import { apps } from '$lib/docs/data';

export const prerender = true;
export const ssr = true;

export function load({ params }: { params: { app: string } }) {
	const app = apps.find((entry) => entry.id === params.app);
	if (!app) error(404, 'This app does not exist.');
	return { app };
}

export const entries = () => apps.map((app) => ({ app: app.id }));
