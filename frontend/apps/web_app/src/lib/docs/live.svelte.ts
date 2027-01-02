/**
 * Which skills this server offers. The pages are built with the list of openmates.org; a server that
 * offers less (your own, for example) hides the rest as soon as it has answered.
 */
import { getApiEndpoint } from '@openmates/ui/src/config/api';
import type { App } from './types';
import { apps } from './data';

export const live = $state<{ skills?: Set<string> }>({});
let asked = false;

export async function askServer(): Promise<void> {
	if (asked) return;
	asked = true;
	try {
		const response = await fetch(getApiEndpoint('/v1/apps/metadata'));
		if (!response.ok) throw new Error(`the server answered ${response.status}`);
		const list = (await response.json()).apps as Record<string, { skills: { id: string }[] }>;
		live.skills = new Set(Object.entries(list).flatMap(([app, entry]) => entry.skills.map((skill) => `${app}.${skill.id}`)));
	} catch (error) {
		console.warn('[docs] The list of apps of this server could not be read; showing the list of openmates.org.', error);
	}
}

export function offered(): App[] {
	const known = live.skills;
	if (!known) return apps;
	return apps.map((app) => ({ ...app, skills: app.skills.filter((skill) => known.has(`${app.id}.${skill.id}`)) })).filter((app) => app.skills.length);
}
