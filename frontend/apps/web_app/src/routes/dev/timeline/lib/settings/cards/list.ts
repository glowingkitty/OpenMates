/**
 * The picture cards on the start page of Settings, in the order of the drawing. To add one: write
 * `cards/<Name>Card.svelte` with SettingCard and add a line here. A card draws nothing until its
 * page is in `pages/list.ts`, so nothing on the start page leads nowhere.
 */
import type { Component } from 'svelte';
import AiCard from './AiCard.svelte';
import AppsCard from './AppsCard.svelte';
import CreditsCard from './CreditsCard.svelte';
import LookCard from './LookCard.svelte';
import MemoriesCard from './MemoriesCard.svelte';
import PrivacyCard from './PrivacyCard.svelte';
import YouCard from './YouCard.svelte';

export interface SettingsCard {
	/** Address of the page it opens. */
	id: string;
	card: Component;
}

export const CARDS: readonly SettingsCard[] = [
	{ id: 'account', card: YouCard },
	{ id: 'ai', card: AiCard },
	{ id: 'interface', card: LookCard },
	{ id: 'privacy', card: PrivacyCard },
	{ id: 'billing', card: CreditsCard },
	{ id: 'settings_memories', card: MemoriesCard },
	{ id: 'apps', card: AppsCard }
];
