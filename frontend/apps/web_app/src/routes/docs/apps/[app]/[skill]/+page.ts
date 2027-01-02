import { error } from '@sveltejs/kit';
import { apps } from '$lib/docs/data';

export const prerender = true;
export const ssr = true;

export function load({ params }: { params: { app: string; skill: string } }) {
	const app = apps.find((entry) => entry.id === params.app);
	const skill = app?.skills.find((entry) => entry.id === params.skill);
	if (!app || !skill) error(404, 'This skill does not exist.');
	return { app, skill };
}

export const entries = () => apps.flatMap((app) => app.skills.map((skill) => ({ app: app.id, skill: skill.id })));
