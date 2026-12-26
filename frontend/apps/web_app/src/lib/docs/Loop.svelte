<!--
  Loop: the short moving picture on top of a page, built from the same parts as the examples in the text.
  Its scenes follow each other with plain CSS. A tap stops it. With reduced motion Art stands here instead.
-->
<script lang="ts">
	import AppDot from './AppDot.svelte';
	import Bubble from './Bubble.svelte';
	import Icon from './Icon.svelte';
	import Show from './Show.svelte';
	import type { Loop } from './pictures';

	let { loop }: { loop: Loop } = $props();
	let stopped = $state(false);
</script>

<button
	class="loop"
	class:stopped
	class:three={loop.scenes.length === 3}
	type="button"
	style:--all="{loop.scenes.length * 2}s"
	aria-pressed={stopped}
	aria-label="{loop.words} Tap to {stopped ? 'go on' : 'stop'}."
	onclick={() => (stopped = !stopped)}
	data-testid="docs-loop"
>
	{#each loop.scenes as scene, i (i)}
		<span class="scene" style:--at="{i * 2}s" aria-hidden="true" data-testid="docs-scene">
			{#if scene.over}<small>{scene.over}</small>{/if}
			{#if scene.kind === 'show'}
				<Show name={scene.name} />
			{:else if scene.kind === 'mine'}
				<Bubble mine ground="var(--card)">{scene.words}</Bubble>
			{:else if scene.kind === 'keep'}
				<span class="card"><Icon name="heart" size={19} />Remember this?<b>Save</b></span>
			{:else if scene.kind === 'answer'}
				<Bubble>{scene.words}</Bubble>
				{#if scene.used}<span class="used"><Icon name="heart" size={15} />{scene.used}</span>{/if}
			{:else if scene.kind === 'call'}
				<span class="card call"><span class="words">{#if scene.app}<AppDot app={scene.app} icon={scene.app} size={24} />{/if}{scene.words}</span><i class="glow"></i></span>
			{/if}
		</span>
	{/each}
</button>

<style>
	.loop {
		display: grid;
		place-items: center;
		width: 100%;
		height: 100%;
		padding: 0 22px;
		border: 0;
		background: none;
		color: var(--ink);
		font: inherit;
		text-align: left;
		cursor: pointer;
	}
	.scene {
		grid-area: 1 / 1;
		display: grid;
		justify-items: center;
		gap: 9px;
		max-width: 100%;
		opacity: 0;
		animation: four var(--all) var(--at) infinite backwards;
	}
	.three .scene {
		animation-name: three;
	}
	/* The first one stands there at once, so the picture is never empty. */
	.scene:first-child {
		animation-delay: calc(var(--all) * -0.03);
	}
	.stopped .scene,
	.stopped .glow {
		animation-play-state: paused;
	}
	small {
		color: var(--mut);
		font-weight: 600;
		font-size: 14px;
		line-height: 1.4;
	}
	.card {
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 11px 13px 11px 16px;
		border-radius: 20px;
		background: var(--card);
		box-shadow: var(--sh);
		font-weight: 600;
		font-size: 15.5px;
		line-height: 1.4;
	}
	.card > :global(i:first-child),
	.used :global(i) {
		color: var(--bi);
	}
	.card b {
		padding: 6px 14px;
		border-radius: 99px;
		background: var(--grad);
		color: #fff;
		font-weight: 600;
		font-size: 14.5px;
	}
	.used {
		display: flex;
		align-items: center;
		gap: 6px;
		color: var(--mut);
		font-size: 13.5px;
		line-height: 1.4;
	}
	.call {
		position: relative;
		align-items: flex-start;
		width: 262px;
		height: 128px;
		overflow: hidden;
	}
	.words {
		display: flex;
		align-items: center;
		gap: 9px;
	}
	.glow {
		position: absolute;
		inset: auto -8% -34px;
		height: 92px;
		background:
			radial-gradient(closest-side, #80c8f5, transparent) 0 0 / 40% 100% no-repeat,
			radial-gradient(closest-side, #6f95f5, transparent) 38% 0 / 42% 100% no-repeat,
			radial-gradient(closest-side, #ff8fa3, transparent) 72% 0 / 40% 100% no-repeat,
			radial-gradient(closest-side, #ffcc73, transparent) 100% 0 / 36% 100% no-repeat;
		animation: speak 1s ease-in-out infinite alternate;
	}
	@keyframes three {
		0% {
			opacity: 0;
			transform: translateY(8px);
		}
		3%,
		31% {
			opacity: 1;
			transform: none;
		}
		34%,
		100% {
			opacity: 0;
		}
	}
	@keyframes four {
		0% {
			opacity: 0;
			transform: translateY(8px);
		}
		3%,
		23% {
			opacity: 1;
			transform: none;
		}
		26%,
		100% {
			opacity: 0;
		}
	}
	@keyframes speak {
		from {
			opacity: 0.55;
			transform: translateY(10px) scaleX(0.96);
		}
		to {
			opacity: 0.95;
			transform: none;
		}
	}
</style>
