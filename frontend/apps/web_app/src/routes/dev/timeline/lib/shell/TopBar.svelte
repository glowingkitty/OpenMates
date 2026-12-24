<!--
  TopBar: view menu top left (with its label on a laptop), the projects strip in the centre on
  the timeline (a sub-view shows its title and a back button instead,
  which on a laptop names where it returns to), and the profile top
  right, which opens the "what it may do on its own" page as in the prototype.
-->
<script lang="ts">
	import { nav, back, backPlace, go, type Place } from '../core/nav.svelte';
	import Glyph from '../core/Glyph.svelte';
	import ProjectIcon from '../core/ProjectIcon.svelte';
	import ProjectStrip from './ProjectStrip.svelte';
	import { projectList } from '../data/projectList.svelte';
	import { VIEW_ITEMS } from './views';

	let { onMenu }: { onMenu: () => void } = $props();

	const lap = $derived(nav.device === 'laptop');
	const top = $derived(['timeline', 'months', 'projects', 'tasks', 'workflows'].includes(nav.view));
	const project = $derived(projectOf(nav));
	const item = $derived(VIEW_ITEMS.find((v) => v.view === nav.view) ?? VIEW_ITEMS[0]);
	const title = $derived(titleOf(nav));
	/** Where the back button really goes: the last place, or the timeline when there is none. */
	const backLabel = $derived.by(() => {
		const to = backPlace();
		if (!to) return 'Timeline';
		return to.open ? 'Back' : titleOf(to);
	});

	function projectOf(place: Readonly<Place>) {
		return projectList.items.find((p) => p.id === place.projectId);
	}

	function titleOf(place: Readonly<Place>): string {
		switch (place.view) {
			case 'months':
				return 'Your months';
			case 'project':
			case 'folder':
				return projectOf(place)?.name ?? 'Project';
			case 'task':
				return 'Task';
			case 'workflow':
				return 'Workflow';
			case 'own':
				return 'On its own';
			default:
				return VIEW_ITEMS.find((v) => v.view === place.view)?.label ?? '';
		}
	}

	function openOwn(): void {
		if (nav.view !== 'own') go({ view: 'own', open: null });
	}
</script>

<header class="top" data-testid="tl-top">
	{#if top}
		<button class="rb" class:l={lap} data-testid="tl-menu" aria-label="Views" aria-haspopup="menu" onclick={onMenu}>
			<Glyph name={item.glyph} size={22} />
			{#if lap}<span>{item.label}</span>{/if}
		</button>
	{:else}
		<button class="rb" class:l={lap} data-testid="tl-back" aria-label={lap && backLabel !== 'Back' ? `Back to ${backLabel}` : 'Back'} onclick={back}>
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
			{/if}
			{title}
		</div>
	{/if}

	<button class="rb pr" data-testid="tl-profile" aria-label="What it may do on its own" onclick={openOwn}>
		<Glyph name="ge" size={22} />
	</button>
</header>
