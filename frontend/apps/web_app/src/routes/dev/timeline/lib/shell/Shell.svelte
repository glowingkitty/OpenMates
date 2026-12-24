<!--
  Shell (entry): the frame of /dev/timeline. Signs in with the account's normal login (the
  existing Login, unchanged), then shows the top bar, the current view, the handle and the
  bottom area, and mounts the other areas' entry components at their fixed paths by `nav`.
  Root classes phone/lap/dark/eve come from the real viewport and theme (dev overrides
  `?theme=` and `?day=` in the URL); the place is mirrored in the URL for deep links.
-->
<script lang="ts">
	import { onMount, type Component } from 'svelte';
	import { Login } from '@repo/ui';
	import { theme } from '@openmates/ui/src/stores/theme';
	import { nav, go } from '../core/nav.svelte';
	import Glyph from '../core/Glyph.svelte';
	import { session, boot, loginSucceeded } from './session.svelte';
	import { readUrl, writeUrl, pending, type Overrides } from './urlState';
	import { projectList } from '../data/projectList.svelte';
	import { startTimeline, timeline } from '../data/cards.svelte';
	import { VIEW_ITEMS } from './views';
	import TopBar from './TopBar.svelte';
	import Notices from './Notices.svelte';
	import TimelineView from '../timeline/TimelineView.svelte';
	import { QuietSection, SummaryCard, dayPartOf, startParts } from '../timeline/parts';
	import MonthsView from '../months/MonthsView.svelte';
	import ProjectsView from '../projects/ProjectsView.svelte';
	import ProjectView from '../projects/ProjectView.svelte';
	import FolderView from '../projects/FolderView.svelte';
	import TasksView from '../tasks/TasksView.svelte';
	import TaskView from '../tasks/TaskView.svelte';
	import WorkflowsView from '../workflows/WorkflowsView.svelte';
	import WorkflowView from '../workflows/WorkflowView.svelte';
	import OwnView from '../own/OwnView.svelte';
	import CardScreen from '../card/CardScreen.svelte';
	import SummaryScreen from '../summary/SummaryScreen.svelte';
	import NightScreen from '../night/NightScreen.svelte';
	import InputBar from '../input/InputBar.svelte';
	import CallBar from '../call/CallBar.svelte';
	import ConversationDrawer from '../conversation/ConversationDrawer.svelte';
	import './shell.css';

	// Read the link before any effect mirrors `nav` back into the URL (the page is client-only).
	const overrides: Overrides = readUrl();

	/** The handle belongs to the conversation area; until that part is here the shell shows its own. */
	const handles: Partial<Record<string, { default: Component }>> = import.meta.glob<{ default: Component }>(
		'../conversation/Handle.svelte',
		{ eager: true }
	);
	const Handle = handles['../conversation/Handle.svelte']?.default;

	let width = $state(typeof window === 'undefined' ? 1280 : window.innerWidth);
	let menuOpen = $state(false);
	/** The night lies over the timeline; the top bar and the line step back for it. */
	const night = $derived(nav.view === 'timeline' && nav.dayPart === 'night' && !!QuietSection);
	/** Moves on by itself, so the evening begins while the page stays open. */
	let clock = $state(Date.now());
	const CLOCK_MS = 30_000;

	$effect(() => {
		nav.device = width < 700 ? 'phone' : 'laptop';
	});
	$effect(() => {
		nav.dayPart = overrides.day ?? dayPartOf(new Date(clock));
	});
	$effect(() => {
		const appDark = $theme === 'dark';
		const forced = overrides.theme ? overrides.theme === 'dark' : appDark;
		nav.dark = forced || nav.dayPart === 'evening' || nav.dayPart === 'night' || nav.dayPart === 'awake';
	});
	$effect(() => {
		writeUrl(overrides);
	});

	let stopTimeline: (() => void) | null = null;
	$effect(() => {
		if (session.phase !== 'signedIn' || stopTimeline) return;
		const stops = [startTimeline(), startParts()];
		stopTimeline = () => stops.forEach((stop) => stop());
	});

	// Load-only deep-link requests that need real data first.
	$effect(() => {
		if (session.phase !== 'signedIn') return;
		if (pending.menu) {
			pending.menu = false;
			menuOpen = true;
		}
		if (pending.firstProject && projectList.ready && !projectList.error) {
			pending.firstProject = false;
			const first = projectList.items[0]?.id ?? null;
			if (nav.view === 'timeline') nav.project = first;
			nav.projectId = first;
		}
		if (pending.projectName && projectList.ready && !projectList.error) {
			// The link carries an id or a name; `nav.project` is only set on the timeline.
			// After a failed load the link stays as it is, so a later load can still resolve it.
			const wanted = pending.projectName.toLowerCase();
			pending.projectName = null;
			const hit =
				projectList.items.find((p) => p.id.toLowerCase() === wanted) ??
				projectList.items.find((p) => p.name.toLowerCase() === wanted);
			if (nav.view === 'timeline') nav.project = hit?.id ?? null;
			nav.projectId = hit?.id ?? null;
		}
		if (pending.nowCard && timeline.ready && timeline.all.length > 0) {
			const card = timeline.sections.now ?? timeline.all[0];
			nav.open = { kind: 'card', id: card.id, mode: pending.nowCard.mode };
			pending.nowCard = null;
		}
	});

	onMount(() => {
		void boot();
		const onResize = () => (width = window.innerWidth);
		window.addEventListener('resize', onResize);
		const ticking = setInterval(() => (clock = Date.now()), CLOCK_MS);
		return () => {
			window.removeEventListener('resize', onResize);
			clearInterval(ticking);
			stopTimeline?.();
			stopTimeline = null;
		};
	});

	function pick(view: (typeof VIEW_ITEMS)[number]['view']): void {
		menuOpen = false;
		if (view !== nav.view) go({ view, open: null });
	}

	// Pinch on the timeline: together opens the months, apart on the months goes back.
	let pinchStart = 0;
	const span = (t: TouchList): number => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
	function touchStart(e: TouchEvent): void {
		pinchStart = e.touches.length === 2 ? span(e.touches) : 0;
	}
	function touchMove(e: TouchEvent): void {
		if (!pinchStart || e.touches.length !== 2) return;
		const d = span(e.touches);
		if (nav.view === 'timeline' && d < 0.72 * pinchStart) {
			pinchStart = 0;
			go({ view: 'months' });
		} else if (nav.view === 'months' && d > 1.35 * pinchStart) {
			pinchStart = 0;
			go({ view: 'timeline' });
		}
	}
</script>

<div
	class="tl-root"
	class:phone={nav.device === 'phone'}
	class:lap={nav.device === 'laptop'}
	class:dark={nav.dark}
	class:eve={nav.dayPart === 'evening'}
	class:nite={night && !nav.open}
	class:tl={nav.view === 'timeline'}
	data-theme={nav.dark ? 'dark' : undefined}
	data-testid={session.phase === 'signedIn' && timeline.ready ? 'tl-ready' : 'tl-root'}
	data-phase={session.phase}
	data-view={nav.view}
	role="presentation"
	ontouchstart={touchStart}
	ontouchmove={touchMove}
>
	{#if session.phase === 'checking'}
		<div class="gate" data-testid="tl-checking"><p>Opening your timeline…</p></div>
	{:else if session.phase === 'signedIn'}
		<!-- An opened card or summary brings its own header with the back button. -->
		{#if !nav.open || (nav.open.kind === 'summary' && !SummaryCard)}<TopBar onMenu={() => (menuOpen = true)} />{/if}

		{#if menuOpen}
			<button class="veil" aria-label="Close the menu" data-testid="tl-menu-veil" onclick={() => (menuOpen = false)}></button>
			<div class="menu" role="menu" data-testid="tl-view-menu">
				{#each VIEW_ITEMS as item (item.view)}
					<button
						role="menuitem"
						aria-current={nav.view === item.view}
						onclick={() => pick(item.view)}
						data-testid="tl-view-{item.view}"
					>
						<Glyph name={item.glyph} size={22} />
						{item.label}
					</button>
				{/each}
			</div>
		{/if}

		<main class="stage" data-testid="tl-stage">
			{#if nav.view === 'timeline'}
				
					<!-- It stays below the night, so dusk falls over the cards. -->
					<div class="under" inert={night}><TimelineView /></div>
					{#if nav.dayPart === 'night'}<NightScreen />{/if}
			{:else if nav.view === 'months'}
				<MonthsView />
			{:else if nav.view === 'projects'}
				<ProjectsView />
			{:else if nav.view === 'project'}
				<ProjectView />
			{:else if nav.view === 'folder'}
				<FolderView />
			{:else if nav.view === 'tasks'}
				<TasksView />
			{:else if nav.view === 'task'}
				<TaskView />
			{:else if nav.view === 'workflows'}
				<WorkflowsView />
			{:else if nav.view === 'workflow'}
				<WorkflowView />
			{:else if nav.view === 'own'}
				<OwnView />
			{/if}
			{#if nav.open?.kind === 'summary'}<div class="over"><SummaryScreen /></div>{/if}
			<CardScreen />
		</main>

		<div class="bottom" data-testid="tl-bottom">
			{#if Handle}
				<Handle />
			{:else}
				<button
					class="grab g2"
					aria-label="Open the conversation"
					onclick={() => (nav.drawer = !nav.drawer)}
					data-testid="tl-handle"><i></i></button
				>
			{/if}
			{#if nav.inCall}<CallBar />{:else}<InputBar />{/if}
		</div>
		<!-- Until the conversation is built, its note only shows after a tap on the handle. -->
		{#if Handle || nav.drawer}<ConversationDrawer />{/if}
	{/if}
</div>

<!-- The app's own login, outside the root so the button reset in tokens.css does not reach it. -->
{#if session.phase === 'signedOut'}
	<div class="tl-login" data-theme={nav.dark ? 'dark' : undefined} data-testid="tl-signed-out">
		{#if session.error}<p class="error" role="alert">{session.error}</p>{/if}
		<Login on:loginSuccess={(e: CustomEvent) => void loginSucceeded(e.detail)} />
	</div>
{/if}

<!-- Outside the root: its own overlay styles, as on the main page, but below the header. -->
<Notices />
