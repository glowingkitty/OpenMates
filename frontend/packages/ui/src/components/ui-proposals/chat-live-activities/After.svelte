<script lang="ts">
	import { onDestroy } from 'svelte';
	import { ChevronRight } from '@lucide/svelte';
	import stopIcon from '@openmates/ui/static/icons/stop_processing.svg?url';
	import {
		getCategoryGradientColors,
		getFallbackIconForCategory,
		getLucideIcon
	} from '../../../utils/categoryUtils';

	type Scenario = 'local' | 'remote';
	type Display = 'lock' | 'expanded';

	interface Props {
		initialScenario: Scenario;
	}

	interface RunningChat {
		id: string;
		title: string;
		category: string;
		status: string;
		waiting: boolean;
		elapsed: string;
	}

	let { initialScenario }: Props = $props();

	const chats: RunningChat[] = [
		{ id: 'release', title: 'Release notes', category: 'software_development', status: 'Writing', waiting: false, elapsed: '1:26' },
		{ id: 'kitchen', title: 'Kitchen renovation', category: 'maker_prototyping', status: 'Waiting for you', waiting: true, elapsed: '2:14' },
		{ id: 'lisbon', title: 'Lisbon itinerary', category: 'general_knowledge', status: 'Using Web search', waiting: false, elapsed: '0:54' },
		{ id: 'budget', title: 'Monthly budget', category: 'finance', status: 'Waiting for you', waiting: true, elapsed: '4:03' },
		{ id: 'club', title: 'Book club questions', category: 'life_coach_psychology', status: 'Thinking', waiting: false, elapsed: '0:18' }
	];
	const confirmMilliseconds = 4000;

	let scenario = $state<Scenario>('local');
	let localDetailsAvailable = $state(true);
	let stopped = $state<string[]>([]);
	let armed = $state<{ id: string; expiresAt: number } | null>(null);
	let armTimer: ReturnType<typeof setTimeout> | undefined;
	let feedback = $state('');
	let ordered = $derived(chats.filter((chat) => !stopped.includes(chat.id)).toSorted((a, b) => Number(b.waiting) - Number(a.waiting)));
	let waitingCount = $derived(ordered.filter((chat) => chat.waiting).length);
	let countLabel = $derived(`${ordered.length} running ${ordered.length === 1 ? 'chat' : 'chats'}`);
	let countDescription = $derived(waitingCount ? `${countLabel}, ${waitingCount} waiting for you` : countLabel);

	$effect.pre(() => selectScenario(initialScenario));
	onDestroy(disarm);

	function disarm() {
		clearTimeout(armTimer);
		armed = null;
	}

	function selectScenario(value: Scenario) {
		disarm();
		scenario = value;
		localDetailsAvailable = value === 'local';
		stopped = [];
		feedback = '';
	}

	function openChat(chat: RunningChat) {
		disarm();
		if (!localDetailsAvailable) {
			localDetailsAvailable = true;
			feedback = 'Preview: opens Running chats. Titles and icons appear after the phone reads the signed-in chat list.';
			return;
		}
		feedback = `Preview: opens ${chat.title} after sign-in and chat access checks.`;
	}

	function openAll() {
		disarm();
		localDetailsAvailable = true;
		feedback = 'Preview: opens Running chats.';
	}

	function stopChat(chat: RunningChat) {
		if (!localDetailsAvailable) return;
		if (armed?.id === chat.id && Date.now() < armed.expiresAt) {
			disarm();
			stopped = [...stopped, chat.id];
			feedback = `Preview: ${chat.title} stopped after authentication and server confirmation.`;
			return;
		}
		disarm();
		armed = { id: chat.id, expiresAt: Date.now() + confirmMilliseconds };
		feedback = '';
		armTimer = setTimeout(disarm, confirmMilliseconds);
	}
</script>

{#snippet categoryIcon(category: string | null)}
	{@const colors = category ? getCategoryGradientColors(category) : null}
	{@const Icon = getLucideIcon(category ? getFallbackIconForCategory(category) : 'help-circle')}
	<span
		class="category-circle"
		style:background={colors ? `linear-gradient(135deg, ${colors.start}, ${colors.end})` : undefined}
		aria-hidden="true"
	><Icon size={16} /></span>
{/snippet}

{#snippet meter()}
	<span class="count" aria-hidden="true">{ordered.length}</span>
	{#if waitingCount}<span class="attention-dot" aria-hidden="true"></span>{/if}
{/snippet}

{#snippet rows(display: Display, limit: number)}
	<ul class="chat-list" aria-label="Running parent chats">
		{#each ordered.slice(0, limit) as chat, index (chat.id)}
			{@const title = localDetailsAvailable ? chat.title : `Chat ${index + 1}`}
			{@const confirming = armed?.id === chat.id}
			<li class="chat-row" class:waiting={chat.waiting} data-testid={`${display}-row-${chat.id}`}>
				{@render categoryIcon(localDetailsAvailable ? chat.category : null)}
				<div class="chat-copy">
					<span class="chat-title">{title}</span>
					<span class="chat-status" class:confirming aria-live={confirming ? 'polite' : undefined}>
						{confirming ? 'Tap again to stop' : chat.status}
					</span>
				</div>
				<time aria-label={'Elapsed ' + chat.elapsed}>{chat.elapsed}</time>
				<button
					class="row-button stop"
					class:armed={confirming}
					type="button"
					data-testid={`${display}-stop-${chat.id}`}
					aria-label={confirming ? `Tap again to stop ${title}` : `Stop ${title}`}
					disabled={!localDetailsAvailable}
					onclick={() => stopChat(chat)}
				><img src={stopIcon} alt="" /></button>
				<button
					class="row-button open"
					type="button"
					data-testid={`${display}-open-${chat.id}`}
					aria-label={`Open ${title}`}
					onclick={() => openChat(chat)}
				><span class="view-icon" aria-hidden="true"></span></button>
			</li>
		{/each}
	</ul>
	{#if ordered.length > limit}
		<button class="overflow" type="button" data-testid={`${display}-overflow`} onclick={openAll}>
			+{ordered.length - limit} more <ChevronRight size={13} aria-hidden="true" />
		</button>
	{:else if ordered.length === 0}
		<p class="empty">All chats finished</p>
	{/if}
{/snippet}

<section class="review" aria-label="Live Activities design preview" data-testid="live-activities-preview">
	<h2>Running chats</h2>
	<div class="scenarios" role="group" aria-label="Where the activity started">
		<button type="button" data-testid="live-scenario-local" aria-pressed={scenario === 'local'} onclick={() => selectScenario('local')}>On this iPhone</button>
		<button type="button" data-testid="live-scenario-remote" aria-pressed={scenario === 'remote'} onclick={() => selectScenario('remote')}>Another device</button>
	</div>
	<p class="definition"><strong>Waiting for you</strong> means the chat finished its turn with a question or choice for you, or needs your approval. Other active chats count as running.</p>

	<section class="surface" aria-label="Lock Screen">
		<h3>Lock Screen</h3>
		<div class="lock-screen activity" data-testid="live-lock-screen">
			{@render rows('lock', 3)}
		</div>
	</section>

	<div class="island-pair">
		<section class="surface" aria-label="Compact Dynamic Island">
			<h3>Compact Island</h3>
			<button type="button" class="island compact" aria-label={countDescription + ' · Open Running chats'} onclick={openAll} data-testid="live-compact">
				<span class="compact-side"><span class="mate-mark" aria-hidden="true"></span></span>
				<span class="sensor" aria-hidden="true"></span>
				<span class="compact-side">{@render meter()}</span>
			</button>
		</section>
		<section class="surface" aria-label="Minimal Dynamic Island">
			<h3>Minimal Island</h3>
			<button type="button" class="island minimal" aria-label={countDescription + ' · Open Running chats'} onclick={openAll} data-testid="live-minimal">
				{@render meter()}
			</button>
		</section>
	</div>

	<section class="surface" aria-label="Expanded Dynamic Island">
		<h3>Expanded Island</h3>
		<div class="island expanded activity" data-testid="live-expanded">
			<div class="island-bar"><span class="mate-mark" aria-hidden="true"></span><span class="sensor" aria-hidden="true"></span><span class="expanded-count">{@render meter()}<span class="sr-only">{countDescription}</span></span></div>
			{@render rows('expanded', 2)}
		</div>
	</section>

	<section class="surface" aria-label="Apple Watch Smart Stack">
		<h3>Watch Smart Stack</h3>
		<button class="watch island" type="button" aria-label={countDescription + ' · Open Running chats'} onclick={openAll} data-testid="live-watch">
			<span class="watch-total"><span class="mate-mark" aria-hidden="true"></span>{countLabel}</span>
			{#if waitingCount}<span class="watch-waiting"><span class="attention-dot"></span>{waitingCount} waiting for you</span>{/if}
		</button>
	</section>

	{#if feedback}<p class="feedback" role="status">{feedback}</p>{/if}

	<details open>
		<summary>Design decisions</summary>
		<p><strong>One activity for all running parent chats.</strong> Chats waiting for you come first and get a highlight. The Lock Screen shows the first three rows within 160 pt. The expanded Island shows the first two. “+N more” opens the full list, including any waiting chats below the fold. The compact and minimal Island show the total and an amber dot when someone needs you.</p>
		<p><strong>Use the sidebar row and composer controls.</strong> The title, category colour, 28 pt icon and status line follow the existing chat entry. The far-right eye opens the chat. The red Stop glyph beside it arms only that row for four seconds. A second tap requests a stop after authentication. CarPlay shows the status without working buttons.</p>
		<p><strong>Chat details stay on the phone.</strong> ActivityKit pushes carry phase, timing and the approved app-skill label when relevant. The phone adds titles and category artwork after reading the signed-in chat list. Before it can resolve a row to a chat, Open takes you to the running list and Stop is unavailable.</p>
		<p><strong>Bound what goes through APNs.</strong> The activity shows the leading rows and total even when the complete list would exceed the 4 KB payload limit. The phone opens the full list on demand. State changes drive updates, and an eligible activity is renewed near eight hours. <a href="https://developer.apple.com/design/human-interface-guidelines/live-activities" target="_blank" rel="noreferrer">Apple layout guidance</a></p>
	</details>
</section>

<style>
	.review {
		--island-background: #09090a; /* Fixed iOS system surface */
		--island-text: #f5f5f7; /* Fixed system foreground on the Island */
		--island-muted: #c7c7cc; /* Fixed system secondary label on the Island */
		box-sizing: border-box;
		width: 100%;
		min-width: 0;
		max-width: 420px;
		margin-inline: auto;
		padding: 14px 12px 20px;
		color: var(--color-font-primary);
		font-family: var(--font-primary, system-ui, sans-serif);
	}
	h2 { margin: 0 0 10px; font-size: 1.25rem; }
	h3 { margin: 0 0 5px; font-size: 0.75rem; font-weight: 600; color: var(--color-font-tertiary); }
	button { min-width: 0; height: auto; margin: 0; padding: 0; border: 0; filter: none; font: inherit; }
	button:focus-visible, summary:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 3px; }
	.scenarios { display: flex; flex-wrap: wrap; gap: 5px; }
	.scenarios button {
		border: 1px solid var(--color-grey-30);
		background: var(--color-grey-0);
		color: inherit;
		border-radius: 999px;
		padding: 6px 9px;
		font-size: 0.75rem;
	}
	.scenarios button[aria-pressed='true'] { background: var(--gradient-primary); color: var(--island-text); border-color: transparent; }
	.definition, .feedback { margin: 8px 0 0; font-size: 0.75rem; line-height: 1.42; }
	.surface { margin-top: 12px; }
	.activity { box-sizing: border-box; width: min(100%, 371px); padding: 4px 6px; }
	.lock-screen { border: 1px solid var(--color-grey-30); border-radius: 23px; background: var(--color-grey-0); }
	.chat-list { list-style: none; margin: 0; padding: 0; }
	.chat-row {
		box-sizing: border-box;
		display: flex;
		align-items: center;
		min-width: 0;
		gap: 5px;
		height: 41px;
		margin: 0;
		padding: 1px 5px 1px 7px;
		border-radius: 13px;
	}
	.chat-row.waiting { background: var(--color-warning-bg); }
	.chat-row + .chat-row { margin-top: 1px; }
	.category-circle {
		box-sizing: border-box;
		display: grid;
		place-items: center;
		flex: 0 0 28px;
		width: 28px;
		height: 28px;
		border-radius: 50%;
		border: 2px solid var(--color-grey-0);
		color: var(--island-text);
		background: var(--color-grey-40);
		box-shadow: 0 2px 4px rgb(0 0 0 / 10%);
		margin-right: 7px;
	}
	.island .category-circle { border-color: var(--island-background); }
	.chat-copy { flex: 1; min-width: 0; }
	.chat-title, .chat-status { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
	.chat-title { font-size: var(--font-size-p); font-weight: 500; line-height: 1.12; }
	.chat-status { margin-top: 2px; font-size: 0.75rem; line-height: 1.14; color: var(--color-font-tertiary); }
	.waiting .chat-status { font-weight: 650; }
	.island .chat-status, .island time { color: var(--island-muted); }
	.chat-status.confirming { color: var(--color-error); font-weight: 650; }
	time { flex: none; font-size: 0.6875rem; color: var(--color-font-tertiary); font-variant-numeric: tabular-nums; }
	.row-button {
		box-sizing: border-box;
		display: grid;
		place-items: center;
		flex: 0 0 30px;
		width: 30px;
		height: 30px;
		border-radius: 50%;
	}
	.row-button.open { background: var(--color-button-primary); color: var(--color-font-button); }
	.row-button.open:hover { background: var(--color-button-primary-hover); }
	.view-icon {
		width: 18px;
		height: 18px;
		background: currentColor;
		mask: url('@openmates/ui/static/icons/visible.svg') center / contain no-repeat;
	}
	.row-button.stop { background: transparent; }
	.row-button.stop img { width: 28px; height: 28px; }
	.row-button.stop.armed { background: var(--color-error-light); outline: 1px solid var(--color-error); }
	.overflow {
		display: flex;
		align-items: center;
		justify-content: flex-end;
		gap: 2px;
		width: 100%;
		height: 21px;
		padding-inline: 8px;
		border-radius: 9px;
		background: transparent;
		color: inherit;
		font-size: 0.75rem;
		font-weight: 650;
	}
	.overflow:hover { background: var(--color-grey-20); }
	.island .overflow:hover { background: color-mix(in srgb, var(--island-text) 14%, var(--island-background)); }
	.empty { margin: 0; padding: 12px; font-size: 0.875rem; }
	.island, .island:hover, .island:active { background: var(--island-background); color: var(--island-text); }
	.island-pair { display: flex; flex-wrap: wrap; gap: 20px; }
	.compact, .minimal {
		height: 36.67px;
		display: flex;
		align-items: center;
		justify-content: center;
		border-radius: 999px;
	}
	.compact-side { width: 52.33px; display: flex; align-items: center; justify-content: center; gap: 5px; }
	.sensor { width: 72px; height: 18px; border-radius: 999px; background: color-mix(in srgb, var(--island-text) 6%, var(--island-background)); }
	.minimal { width: 36.67px; gap: 3px; }
	.mate-mark {
		display: inline-block;
		width: 16px;
		height: 16px;
		background: var(--island-text);
		mask: url('@openmates/ui/static/icons/mate.svg') center / contain no-repeat;
	}
	.count { font-size: 0.8125rem; font-weight: 700; font-variant-numeric: tabular-nums; }
	.attention-dot { display: inline-block; flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--color-warning); }
	.expanded { border-radius: 29px; padding: 5px 8px; }
	.island-bar { height: 26px; display: flex; align-items: center; justify-content: space-between; padding-inline: 10px; }
	.expanded-count { display: flex; align-items: center; gap: 5px; }
	.watch {
		box-sizing: border-box;
		display: grid;
		align-content: center;
		justify-content: start;
		gap: 5px;
		width: 152px;
		height: 69.5px;
		padding: 7px 10px;
		border-radius: 15px;
		font-size: 0.75rem;
	}
	.watch-total, .watch-waiting { display: flex; align-items: center; gap: 5px; }
	.watch-waiting { font-size: 0.6875rem; color: var(--island-muted); }
	.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
	details { margin-top: 13px; border-top: 1px solid var(--color-grey-30); padding-top: 8px; }
	summary { font-size: 0.875rem; font-weight: 650; cursor: pointer; }
	details p { margin: 6px 0 0; font-size: 0.75rem; line-height: 1.45; color: var(--color-font-tertiary); }
	@media (max-width: 360px) {
		.chat-row { padding-inline: 4px; gap: 4px; }
		.category-circle { margin-right: 2px; }
	}
</style>
