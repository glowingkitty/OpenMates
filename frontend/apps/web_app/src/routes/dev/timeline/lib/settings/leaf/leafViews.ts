/**
 * Finds the component of the current app that draws one address of Settings. Loaded when a page is
 * opened, so the new interface does not carry all of them from the start. The addresses made at run
 * time (one app, one team, one model, one saved entry) follow the same patterns as the current window.
 */
import type { SvelteComponent } from 'svelte';
import { USAGE } from './leafRoutes';


type Loaded = typeof SvelteComponent;

/** The component for a run-time address, or undefined when it names none. */
async function dynamicView(route: string): Promise<Loaded | undefined> {
	const pick = async (load: Promise<{ default: unknown }>): Promise<Loaded> => (await load).default as unknown as Loaded;
	if (/^apps\/[^/]+(\/.*)?$/.test(route)) return (await import('@openmates/ui/src/components/settings/settingsRoutes')).AppDetailsWrapper as unknown as Loaded;
	if (/^ai\/model\/[^/]+$/.test(route)) return pick(import('@openmates/ui/src/components/settings/AiModelDetailsWrapper.svelte'));
	if (/^ai\/provider\/[^/]+$/.test(route)) return pick(import('@openmates/ui/src/components/settings/AiProviderDetailsWrapper.svelte'));
	if (/^ai\/tier\/(simple|complex|most-demanding)(\/provider\/[^/]+)?$/.test(route)) return pick(import('@openmates/ui/src/components/settings/AiTierSettings.svelte'));
	if (/^projects\/[^/]+$/.test(route)) return (await import('@openmates/ui/src/components/settings/settingsRoutes')).SettingsProjects as unknown as Loaded;
	if (/^teams\/invites\/[^/]+$/.test(route)) return pick(import('@openmates/ui/src/components/settings/SettingsTeamInvite.svelte'));
	if (/^teams\/[^/]+\/billing(\/.*)?$/.test(route)) return pick(import('@openmates/ui/src/components/settings/billing/SettingsTeamBilling.svelte'));
	if (/^teams\/[^/]+(\/[^/]+)*$/.test(route)) return (await import('@openmates/ui/src/components/settings/settingsRoutes')).SettingsTeams as unknown as Loaded;
	if (/^privacy\/hide-personal-data\/edit-(name|address|birthday|custom)\/[^/]+$/.test(route)) return (await import('@openmates/ui/src/components/settings/settingsRoutes')).EditPersonalDataEntryWrapper as unknown as Loaded;
	return undefined;
}

/** The component for an address, or undefined when the current app has no page for it. */
export async function leafView(route: string): Promise<Loaded | undefined> {
	const { baseSettingsViews } = await import('@openmates/ui/src/components/settings/settingsRoutes');
	const found = (baseSettingsViews as unknown as Record<string, Loaded>)[route.split('&')[0]];
	if (found) return found;
	if (route === USAGE) return (await import('@openmates/ui/src/components/settings/SettingsUsage.svelte')).default as unknown as Loaded;
	const memory = /^(?:settings_memories|memories)\/[^/&]+/.test(route);
	if (memory) return (baseSettingsViews as unknown as Record<string, Loaded>).settings_memories;
	if (/^developers\/api-keys\/[^/]+$/.test(route)) return (baseSettingsViews as unknown as Record<string, Loaded>)['developers/api-keys'];
	return dynamicView(route);
}

