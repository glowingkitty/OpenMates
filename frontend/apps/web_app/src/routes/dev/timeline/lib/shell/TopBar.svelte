<!--
  TopBar: view menu top left (with its label on a laptop), the projects strip in the centre on
  the timeline (a sub-view shows its title and a back button instead,
  which on a laptop names where it returns to), and the account's own picture top right. It
  opens Settings. Every title has its icon, except in
  Settings and on the page of one workflow (as drawn).
-->
<script lang="ts">
	import { nav, back, backPlace, go, type Place, type View } from '../core/nav.svelte';
	import Glyph from '../core/Glyph.svelte';
	import ProjectIcon from '../core/ProjectIcon.svelte';
	import ProjectStrip from './ProjectStrip.svelte';
	import ProfilePicture from '../settings/ProfilePicture.svelte';
	import { projectList } from '../data/projectList.svelte';
	import { VIEW_ITEMS } from './views';
	import { askLogin } from './session.svelte';
	import { visitor } from './visitor.svelte';
	import { pathTo } from '../settings/pageList';
	import { PAGES } from '../settings/pages/list';
	import { closePage, openPage, openTitle, pageToClose, settingsPlace } from '../settings/place.svelte';
	import { S } from '../settings/strings';

	const T = S.topBar;

	let { onMenu }: { onMenu: () => void } = $props();

	const lap = $derived(nav.device === 'laptop');
	const top = $derived(['timeline', 'months', 'projects', 'tasks', 'workflows'].includes(nav.view));
	const project = $derived(projectOf(nav));
	const item = $derived(VIEW_ITEMS.find((v) => v.view === nav.view) ?? VIEW_ITEMS[0]);
	const title = $derived(titleOf(nav));
	/** Icon of a title that is not a project's own; the pages of the view menu keep the menu's. */
	const TITLE_GLYPHS: Partial<Record<View, string>> = { months: 'dt', task: 'ta', project: 'al', folder: 'fo' };
	/** Where the back button really goes: the last place, or the timeline when there is none. */
	const backLabel = $derived.by(() => {
		if (nav.view === 'settings' && pageToClose(PAGES)) {
			return pathTo(PAGES, settingsPlace.page).at(-2)?.title ?? T.settings;
		}
		const to = backPlace();
		if (!to) return T.timeline;
		return to.open ? T.back : titleOf(to);
	});

	function projectOf(place: Readonly<Place>) {
		return projectList.items.find((p) => p.id === place.projectId);
	}

	function titleOf(place: Readonly<Place>): string {
		switch (place.view) {
			case 'months':
				return T.months;
			case 'project':
			case 'folder':
				return projectOf(place)?.name ?? T.project;
			case 'task':
				return T.task;
			case 'workflow':
				return T.workflow;
			case 'settings':
				return openTitle(PAGES) ?? T.settings;
			default:
				return VIEW_ITEMS.find((v) => v.view === place.view)?.label ?? '';
		}
	}

	function openSettings(): void {
		if (visitor.here) return askLogin();
		if (nav.view === 'settings') return settingsPlace.page ? openPage('') : undefined;
		settingsPlace.page = '';
		go({ view: 'settings', open: null });
	}

	/** Inside Settings back goes one page up first. */
	function goBack(): void {
		if (nav.view !== 'settings' || !closePage(PAGES)) back();
	}
</script>

<header class="top" data-testid="tl-top">
	{#if top}
		<button class="rb" class:l={lap} data-testid="tl-menu" aria-label={T.views} aria-haspopup="menu" onclick={onMenu}>
			<Glyph name={item.glyph} size={22} />
			{#if lap}<span>{item.label}</span>{/if}
		</button>
	{:else}
		<button class="rb" class:l={lap} data-testid="tl-back" aria-label={lap && backLabel !== T.back ? T.backTo(backLabel) : T.back} onclick={goBack}>
			<Glyph name="ba" size={22} />
			{#if lap}<span data-testid="tl-back-label">{backLabel}</span>{/if}
		</button>
	{/if}

	{#if nav.view === 'timeline'}
		<ProjectStrip />
	{:else}
		<div class="ttl" data-testid="tl-title">
			{#if (nav.view === 'project' || nav.view === 'folder') && project}
				<ProjectIcon icon={project.icon} category={project.category} />
			{:else if nav.view !== 'settings' && nav.view !== 'workflow'}
				<Glyph name={TITLE_GLYPHS[nav.view] ?? item.glyph} size={21} />
			{/if}
			{title}
		</div>
	{/if}

	<button class="rb pr" data-testid="tl-profile" aria-label={T.settings} onclick={openSettings}>
		<ProfilePicture />
	</button>
</header>
