// frontend/packages/ui/src/stores/appSkillsStore.ts
//
// Store for managing app skills metadata state.
// Compatible with Svelte 5 components using $state().
//
// Data Source:
// - Static data: frontend/packages/ui/src/data/appsMetadata.ts
// - Generated at build time from: backend/apps/{app_id}/app.yml
// - Types: frontend/packages/ui/src/types/apps.ts
//
// **Offline-First PWA**: App metadata is included in the build, allowing users
// to browse Apps even when offline. This supports the offline-first
// architecture of the PWA.
//
// **Health Filtering**: Apps with skills are filtered based on health status from /v1/health endpoint.
// Only apps with status="healthy" are shown in Apps. Apps without skills
// (only settings/memories and/or focus modes) bypass health filtering since they
// don't have Docker containers and therefore no health status to check.
//
// **User-Specific Skill Filtering**: Skills that require per-user authorization (e.g. mail/search
// with ProtonMail, which is single-account) are filtered via /v1/apps/metadata (authenticated).
// The backend returns only the skills the current user is allowed to use. The frontend uses this
// to hide restricted skills AND their provider icons from unauthorized users.

import { appsMetadata } from '../data/appsMetadata';
import { CONTENT_EMBED_CATALOG } from '../data/embedRegistry.generated';
import type { AppMetadata, SkillMetadata } from '../types/apps';
import { appHealthStore, getAppHealthStatus } from './appHealthStore';
import type { AppHealthStatusValue } from './appHealthStore';
import { derived, get, writable } from 'svelte/store';

interface FeatureAvailabilityState {
    disabledById: Record<string, true> | null;
    initialized: boolean;
    loading: boolean;
}

const CLIENT_DEFAULT_DISABLED_FEATURE_IDS = [
    'platform:projects',
    'platform:plans',
    'platform:tasks',
    'platform:workflows',
    'platform:local-agents',
    'app:projects',
    'app:plans',
    'app:tasks',
    'app:workflows',
    'app:life_coaching',
    'app:plants',
];

function defaultDisabledFeatures(): Record<string, true> {
    return Object.fromEntries(CLIENT_DEFAULT_DISABLED_FEATURE_IDS.map(featureId => [featureId, true]));
}

const initialFeatureAvailabilityState: FeatureAvailabilityState = {
    disabledById: defaultDisabledFeatures(),
    initialized: false,
    loading: false,
};

export const featureAvailabilityStore = writable<FeatureAvailabilityState>(initialFeatureAvailabilityState);

export async function initializeFeatureAvailability(force: boolean = false): Promise<void> {
    const current = get(featureAvailabilityStore);
    if (current.initialized && !force) return;
    if (current.loading) return;

    featureAvailabilityStore.update(s => ({ ...s, loading: true }));

    try {
        const { getApiEndpoint, apiEndpoints } = await import('../config/api');
        const response = await fetch(getApiEndpoint(apiEndpoints.features.availability));

        if (!response.ok) {
            console.warn(`[AppSkillsStore] /v1/features/availability returned ${response.status}, skipping feature availability filtering`);
            featureAvailabilityStore.set({ disabledById: defaultDisabledFeatures(), initialized: true, loading: false });
            return;
        }

        const data = await response.json();
        const disabledById: Record<string, true> = {};
        for (const featureId of data.disabled ?? []) {
            if (typeof featureId === 'string') {
                disabledById[featureId] = true;
            }
        }

        featureAvailabilityStore.set({ disabledById, initialized: true, loading: false });
    } catch (e) {
        // Keep known unreleased entry points hidden even when the availability API is unreachable.
        console.warn('[AppSkillsStore] Failed to fetch feature availability, skipping filtering:', e);
        featureAvailabilityStore.set({ disabledById: defaultDisabledFeatures(), initialized: true, loading: false });
    }
}

export function resetFeatureAvailability(): void {
    featureAvailabilityStore.set(initialFeatureAvailabilityState);
}

export function isFeatureEnabled(featureId: string, defaultEnabled: boolean = true): boolean {
    const disabledById = get(featureAvailabilityStore).disabledById;
    return disabledById ? disabledById[featureId] !== true : defaultEnabled;
}

// --- User-Specific Skill Availability Store ---

interface UserAvailableSkillsState {
    /** First-party assistant playback uses Mistral independently of audio.speak. */
    assistantSpeechAvailable?: boolean;
    /** Map of app_id -> available skill IDs for the current user. null = not yet fetched. */
    skillsByApp: Record<string, string[]> | null;
    /** Runtime app metadata filtered by backend provider/user availability. */
    appsById: Record<string, AppMetadata> | null;
    initialized: boolean;
    loading: boolean;
}

const initialUserSkillsState: UserAvailableSkillsState = {
    skillsByApp: null,
    appsById: null,
    initialized: false,
    loading: false,
};

function normalizeProviderNames(providers: unknown): string[] | undefined {
    if (!Array.isArray(providers)) return undefined;

    return providers
        .map(provider => {
            if (typeof provider === 'string') return provider;
            if (!provider || typeof provider !== 'object') return '';

            const metadata = provider as { display_name?: unknown; name?: unknown; id?: unknown };
            const name = metadata.display_name || metadata.name || metadata.id;
            return typeof name === 'string' ? name : '';
        })
        .filter(Boolean);
}

function runtimeSkillToMetadata(appId: string, runtimeSkill: Record<string, unknown>): SkillMetadata {
    const id = String(runtimeSkill.id);
    // /v1/apps/metadata returns resolved strings, not keys; keys follow the generated metadata
    // (scripts/generate-apps-metadata.js prefixes skill keys with `app_skills.`), so per-skill
    // texts such as `.pricing_note` and `.how_to_use.N` resolve for runtime-only skills too.
    return {
        id,
        name_translation_key: `app_skills.${appId}.${id}`,
        description_translation_key: `app_skills.${appId}.${id}.description`,
        name: runtimeSkill.name,
        description: runtimeSkill.description,
        icon_image: runtimeSkill.icon_image,
        pricing: runtimeSkill.pricing,
        providers: normalizeProviderNames(runtimeSkill.providers) ?? [],
    } as unknown as SkillMetadata;
}

/**
 * Admit skills/apps the server reports at runtime but static build metadata omits
 * (e.g. default_enabled: false skills that an operator installed providers for).
 */
function withRuntimeOnlyApps(
    staticApps: Record<string, AppMetadata>,
    runtimeApps: Record<string, AppMetadata> | null,
): Record<string, AppMetadata> {
    if (!runtimeApps) return staticApps;
    const merged: Record<string, AppMetadata> = { ...staticApps };
    for (const [appId, runtimeApp] of Object.entries(runtimeApps)) {
        const runtimeSkills = (runtimeApp?.skills ?? []) as unknown as Record<string, unknown>[];
        const existing = merged[appId];
        if (!existing) {
            if (!runtimeSkills.length) continue;
            const raw = runtimeApp as unknown as Record<string, unknown>;
            merged[appId] = {
                id: appId,
                name_translation_key: `apps.${appId}`,
                description_translation_key: `apps.${appId}.description`,
                name: raw.name as string | undefined,
                description: raw.description as string | undefined,
                icon_image: runtimeApp.icon_image,
                category: runtimeApp.category,
                skills: runtimeSkills.map(skill => runtimeSkillToMetadata(appId, skill)),
                focus_modes: [],
                providers: [],
            };
            continue;
        }
        const known = new Set((existing.skills ?? []).map(skill => skill.id));
        const added = runtimeSkills.filter(skill => !known.has(String(skill.id)));
        if (added.length) {
            merged[appId] = {
                ...existing,
                skills: [...(existing.skills ?? []), ...added.map(skill => runtimeSkillToMetadata(appId, skill))],
            };
        }
    }
    return merged;
}

export const userAvailableSkillsStore = writable<UserAvailableSkillsState>(initialUserSkillsState);

/**
 * Fetch /v1/apps/metadata (authenticated) to learn which skills the current user
 * is allowed to see. Stores the result in userAvailableSkillsStore.
 *
 * Called from SettingsAppStore.svelte on mount. Safe to call multiple times — no-op
 * if already initialized.
 */
export async function initializeUserAvailableSkills(force: boolean = false): Promise<void> {
    const current = get(userAvailableSkillsStore);
    if (current.initialized && !force) return;
    if (current.loading) return;

    userAvailableSkillsStore.update(s => ({ ...s, loading: true }));

    try {
        const { getApiEndpoint, apiEndpoints } = await import('../config/api');
        const response = await fetch(getApiEndpoint(apiEndpoints.apps.metadata));

        if (!response.ok) {
            console.warn(`[AppSkillsStore] /v1/apps/metadata returned ${response.status}, skipping user skill filtering`);
            userAvailableSkillsStore.set({ skillsByApp: null, appsById: null, initialized: true, loading: false });
            return;
        }

        const data = await response.json();
        const skillsByApp: Record<string, string[]> = {};
        const appsById = (data.apps || {}) as Record<string, AppMetadata>;
        for (const [appId, appData] of Object.entries(data.apps || {})) {
            skillsByApp[appId] = ((appData as { skills?: { id: string }[] }).skills ?? []).map(s => s.id);
        }

        console.debug('[AppSkillsStore] User-available skills fetched:', skillsByApp);
        userAvailableSkillsStore.set({ skillsByApp, appsById, assistantSpeechAvailable: data.assistant_speech_available === true, initialized: true, loading: false });
    } catch (e) {
        // Fail open: don't filter if the request fails
        console.warn('[AppSkillsStore] Failed to fetch user-available skills, skipping filtering:', e);
        userAvailableSkillsStore.set({ skillsByApp: null, appsById: null, initialized: true, loading: false });
    }
}

/**
 * Resets user skill availability state (e.g. on logout).
 */
export function resetUserAvailableSkills(): void {
    userAvailableSkillsStore.set(initialUserSkillsState);
}

/**
 * App skills store state interface.
 */
interface AppSkillsState {
    apps: Record<string, AppMetadata>;
}

/**
 * App skills store for managing app metadata state.
 * 
 * This store manages the state of available apps and their skills.
 * Data is loaded from static metadata included in the build (no API calls).
 * Components should use $state() to create reactive references to this store.
 * 
 * **Offline-First**: Data is available immediately and works offline since
 * it's included in the build bundle.
 * 
 * **Usage in components (Svelte 5)**:
 * ```svelte
 * <script>
 *   import { appSkillsStore } from '@repo/ui/stores/appSkillsStore';
 *   
 *   // Create reactive state reference
 *   let storeState = $state(appSkillsStore.getState());
 *   
 *   // Access state reactively - data is already loaded
 *   $effect(() => {
 *     console.log('Apps:', storeState.apps);
 *   });
 * </script>
 * ```
 * 
 * Data Source:
 * - Static data: frontend/packages/ui/src/data/appsMetadata.ts
 * - Generated at build time from: backend/apps/{app_id}/app.yml
 */
class AppSkillsStore {
    private state: AppSkillsState = {
        apps: appsMetadata // Load from static data included in build
    };

    /**
     * Get the current state object.
     * Components should use this with $state() for reactivity.
     *
     * **Health Filtering**: Apps are filtered based on health status.
     * Only apps with status="healthy" in the health endpoint are included.
     *
     * **User Skill Filtering**: Skills not available to the current user (per /v1/apps/metadata)
     * are removed, and app-level providers are recomputed from the remaining skills so that
     * provider icons for restricted skills are not shown to unauthorized users.
     */
    getState(): AppSkillsState {
        // Include ALL apps but annotate with health status so the UI can show
        // unavailable apps greyed out with a status badge instead of hiding them.
        const healthState = get(appHealthStore);
        const healthStatus = get(getAppHealthStatus);

        const annotatedApps: Record<string, AppMetadata> = {};
        const featureAvailability = get(featureAvailabilityStore);
        const disabledById = featureAvailability.disabledById;
        const featureEnabled = (featureId: string): boolean => disabledById ? disabledById[featureId] !== true : true;

        const userState = get(userAvailableSkillsStore);
        const sourceApps = userState.initialized && userState.skillsByApp !== null
            ? withRuntimeOnlyApps(this.state.apps, userState.appsById)
            : this.state.apps;

        for (const [appId, appMetadata] of Object.entries(sourceApps)) {
            if (!featureEnabled(`app:${appId}`)) {
                continue;
            }

            const hasSkills = appMetadata.skills && appMetadata.skills.length > 0;
            const filteredSkills = (appMetadata.skills ?? []).filter(skill => featureEnabled(`skill:${appId}:${skill.id}`));
            const filteredFocusModes = (appMetadata.focus_modes ?? []).filter(focus => featureEnabled(`focus:${appId}:${focus.id}`));
            const providerSet = new Set<string>();
            for (const skill of filteredSkills) {
                skill.providers?.forEach(provider => providerSet.add(provider));
            }

            // Determine health status for this app
            let status: AppHealthStatusValue | undefined;
            if (healthState.dataAvailable && hasSkills) {
                status = healthStatus(appId);
            }
            // Apps without skills bypass health checks (no container needed)
            // Apps when health data unavailable: no status annotation (fail-open)
            // Apps with skills but no container (status 'unknown') also bypass —
            // 'unknown' means the app isn't in the health endpoint at all (e.g. OpenMates
            // app whose skills run inside the core API). Genuinely down containers
            // show as 'unhealthy', not 'unknown'.
            if (status === 'unknown') status = undefined;

            annotatedApps[appId] = {
                ...appMetadata,
                skills: filteredSkills,
                focus_modes: filteredFocusModes,
                providers: Array.from(providerSet),
                healthStatus: status === 'healthy' ? undefined : status,
            };
        }

        // Apply user-specific skill filtering using data from /v1/apps/metadata.
        // Only filters when we have a successful response (skillsByApp !== null).
        // Fails open: if the request failed or hasn't completed, skip this step.
        const userSkillsState = get(userAvailableSkillsStore);
        if (userSkillsState.initialized && userSkillsState.skillsByApp !== null) {
            const userFilteredApps: Record<string, AppMetadata> = {};
            for (const [appId, appMetadata] of Object.entries(annotatedApps)) {
                const availableSkillIds = userSkillsState.skillsByApp[appId];
                const runtimeApp = userSkillsState.appsById?.[appId];
                if (availableSkillIds === undefined) {
                    const hasNoSkills = (appMetadata.skills?.length ?? 0) === 0;
                    const hasNonSkillComponents =
                        (appMetadata.focus_modes?.length ?? 0) > 0 ||
                        (appMetadata.memories?.length ?? 0) > 0;

                    if (hasNoSkills || hasNonSkillComponents) {
                        userFilteredApps[appId] = {
                            ...appMetadata,
                            skills: [],
                            providers: [],
                        };
                    }
                    continue;
                }

                const availableSet = new Set(availableSkillIds);
                const filteredSkills = appMetadata.skills
                    .filter(s => availableSet.has(s.id))
                    .map(skill => {
                        const runtimeSkill = runtimeApp?.skills?.find(s => s.id === skill.id) as unknown as Record<string, unknown> | undefined;
                        if (!runtimeSkill) return skill;
                        return {
                            ...skill,
                            providers: normalizeProviderNames(runtimeSkill.providers) ?? skill.providers,
                            provider_details: runtimeSkill.provider_details,
                            models: runtimeSkill.models,
                        } as typeof skill;
                    });

                // Recompute providers from the filtered skills so that provider icons for
                // restricted skills (e.g. ProtonMail for mail/search) are not shown to
                // users who don't have access. Static app-level providers are ignored here
                // because they may include providers from skills the user can't access.
                const providerSet = new Set<string>();
                for (const skill of filteredSkills) {
                    (skill.providers ?? []).forEach(p => {
                        if (typeof p === 'string') providerSet.add(p);
                        else if (p && typeof p === 'object') {
                            const provider = p as { display_name?: string; name?: string };
                            if (provider.display_name || provider.name) providerSet.add(provider.display_name ?? provider.name ?? '');
                        }
                    });
                }

                userFilteredApps[appId] = {
                    ...appMetadata,
                    skills: filteredSkills,
                    providers: normalizeProviderNames(runtimeApp?.providers) ?? Array.from(providerSet).filter(Boolean),
                };
            }
            return { apps: userFilteredApps };
        }

        return {
            apps: annotatedApps
        };
    }

    /**
     * Get apps metadata.
     * 
     * Data Source: Static data included in build (no API calls).
     * Original source: backend/apps/{app_id}/app.yml files
     * 
     * **Health Filtering**: Apps with skills are filtered based on health status from /v1/health endpoint.
     * Only apps with status="healthy" are returned. Apps without skills (only settings/memories
     * and/or focus modes) bypass health filtering since they don't need a Docker container.
     * 
     * **Offline-First**: Data is available immediately and works offline.
     * 
     * @returns Record mapping app_id to AppMetadata (filtered by health status for apps with skills)
     */
    get apps(): Record<string, AppMetadata> {
        return this.getState().apps;
    }

    /**
     * Get a specific app's metadata.
     * 
     * **Offline-First**: Data is available immediately and works offline.
     * 
     * @param appId - The ID of the app
     * @returns App metadata, or undefined if not found
     */
    getApp(appId: string): AppMetadata | undefined {
        return this.state.apps[appId];
    }
}

// Export singleton instance
export const appSkillsStore = new AppSkillsStore();


// Only explicitly enabled, directly authored content qualifies; result renderers do not.
const CONTENT_CREATION_APPS = new Set(CONTENT_EMBED_CATALOG.filter(item => item.source === 'self').map(item => item.appId));
const INTERNAL_DISCOVERY_APPS = new Set(['openmates', 'plans', 'projects', 'tasks', 'workflows']);

/** Discovery is a projection: memory schemas and historical metadata stay in the raw store. */
export function selectDiscoverableApps(
    apps: Record<string, AppMetadata>,
    runtimeApps: Record<string, AppMetadata> | null = null,
): Record<string, AppMetadata> {
    return Object.fromEntries(Object.entries(apps).flatMap(([id, app]) => {
        if (INTERNAL_DISCOVERY_APPS.has(id) || app.internal || (runtimeApps && !runtimeApps[id])) return [];
        const runtime = runtimeApps?.[id];
        const focuses = runtime
            ? (app.focus_modes ?? []).filter(focus => (runtime.focus_modes ?? []).some(active => active.id === focus.id))
            : app.focus_modes ?? [];
        const skills = runtime
            ? (app.skills ?? []).filter(skill => (runtime.skills ?? []).some(active => active.id === skill.id))
            : app.skills ?? [];
        if (!skills.length && !focuses.length && !CONTENT_CREATION_APPS.has(id)) return [];
        return [[id, { ...app, skills, focus_modes: focuses }]];
    }));
}

/** Recompute discovery after feature, user/runtime availability, or health changes. */
export const discoverableApps = derived(
    [featureAvailabilityStore, userAvailableSkillsStore, appHealthStore],
    ([, user]) => selectDiscoverableApps(appSkillsStore.getState().apps,
        user.initialized && user.skillsByApp !== null ? user.appsById : null),
);
