<script lang="ts">
	import matePortrait from '@openmates/ui/static/images/mates/maker_prototyping.jpeg?url';

	type Scenario = 'local' | 'remote' | 'overflow';
	type Phase = 'thinking' | 'writing' | 'skill' | 'waiting' | 'done' | 'failed' | 'stopped';

	interface Props {
		initialScenario: Scenario;
	}

	let { initialScenario }: Props = $props();

	const scenarios = [
		{ id: 'local', label: 'On this iPhone' },
		{ id: 'remote', label: 'Another device' },
		{ id: 'overflow', label: 'Many chats' }
	] as const;

	const phases = {
		thinking: { label: 'Thinking', symbol: '…', elapsed: '0:18' },
		writing: { label: 'Writing', symbol: '✎', elapsed: '1:26' },
		skill: { label: 'Using an app skill', symbol: '↗', elapsed: '0:54' },
		waiting: { label: 'Waiting for you', symbol: '!', elapsed: '2:14' },
		done: { label: 'Done', symbol: '✓', elapsed: '3:06' },
		failed: { label: 'Failed', symbol: '!', elapsed: '1:47' },
		stopped: { label: 'Stopped', symbol: '■', elapsed: '2:14' }
	};

	let scenario = $state<Scenario>('local');
	let phase = $state<Phase>('waiting');
	let revealed = $state(false);
	let feedback = $state('');

	$effect.pre(() => selectScenario(initialScenario));

	let summary = $derived(scenario === 'overflow');
	let named = $derived(scenario === 'local' || revealed);
	let title = $derived(summary ? '3 more chats running' : named ? 'Kitchen renovation' : 'Chat running');
	let status = $derived(summary ? '1 waiting for you' : phases[phase].label);
	let elapsed = $derived(phases[phase].elapsed);
	let terminal = $derived(phase === 'done' || phase === 'failed' || phase === 'stopped');
	let detail = $derived(phase === 'skill' && !summary ? 'Web search' : '');
	let openLabel = $derived(summary ? 'View chats' : phase === 'waiting' ? 'Open to reply' : 'Open chat');

	function selectScenario(value: Scenario) {
		scenario = value;
		phase = value === 'remote' ? 'skill' : 'waiting';
		feedback = '';
		revealed = false;
	}

	function openChat() {
		if (scenario === 'remote') revealed = true;
		feedback = summary
			? 'Preview: opens your running chats.'
			: 'Preview: opens Kitchen renovation after sign-in and chat access checks.';
	}

	function stopChat() {
		phase = 'stopped';
		feedback = 'Preview: ends this run after iPhone authentication and server confirmation.';
	}
</script>

{#snippet avatar(size: 'card' | 'small')}
	<span class="avatar {size}" aria-hidden="true">
		{#if named && !summary}
			<img src={matePortrait} alt="" />
		{:else}
			<span class="mate-mark"></span>
		{/if}
	</span>
{/snippet}

{#snippet signal()}
	<span class="signal" class:attention={phase === 'waiting' || summary} class:failed={phase === 'failed'} aria-hidden="true">
		{summary ? '+3' : phases[phase].symbol}
	</span>
{/snippet}

{#snippet buttons()}
	<div class="actions">
		<button class="open" type="button" onclick={openChat}>{openLabel} <span aria-hidden="true">↗</span></button>
		{#if !terminal && !summary}
			<button class="stop" type="button" onclick={stopChat}>Stop</button>
		{/if}
	</div>
{/snippet}

<section class="review" aria-label="Live Activities design preview" data-testid="live-activities-preview">
	<h2>Live Activities</h2>
	<div class="scenarios" role="group" aria-label="Where the chat is running">
		{#each scenarios as option}
			<button type="button" data-testid={`live-scenario-${option.id}`} aria-pressed={scenario === option.id} onclick={() => selectScenario(option.id)}>
				{option.label}
			</button>
		{/each}
	</div>

	{#if !summary}
		<label class="state-picker">
			Chat state
			<select data-testid="live-chat-state" bind:value={phase} onchange={() => (feedback = '')}>
				{#each Object.entries(phases) as [id, state]}
					<option value={id}>{state.label}</option>
				{/each}
			</select>
		</label>
	{/if}

	<section class="surface" aria-label="Lock Screen">
		<h3>Lock Screen</h3>
		<div class="lock-screen activity" data-testid="live-lock-screen">
			<div class="identity">
				{@render avatar('card')}
				<div class="copy">
					<strong>{title}</strong>
					<div class="status">{@render signal()} <span>{status}</span></div>
					{#if detail}<div class="detail">{detail}</div>{/if}
				</div>
				{#if !summary}<time aria-label={'Elapsed ' + elapsed}>{elapsed}</time>{/if}
			</div>
			{@render buttons()}
		</div>
	</section>

	<div class="island-pair">
		<section class="surface" aria-label="Compact Dynamic Island">
			<h3>Compact Island</h3>
			<button type="button" class="island compact" aria-label={status + ' · Open activity'} onclick={openChat} data-testid="live-compact">
				<span class="compact-side">{@render avatar('small')}</span>
				<span class="sensor" aria-hidden="true"></span>
				<span class="compact-side compact-status">{#if summary || phase === 'waiting' || terminal}{@render signal()}{:else}<time>{elapsed}</time>{/if}</span>
			</button>
		</section>
		<section class="surface" aria-label="Minimal Dynamic Island">
			<h3>Minimal Island</h3>
			<button type="button" class="island minimal" aria-label={status + ' · Open activity'} onclick={openChat} data-testid="live-minimal">
				{@render signal()}
			</button>
		</section>
	</div>

	<section class="surface" aria-label="Expanded Dynamic Island">
		<h3>Expanded Island</h3>
		<div class="island expanded activity" data-testid="live-expanded">
			<div class="island-bar">
				{@render avatar('small')}
				<span class="sensor" aria-hidden="true"></span>
				{#if !summary}<time aria-label={'Elapsed ' + elapsed}>{elapsed}</time>{:else}{@render signal()}{/if}
			</div>
			<div class="copy">
				<strong>{title}</strong>
				<div class="status">{@render signal()} <span>{status}</span>{#if detail}<span class="detail"> · {detail}</span>{/if}</div>
			</div>
			{@render buttons()}
		</div>
	</section>

	<section class="surface watch-surface" aria-label="Apple Watch Smart Stack">
		<h3>Watch Smart Stack</h3>
		<button class="watch island" type="button" aria-label={title + ', ' + status + ' · Open activity'} onclick={openChat} data-testid="live-watch">
			<span class="watch-top">{@render avatar('small')}{#if !summary}<time>{elapsed}</time>{:else}{@render signal()}{/if}</span>
			<span class="copy"><strong>{title}</strong><span class="status">{@render signal()} <span>{status}</span></span></span>
		</button>
	</section>

	{#if feedback}<p class="feedback" role="status">{feedback}</p>{/if}

	<details open>
		<summary>Design decisions</summary>
		<p><strong>One activity per parent chat.</strong> A separate card gives each chat a direct tap target without trying to fit several titles into a 160 pt card. OpenMates aims for up to three chat activities per phone. With four or more chats, the two highest-priority chats keep their own cards and a third card counts the rest. Chats waiting for you rank first. iOS chooses what it can show alongside other apps.</p>
		<p><strong>Remote starts stay useful.</strong> “Chat running” appears immediately when APNs delivers the start. The next time the phone can read the chat, it fills in the title and mate artwork locally when preview settings and chat privacy allow it. APNs receives phase, an approved app-skill label, and timing. The proposed random activity reference lets the signed-in phone find the chat without putting a chat ID, title, artwork or message text in the push. The complete payload stays below Apple’s 4 KB limit.</p>
		<p><strong>Tap to open. Stop requires authentication.</strong> Open to reply takes you to the chat. Preset answers and voice replies stay in the chat. CarPlay shows status and timing while the system disables buttons.</p>
		<p><strong>Update when the state changes.</strong> The system renders elapsed time. The server coalesces routine changes and prioritizes waiting and terminal updates. A run still eligible near Apple’s eight-hour limit gets a new activity with its original start time. The final state is shown briefly.</p>
		<p class="calibration">iPhone cards target 371 pt wide and at most 160 pt high. Compact sides are 52.33 × 36.67 pt, the minimal bubble is 36.67 pt, and the smallest Watch card is 152 × 69.5 pt. The simulator will verify native layout after approval. <a href="https://developer.apple.com/design/human-interface-guidelines/live-activities" target="_blank" rel="noreferrer">Apple layout guidance</a></p>
	</details>
</section>

<style>
	.review {
		--island-background: #09090a; /* iOS Dynamic Island system surface */
		--island-text: #f5f5f7; /* Light system text on the fixed dark surface */
		--island-muted: #c7c7cc; /* Secondary system label on the fixed dark surface */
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
	button, select { font: inherit; }
	button {
		cursor: pointer;
		min-width: 0;
		height: auto;
		margin: 0;
		filter: none;
	}
	button:focus-visible, select:focus-visible, summary:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 3px; }
	.scenarios { display: flex; flex-wrap: wrap; gap: 5px; }
	.scenarios button, select {
		border: 1px solid var(--color-grey-30);
		background: var(--color-grey-0);
		color: inherit;
		border-radius: 999px;
		padding: 6px 9px;
		font-size: 0.75rem;
	}
	.scenarios button[aria-pressed='true'] { background: var(--gradient-primary); color: var(--island-text); border-color: transparent; }
	.state-picker { display: flex; align-items: center; gap: 9px; margin-top: 8px; font-size: 0.75rem; }
	.surface { margin-top: 11px; }
	.activity { box-sizing: border-box; width: min(100%, 371px); padding: 10px 12px; }
	.lock-screen {
		border: 1px solid var(--color-grey-30);
		border-radius: 23px;
		background: var(--color-grey-20);
	}
	.identity { display: flex; align-items: flex-start; gap: 9px; }
	.copy { flex: 1; min-width: 0; }
	.copy strong, .detail { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.copy strong { font-size: 0.9375rem; line-height: 1.3; }
	.status { display: flex; align-items: center; gap: 4px; min-width: 0; font-size: 0.75rem; color: var(--color-font-tertiary); }
	.detail { font-size: 0.6875rem; color: var(--color-font-tertiary); }
	time { flex: none; font-variant-numeric: tabular-nums; font-size: 0.8125rem; line-height: 1.3; }
	.avatar { display: grid; place-items: center; flex: none; overflow: hidden; border-radius: 50%; background: var(--gradient-primary); }
	.avatar.card { width: 35px; height: 35px; }
	.avatar.small { width: 23px; height: 23px; }
	.avatar img { width: 100%; height: 100%; object-fit: cover; }
	.mate-mark {
		width: 60%;
		aspect-ratio: 1;
		background: var(--island-text);
		mask: url('@openmates/ui/static/icons/mate.svg') center / contain no-repeat;
	}
	.signal { display: inline-grid; place-items: center; flex: none; min-width: 13px; font-weight: 700; line-height: 1; }
	.signal.attention { color: var(--color-warning); }
	.signal.failed { color: var(--color-error); }
	.actions { display: flex; gap: 8px; margin-top: 7px; }
	.actions button {
		min-height: 44px;
		padding: 5px 13px;
		border: 0;
		border-radius: 999px;
		font-size: 0.75rem;
		font-weight: 600;
	}
	.actions .open { background: var(--gradient-primary); color: var(--island-text); flex: 1; }
	.actions .stop { background: var(--color-grey-0); color: var(--color-font-primary); }
	.island, .island:hover, .island:active { border: 0; background: var(--island-background); color: var(--island-text); }
	.island .status, .island .detail { color: var(--island-muted); }
	.island .stop { background: color-mix(in srgb, var(--island-text) 16%, var(--island-background)); color: var(--island-text); }
	.island-pair { display: flex; flex-wrap: wrap; gap: 22px; }
	.compact, .minimal {
		height: 36.67px;
		display: flex;
		align-items: center;
		justify-content: center;
		border-radius: 999px;
		padding: 0;
	}
	.compact-side { width: 52.33px; display: grid; place-items: center; }
	.sensor { width: 72px; height: 18px; border-radius: 999px; background: color-mix(in srgb, var(--island-text) 6%, var(--island-background)); }
	.minimal { width: 36.67px; }
	.expanded { border-radius: 31px; }
	.expanded .copy { padding-inline: 5px; }
	.island-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 4px; }
	.island-bar > :first-child { margin-left: 5px; }
	.island-bar > :last-child { min-width: 28px; text-align: right; }
	.watch {
		box-sizing: border-box;
		display: flex;
		flex-direction: column;
		justify-content: space-between;
		text-align: left;
		width: 152px;
		height: 69.5px;
		padding: 5px 8px;
		border-radius: 15px;
	}
	.watch .copy { flex: none; width: 100%; }
	.watch strong { font-size: 0.75rem; }
	.watch .status, .watch time { font-size: 0.625rem; }
	.watch-top { display: flex; align-items: center; justify-content: space-between; width: 100%; }
	.watch-top .avatar { width: 17px; height: 17px; }
	.feedback { margin: 8px 0 0; font-size: 0.75rem; }
	details { margin-top: 13px; border-top: 1px solid var(--color-grey-30); padding-top: 8px; }
	summary { font-size: 0.875rem; font-weight: 650; cursor: pointer; }
	details p { margin: 6px 0 0; font-size: 0.75rem; line-height: 1.45; color: var(--color-font-tertiary); }
	.calibration { font-variant-numeric: tabular-nums; }
</style>
