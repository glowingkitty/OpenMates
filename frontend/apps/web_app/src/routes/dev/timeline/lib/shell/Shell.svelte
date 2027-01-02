<!--
  Shell (entry): the frame of /dev/timeline. Signs in with the account's normal login (the
  existing Login in its frame, signin/SignInFrame.svelte), then shows the top bar, the current view, the handle and the
  bottom area, and mounts the other areas' entry components at their fixed paths by `nav`.
  Root classes phone/lap/dark/eve come from the real viewport and theme (dev overrides
  `?theme=` and `?day=` in the URL); the place is mirrored in the URL for deep links.
-->
<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { theme } from '@openmates/ui/src/stores/theme';
	import { nav, go, opening } from '../core/nav.svelte';
	import Glyph from '../core/Glyph.svelte';
	import { session, askLogin, boot } from './session.svelte';
	import { leaveTimeline } from './deviceChoices';
	import { startBackgroundParts } from './appStart';
	import { readUrl, writeUrl, pending, type Overrides } from './urlState';
	import { projectList } from '../data/projectList.svelte';
	import { timeline } from '../data/cards.svelte';
	import { forgetTimeline, startTimeline } from '../data/source';
	import { startForYou } from '../data/forYou.svelte';
	import { VIEW_ITEMS } from './views';
	import TopBar from './TopBar.svelte';
	import AppEvents from './AppEvents.svelte';
	import RunLinks from './RunLinks.svelte';
	import SharedResult from './SharedResult.svelte';
	import { sharedLink } from './sharedLink.svelte';
	import Notices from './Notices.svelte';
	import TimelineView from '../timeline/TimelineView.svelte';
	import { QuietSection, SummaryCard, dayPartOf, startParts } from '../timeline/parts';
	import MonthsView from '../months/MonthsView.svelte';
	import ProjectsView from '../projects/ProjectsView.svelte';
	import ProjectView from '../projects/ProjectView.svelte';
	import FolderView from '../projects/FolderView.svelte';
	import { fileOverlay } from '../projects/fileOverlay.svelte';
	import TasksView from '../tasks/TasksView.svelte';
	import TaskView from '../tasks/TaskView.svelte';
	import WorkflowsView from '../workflows/WorkflowsView.svelte';
	import WorkflowView from '../workflows/WorkflowView.svelte';
	import SettingsView from '../settings/SettingsView.svelte';
	import CardScreen from '../card/CardScreen.svelte';
	import FirstScreen from '../first/FirstScreen.svelte';
	import SignInFrame from '../signin/SignInFrame.svelte';
	import SummaryScreen from '../summary/SummaryScreen.svelte';
	import NightScreen from '../night/NightScreen.svelte';
	import InputBar from '../input/InputBar.svelte';
	import CallBar from '../call/CallBar.svelte';
	import ConversationDrawer from '../conversation/ConversationDrawer.svelte';
	import Handle from '../conversation/Handle.svelte';
	import './shell.css';

	/** Told while the sign-in is checked: the page keeps its frame for that time (shell/Frame.svelte). */
	let { onChecking }: { onChecking: (checking: boolean) => void } = $props();
	$effect(() => onChecking(session.phase === 'checking'));

	/** Calls come with their own part (`tapCalls`); until it is here, no way leads to an empty call bar. */
	const callParts = import.meta.glob<{ tapCalls?: boolean }>('../call/api.svelte.ts', { eager: true });
	const calls = Object.values(callParts).some((part) => part.tapCalls);

	// Read the link before any effect mirrors `nav` back into the URL (the page is client-only).
	const overrides: Overrides = readUrl();
	// A link to a summary leads to the timeline until the summary is built.
	if (nav.open?.kind === 'summary' && !SummaryCard) nav.open = null;
	if (!calls) nav.inCall = false;

	let width = $state(typeof window === 'undefined' ? 1280 : window.innerWidth);
	let menuOpen = $state(false);
	let stage: HTMLElement | undefined = $state();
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

	/** The timeline is open: with an account, or for a visitor without one. */
	const visiting = $derived(session.phase === 'visiting' && !needsAccount(nav.view));
	const inside = $derived(session.phase === 'signedIn' || visiting);
	/** Projects, tasks, workflows and settings belong to an account, whatever way leads there. */
	function needsAccount(view: string): boolean {
		return view !== 'timeline' && view !== 'months';
	}
	$effect(() => {
		// An address or Back can name such a view; it opens after the login.
		if (session.phase === 'visiting' && !visiting) untrack(askLogin);
	});

	let stopTimeline: (() => void) | null = null;
	let stopParts: (() => void) | null = null;
	$effect(() => {
		if (session.phase === 'signedIn' || !stopTimeline) return;
		// Signed out, also by the server's answer to cards that were already shown: nothing of them stays.
		untrack(() => {
			stopTimeline?.();
			stopTimeline = null;
			stopParts?.();
			stopParts = null;
			forgetTimeline();
		});
	});
	$effect(() => {
		// What it reads while starting must not start it again.
		if (!visiting) return;
		return untrack(() => {
			// The ideas are the app's general questions; what is next would read an account's plans.
			const stops = [startTimeline(), startForYou()];
			return () => stops.forEach((stop) => stop());
		});
	});
	$effect(() => {
		if (session.phase !== 'signedIn' || stopTimeline) return;
		stopTimeline = startTimeline();
	});
	// Next and For you may ask the server for something new, so they wait until it knows the person.
	$effect(() => {
		if (session.phase === 'signedIn' && session.confirmed) stopParts ??= startParts();
	});

	// The app's background parts (job runners, relays, expiry) start once the person is confirmed, after the first screen.
	$effect(() => {
		if (session.phase === 'signedIn' && session.confirmed) return untrack(startBackgroundParts);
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
			leaveTimeline();
			stopParts?.();
			stopParts = null;
			stopTimeline?.();
			stopTimeline = null;
		};
	});

	function pick(view: (typeof VIEW_ITEMS)[number]['view']): void {
		menuOpen = false;
		if (visiting && needsAccount(view)) return askLogin();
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
	class:sumo={nav.open?.kind === 'summary'}
	class:nite={night && (!nav.open || opening.ahead)}
	class:ahead={opening.ahead}
	style:--tl-bar-room={opening.ahead && stage ? `${stage.offsetTop}px` : undefined}
	class:tl={nav.view === 'timeline'}
	data-theme={nav.dark ? 'dark' : undefined}
	data-testid={inside && timeline.ready ? 'tl-ready' : 'tl-root'}
	data-phase={session.phase}
	data-confirmed={session.confirmed}
	data-view={nav.view}
	role="presentation"
	ontouchstart={touchStart}
	ontouchmove={touchMove}
>
	{#if inside}
		<!-- An opened card, summary, project file or shared result brings its own header with the back button. -->
		{#if (!nav.open && !fileOverlay.file && !sharedLink.result) || opening.ahead}<TopBar onMenu={() => (menuOpen = true)} />{/if}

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

		<main class="stage" bind:this={stage} data-testid="tl-stage">
			{#if nav.view === 'timeline'}
				
					<!-- It stays below the night, so dusk falls over the cards. -->
					<div class="under" inert={night}><TimelineView /></div>
					{#if night}<NightScreen />{/if}
			{:else if nav.view === 'months'}
				<MonthsView />
			<!-- What can change something on the server waits until it has said who this is. -->
			{:else if !session.confirmed}
				<span class="waiting" role="status" aria-label="Loading"></span>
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
			{:else if nav.view === 'settings'}
				<SettingsView />
			{/if}
			{#if nav.open?.kind === 'summary' && SummaryCard}<div class="over"><SummaryScreen /></div>{/if}
			<CardScreen />
			{#if sharedLink.result && session.confirmed}<SharedResult result={sharedLink.result} />{/if}
		</main>

		<div class="bottom" data-testid="tl-bottom">
			{#if !visiting}<Handle />{/if}
			{#if nav.inCall && calls && !visiting && session.confirmed}<CallBar />{:else}<InputBar />{/if}
		</div>
		<FirstScreen />
		{#if !visiting && session.confirmed}<ConversationDrawer />{/if}
	{/if}
</div>

<!-- The app's own login, outside the root so the button reset in tokens.css does not reach it. -->
{#if session.phase === 'signedOut'}
	<SignInFrame />
{/if}

{#if inside}<RunLinks />{/if}
{#if inside && session.confirmed}<AppEvents />{/if}

<!-- Outside the root: its own overlay styles, as on the main page, but below the header. -->
<Notices />
