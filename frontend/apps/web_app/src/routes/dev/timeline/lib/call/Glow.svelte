<!--
  Glow of the call bar: five soft shapes under the buttons (prototype `.glow`).
  User speaks: blue/violet. OpenMates speaks: all colours. Nobody: faint and slow (3.2 s).
  Shapes 1.05 to 1.7 s, colour change .55 s.
  iPhone cost: the prototype blurs the whole layer with `filter: blur(24px)` while the shapes
  move, which re-rasterises every frame. Here each shape is a soft radial gradient (the blur
  is baked into the picture), the motion is `transform` only and the colour change is a
  cross-fade of three stacked layers (`opacity` only), so the compositor does all the work.
-->
<script lang="ts">
	let { mood }: { mood: 'mine' | 'its' | 'calm' } = $props();
</script>

<div class="glow {mood}" aria-hidden="true" data-testid="tl-call-glow" data-mood={mood}>
	{#each [0, 1, 2, 3, 4] as n (n)}
		<i class="s s{n}"><b class="its"></b><b class="mine"></b><b class="calm"></b></i>
	{/each}
</div>

<style>
	.glow {
		position: absolute;
		left: -10%;
		right: -10%;
		bottom: -46px;
		height: 130px;
		pointer-events: none;
		opacity: 0.95;
		transition: opacity 0.5s;
		z-index: 1;
	}
	.glow.calm {
		opacity: 0.4;
	}
	:global(.tl-root.dark) .glow {
		opacity: 0.6;
	}
	:global(.tl-root.dark) .glow.calm {
		opacity: 0.3;
	}
	/* One shape: 38% wide, 86 px high, grown by the 24 px the prototype blur spreads. */
	.s {
		position: absolute;
		bottom: -24px;
		width: calc(38% + 48px);
		height: 134px;
		margin-left: -24px;
		transform-origin: 50% 82%;
		animation: gl 1.7s ease-in-out infinite alternate;
		will-change: transform;
	}
	.s0 { left: 0; }
	.s1 { left: 17%; animation-delay: -0.5s; animation-duration: 1.3s; }
	.s2 { left: 32%; animation-delay: -1.1s; animation-duration: 1.05s; }
	.s3 { left: 49%; animation-delay: -0.8s; animation-duration: 1.45s; }
	.s4 { left: 65%; animation-delay: -0.2s; }
	.calm .s {
		animation-duration: 3.2s;
	}
	.s b {
		position: absolute;
		inset: 0;
		border-radius: 50%;
		background: radial-gradient(closest-side, var(--c) 38%, transparent 100%);
		opacity: 0;
		transition: opacity 0.55s;
	}
	.its .s b.its,
	.mine .s b.mine,
	.calm .s b.calm {
		opacity: 1;
	}
	.s0 b.its { --c: var(--g-its-1, #c7a3ee); }
	.s1 b.its { --c: var(--g-its-2, #80c8f5); }
	.s2 b.its { --c: var(--g-its-3, #6f95f5); }
	.s3 b.its { --c: var(--g-its-4, #ff8fa3); }
	.s4 b.its { --c: var(--g-its-5, #ffcc73); }
	.s0 b.mine, .s4 b.mine { --c: var(--g-mine-1, #8b7cf0); }
	.s1 b.mine, .s3 b.mine { --c: var(--g-mine-2, #5a85eb); }
	.s2 b.mine { --c: var(--g-mine-3, #4867cd); }
	.s b.calm { --c: var(--g-calm, #8fa8ee); }
	@keyframes gl {
		from { transform: scaleY(0.55); }
		to { transform: scaleY(1.25); }
	}
	@media (prefers-reduced-motion: reduce) {
		.s { animation: none; }
	}
</style>
