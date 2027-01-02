/** The pages of Settings that work, joined from their owners' lists. */
import type { SettingsPage } from '../pageList';
import { S } from '../strings';
import { A } from '../stringsAccount';
import { C } from '../stringsCredits';
import { G } from '../stringsAgents';
import { N } from '../stringsNotifications';
import { P } from '../stringsPrivacy';

export const PAGES: readonly SettingsPage[] = [
	{ id: 'account', title: A.you.title, glyph: 'us', load: () => import('./You.svelte') },
	{ id: 'ai', title: S.cards.ai.title, glyph: 'sp', load: () => import('./Ai.svelte') },
	{ id: 'ai/calls', title: G.calls.title, glyph: 'm', parent: 'ai', needs: 'calls', load: () => import('./InCalls.svelte') },
	{ id: 'ai/claude-code', title: G.own.claude, glyph: 'dv2', parent: 'ai', needs: 'agents', load: () => import('./ClaudeCode.svelte') },
	{ id: 'ai/own-subscription', title: G.own.title, glyph: 'dv2', parent: 'ai', needs: 'agents', load: () => import('./OwnSubscription.svelte') },
	{ id: 'interface', title: S.cards.look.title, glyph: 'zpa', also: ['interface/dark_mode', 'interface/font'], load: () => import('./Look.svelte') },
	{ id: 'own', title: S.topBar.own, glyph: 'bolt', load: () => import('../../own/OwnPage.svelte') },
	{ id: 'interface/language', title: S.look.language, glyph: 'gl', parent: 'interface', load: () => import('./Language.svelte') },
	{ id: 'privacy', title: P.title, glyph: 'sh2', load: () => import('./Privacy.svelte') },
	{ id: 'billing', title: C.title, glyph: 'ca2', load: () => import('./Credits.svelte') },
	{ id: 'notifications', title: N.title, glyph: 'be', load: () => import('./Notifications.svelte') },
	{ id: 'settings_memories', title: A.memories.title, glyph: 'zbr', also: ['memories'], load: () => import('./Memories.svelte') },
	{ id: 'apps', title: A.apps.title, glyph: 'gr4', load: () => import('./Apps.svelte') }
];
