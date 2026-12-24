<!--
  Toast: one short message on top of the screen (prototype `.toast`), e.g. "Sent to the
  chat" or "Calls: not built yet". Errors use the needs-you colour and stay longer.
  While a sheet lies over an opened card the message waits and shows for its full time once the
  sheet is closed; a sheet says its own errors itself.
-->
<script lang="ts">
	import Glyph from '../core/Glyph.svelte';
	import { sheet } from '../card/sheets.svelte';
	import { input } from './inputState.svelte';

	const shown = $derived(sheet.open ? null : input.toast);

	$effect(() => {
		if (!shown) return;
		const timer = setTimeout(() => (input.toast = null), shown.error ? 5000 : 2600);
		return () => clearTimeout(timer);
	});
</script>

{#if shown}
	<div class="toast" class:err={shown.error} role="status" data-testid="tl-toast">
		<span class="tick"><Glyph name={shown.error ? 'x' : 'ck'} size={13} width={3.2} /></span>
		{shown.text}
	</div>
{/if}

<style>
	.toast {
		position: fixed;
		left: 50%;
		top: max(74px, calc(env(safe-area-inset-top) + 58px));
		transform: translateX(-50%);
		background: var(--ink);
		color: var(--bg);
		border-radius: 20px;
		padding: 10px 16px 10px 11px;
		font-size: 14.5px;
		font-weight: 500;
		display: flex;
		gap: 9px;
		align-items: center;
		width: max-content;
		max-width: calc(100vw - 24px);
		z-index: 40;
		box-shadow: 0 8px 26px rgba(0, 0, 0, 0.25);
	}
	/* An app notice uses the same place: then this line sits above the input bar. */
	:global(body:has(.notification-stack .notification)) .toast {
		top: auto;
		bottom: calc(env(safe-area-inset-bottom) + 140px);
	}
	.tick {
		width: 20px;
		height: 20px;
		border-radius: 50%;
		background: var(--okb);
		color: var(--ok);
		display: grid;
		place-items: center;
		flex: none;
	}
	.err .tick {
		background: var(--ask);
		color: var(--askt);
	}
</style>
