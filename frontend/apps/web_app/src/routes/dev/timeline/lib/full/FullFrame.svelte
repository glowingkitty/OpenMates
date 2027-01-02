<!--
  FullFrame: the one frame of every full screen view of the timeline interface (prototype `over()`,
  pictures vis and L_split): Back, icon with title, More, and the content below. The content is an
  existing full view of the current app, passed in as it is; its own bar, coloured banner and
  "Ask a follow-up" field are not shown, because this header, this menu and the three buttons
  below do the same. It lies in the stage like the card, so the three buttons stay usable.

  A result with a page of its own (resultPages.ts) is drawn by PageView instead, and the header names
  its app. The existing view then lies unseen behind the page: More still offers its actions.

  Use:  <FullFrame title={…} icon={…} embedId={…} onClose={…} onReport={…}> <TheView … /> </FullFrame>
  Call `back()` on Escape: it closes a result lying on top first, then the view.
-->
<script lang="ts">
	import { flushSync, onMount, setContext, untrack, type Snippet } from 'svelte';
	import { EMBED_CHAT_CONTEXT, type EmbedChatContext } from '@openmates/ui/src/types/embedFullscreen';
	import Glyph from '../core/Glyph.svelte';
	import { nav } from '../core/nav.svelte';
	import ProjectIcon from '../core/ProjectIcon.svelte';
	import AppDot from '../chat/AppDot.svelte';
	import { appName } from '../chat/activity';
	import { text } from '@repo/ui';
	import { grow, pressedPlace } from './origin';
	import PageView from './PageView.svelte';
	import type { ResultPage } from './resultPages';
	import { S } from './strings';
	import {
		closeNested,
		pressSave,
		pressButton,
		pressStep,
		readActions,
		readButton,
		readSteps,
		readView,
		runAction,
		type Steps,
		type ViewAction,
		type ViewButton,
		type ViewState
	} from './viewParts';

	let {
		title,
		icon = null,
		embedId = '',
		testId = 'tl-full',
		page: own = null,
		beside = false,
		onTalk,
		onClose,
		onReport,
		children
	}: {
		/** Shown until the view names itself. */
		title: string;
		icon?: { icon?: string | null; category?: string | null } | null;
		embedId?: string;
		testId?: string;
		/** The result's own page; without it the existing view is shown. */
		page?: ResultPage | null;
		/** On a wide screen the page stands beside the chat about it. */
		beside?: boolean;
		/** Asks about this result in its chat; without it there is no such button. */
		onTalk?: () => void;
		onClose: () => void;
		/** Opens the page's own problem report; without it the entry is left out. */
		onReport?: () => void;
		children: Snippet;
	} = $props();

	// The frame itself moves in, so the view inside stands still from the start.
	/** The page that stepped aside for what its button started in the view. */
	let aside = $state.raw<ResultPage | null>(null);
	/** Whether Back leads to it again. */
	let returns = false;
	const page = $derived(own === aside ? null : own);

	setContext<EmbedChatContext>(EMBED_CHAT_CONTEXT, {
		showChatButton: false,
		get presentedEmbedId() {
			return embedId || null;
		},
		onShowChat: () => back()
	});

	/** Leads from a run back to the code inside the view. */
	const CLOSES_RUN = 'code-run-view-code';
	const from = untrack(() => pressedPlace());
	let host: HTMLDivElement | undefined = $state();
	let view = $state.raw<ViewState>({ title: '', save: null, nested: false });
	let viewGo = $state.raw<ViewButton | null>(null);
	let viewEdit = $state.raw<ViewButton | null>(null);
	let steps = $state.raw<Steps>({ previous: false, next: false });
	let actions = $state.raw<ViewAction[] | null>(null);

	const name = $derived(page ? (page.name ?? appName(page.app, $text)) : view.title || title);
	let pageView = $state<PageView>();

	onMount(() => {
		const el = host;
		if (!el) return;
		let frame = 0;
		const read = (): void => {
			frame = 0;
			const now = readView(el);
			// Neighbours exist only for a result opened from a list; they change with it.
			if (now.title !== view.title || now.nested !== view.nested) {
				steps = now.nested ? readSteps(el, flushSync) : { previous: false, next: false };
			}
			if (JSON.stringify(now) !== JSON.stringify(view)) view = now;
			// A run that was asked for just before Back must not open unseen: its button would be gone.
			if (page?.goShowsView) pressButton(el, CLOSES_RUN);
			const go = page?.goInView ? readButton(el, page.goInView) : null;
			if (JSON.stringify(go) !== JSON.stringify(viewGo)) viewGo = go;
			const edit = page?.edit ? readButton(el, page.edit) : null;
			if (JSON.stringify(edit) !== JSON.stringify(viewEdit)) viewEdit = edit;
		};
		const seen = new MutationObserver(() => {
			frame ||= requestAnimationFrame(read);
		});
		seen.observe(el, {
			subtree: true,
			childList: true,
			characterData: true,
			attributes: true,
			attributeFilter: ['class', 'data-edit-state', 'disabled']
		});
		read();
		return () => {
			seen.disconnect();
			cancelAnimationFrame(frame);
		};
	});

	/** One step back: the menu, a result on top, then this view. */
	export function back(): void {
		if (actions) actions = null;
		else if (pageView?.closePen()) return;
		else if (host && closeNested(host)) return;
		else if (returns && aside && own === aside) comeBack();
		else onClose();
	}

	/** The page's main button, when it stands for one of the view. */
	function goInView(): void {
		if (!host || !page?.goInView) return;
		pressButton(host, page.goInView);
		if (page.goShowsView) showView(true);
	}

	/** The view edits, in the same place; its Save stands in the header. What is changed there makes the page out of date, so Back closes both. */
	function editInView(): void {
		if (!host || !page?.edit) return;
		pressButton(host, page.edit);
		showView(false);
	}

	function showView(thenBack: boolean): void {
		actions = null;
		returns = thenBack;
		aside = page;
	}

	/** Closes what was started, so that its button is there again, and shows the page. */
	function comeBack(): void {
		if (host) pressButton(host, CLOSES_RUN);
		aside = null;
	}

	function toggleMenu(): void {
		actions = actions || !host ? null : readActions(host, flushSync, !!page);
	}

	function run(action: ViewAction): void {
		actions = null;
		// Behind the page nobody would see the editor open.
		if (page?.edit && action.key === page.edit) return editInView();
		if (host && !runAction(host, action.key, flushSync, !!page)) {
			console.error('[timeline/full] the view no longer offers this action', action.key);
		}
	}

	function download(): void {
		if (host && page?.download && !runAction(host, page.download, flushSync, true)) {
			console.error('[timeline/full] the view offers no download', page.app);
		}
	}

	function report(): void {
		actions = null;
		onReport?.();
	}
</script>

<div
	class="full"
	class:beside
	data-testid={testId}
	data-full-frame
	data-theme={nav.dark ? 'dark' : undefined}
	transition:grow={{ from }}
>
	<header class="ftop">
		<button class="rb l" aria-label={S.back} data-testid="tl-full-back" onclick={back}>
			<Glyph name="ba" size={23} width={2.4} />{#if nav.device === 'laptop'}{S.back}{/if}
		</button>
		<div class="ti">
			{#if page}<AppDot app={page.app} size={26} />
			{:else if icon}<ProjectIcon icon={icon.icon} category={icon.category} />{/if}
			{#if page?.paper || page?.grid}<span><b data-testid="tl-full-title">{name}</b><small data-testid="tl-page-source">{page.source}</small></span>
			{:else}<b data-testid="tl-full-title">{name}</b>{/if}
		</div>
		{#if view.save && !page}
			<button class="save" disabled={view.save === 'busy'} data-testid="tl-full-save" onclick={() => host && pressSave(host)}
				>{S.save}</button
			>
		{/if}
		{#if page?.download}
			<button class="rb" aria-label={S.download} data-testid="tl-page-download" onclick={download}><Glyph name="dn" size={23} /></button>
		{/if}
		<button
			class="rb"
			aria-label={S.more}
			aria-expanded={!!actions}
			data-testid="tl-full-more"
			onclick={toggleMenu}
		>
			<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.6" stroke-linecap="round" aria-hidden="true"><path d="M5 12h.01M12 12h.01M19 12h.01" /></svg>
		</button>
	</header>

	<div class="view" class:behind={!!page} inert={!!page} bind:this={host} data-testid="tl-full-view">{@render children()}</div>
	{#if page}{#key page.id}<PageView bind:this={pageView} {page} {viewGo} onViewGo={goInView} onEdit={viewEdit && !viewEdit.busy ? editInView : undefined} {onTalk} />{/key}{/if}

	{#if steps.previous && !page}
		<button class="chv l" aria-label={S.previous} data-testid="tl-full-previous" onclick={() => host && pressStep(host, 'previous', flushSync)}
			><Glyph name="cl" size={26} width={2.4} /></button
		>
	{/if}
	{#if steps.next && !page}
		<button class="chv r" aria-label={S.next} data-testid="tl-full-next" onclick={() => host && pressStep(host, 'next', flushSync)}
			><Glyph name="cr" size={26} width={2.4} /></button
		>
	{/if}

	{#if actions}
		<button class="fveil" aria-label={S.closeMenu} data-testid="tl-full-veil" onclick={() => (actions = null)}></button>
		<div class="fmenu" role="menu" data-testid="tl-full-menu">
			{#each actions as action (action.key)}
				<button role="menuitem" data-testid="tl-full-action" data-action={action.key} disabled={action.disabled} onclick={() => run(action)}
					><Glyph name={action.glyph} size={22} />{action.label}</button
				>
			{/each}
			{#if page?.inView}
				<button role="menuitem" data-testid="tl-full-in-view" onclick={() => showView(true)}><Glyph name="li" size={22} />{page.inView}</button>
			{/if}
			{#if onReport}
				<button role="menuitem" data-testid="tl-full-report" onclick={report}><Glyph name="bu" size={22} />{S.report}</button>
			{/if}
			{#if !actions.length && !onReport && !page?.inView}<p>{S.nothingHere}</p>{/if}
		</div>
	{/if}
</div>

<style>
	.full {
		position: absolute;
		inset: 0;
		z-index: 20;
		display: flex;
		flex-direction: column;
		background: var(--bg);
		color: var(--ink);
		will-change: transform;
	}
	.ftop {
		flex: none;
		display: flex;
		align-items: center;
		gap: 6px;
		padding: 16px 14px 8px;
	}
	:global(.lap) .ftop {
		padding: 18px 26px 10px;
	}
	.rb {
		width: 44px;
		height: 44px;
		border-radius: 22px;
		background: var(--btn);
		color: var(--bi);
		display: grid;
		place-items: center;
		flex: none;
	}
	:global(.lap) .rb.l {
		width: auto;
		display: flex;
		align-items: center;
		gap: 6px;
		padding: 0 18px 0 14px;
		font-weight: 600;
	}
	.ti {
		flex: 1;
		min-width: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 9px;
	}
	.ti b {
		font-weight: 600;
		font-size: 17px;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.ti span {
		min-width: 0;
		display: grid;
		line-height: 1.2;
	}
	.ti small {
		font-size: 13.5px;
		font-weight: 400;
		color: var(--mut);
	}
	.save {
		flex: none;
		height: 44px;
		padding: 0 18px;
		border-radius: 22px;
		background: var(--ink);
		color: var(--bg);
		font-weight: 600;
	}
	.save:disabled {
		opacity: 0.6;
	}
	.view {
		flex: 1;
		min-height: 0;
		position: relative;
		/* The existing views bring high layers of their own; they stay below the menu and the arrows. */
		isolation: isolate;
	}
	/* Kept whole and in its size, unseen: More presses its buttons. */
	.behind {
		position: absolute;
		inset: 0;
		visibility: hidden;
		/* Some parts, like the note on a map, insist on being visible. */
		opacity: 0;
		pointer-events: none;
	}
	.behind :global(*) {
		visibility: hidden !important;
	}
	.beside {
		left: 420px;
		border-left: 1px solid var(--line);
	}
	/* The chat keeps the column it has beside a picture, so nothing in it moves then. */
	:global([data-testid='tl-card-screen']:has(> .beside) > header),
	:global([data-testid='tl-card-screen']:has(> .beside) > .room:not(:has(> .split))) {
		box-sizing: border-box;
		width: 420px;
	}
	.chv {
		position: absolute;
		top: 44%;
		width: 54px;
		height: 54px;
		border-radius: 50%;
		background: var(--btn);
		color: var(--bi);
		display: grid;
		place-items: center;
		z-index: 5;
	}
	.chv.l {
		left: 10px;
	}
	.chv.r {
		right: 10px;
	}
	:global(.lap) .chv.l {
		left: 34px;
	}
	:global(.lap) .chv.r {
		right: 34px;
	}
	.fveil {
		position: absolute;
		inset: 0;
		z-index: 29;
	}
	.fmenu {
		position: absolute;
		top: 66px;
		right: 14px;
		width: 236px;
		max-height: calc(100% - 80px);
		overflow-y: auto;
		z-index: 30;
		background: var(--card);
		border-radius: 24px;
		box-shadow: 0 18px 50px rgba(20, 28, 60, 0.32);
		padding: 8px;
	}
	:global(.lap) .fmenu {
		right: 26px;
	}
	.fmenu > button {
		display: flex;
		align-items: center;
		gap: 14px;
		width: 100%;
		min-height: 52px;
		padding: 0 14px;
		border-radius: 17px;
		font-weight: 500;
		font-size: 17px;
		color: var(--ink);
	}
	.fmenu > button:hover {
		background: var(--btn);
	}
	.fmenu > button:disabled {
		opacity: 0.5;
	}
	.fmenu > p {
		margin: 0;
		padding: 12px 14px;
		color: var(--mut);
	}

	/* The existing view inside: the page's own surface, no second bar, no banner, no field. */
	.view :global(.unified-embed-fullscreen-overlay) {
		--embed-content-background: var(--bg) !important;
		--embed-header-overlay-height: 0px;
		border-radius: 0;
		box-shadow: none;
		font-family: var(--tl-font);
	}
	/* Kept in the page, unseen: the header and the menu press its buttons. */
	.view :global(.embed-top-bar),
	.view :global(.embed-top-bar *) {
		visibility: hidden !important;
	}
	.view :global(.embed-top-bar) {
		position: absolute !important;
		pointer-events: none !important;
	}
	.view :global(.fixed-bottom:has(> [data-testid='embed-followup-composer'])) {
		display: none;
	}
	.view :global(.embed-header) {
		height: auto;
		min-height: 0;
		margin: 0;
		background: none;
		box-shadow: none;
		border-radius: 0;
		color: var(--mut);
	}
	.view :global(.embed-header :is(.embed-header-orbs, .deco-icon, .header-icon, .header-title, .nav-arrow)) {
		display: none;
	}
	.view :global(.embed-header .header-inner) {
		position: static;
		height: auto;
		min-height: 0;
		padding: 0 16px;
		background: none !important;
		box-shadow: none;
	}
	.view :global(.embed-header .header-center) {
		position: static;
		transform: none;
		padding: 0;
	}
	.view :global(.embed-header :is(.header-subtitle, .header-provenance)) {
		color: var(--mut);
		font-size: 14px;
		text-shadow: none;
	}
	.view :global(.embed-header .header-cta-area) {
		position: static;
		transform: none;
		display: flex;
		justify-content: center;
		padding: 10px 16px;
	}
	/* The code view is as wide as the screen and has its margins on top of that; here they are inside. */
	.view :global(.code-fullscreen-container) {
		width: auto;
	}
	.view :global(.code-fullscreen-container.with-header-cta) {
		margin-top: 12px;
	}
	/* The hours of an opened event need room for "10:00"; the small week view gives them 18 px and cuts them. */
	.view :global(.event-calendar .compact .calendar-week:not(.date-only)) {
		grid-template-columns: 36px repeat(7, minmax(0, 1fr));
	}
	.view :global(.embed-header-cta) {
		gap: 8px;
		font-family: inherit;
	}
	@media (prefers-reduced-motion: reduce) {
		.full {
			will-change: auto;
		}
	}
</style>
