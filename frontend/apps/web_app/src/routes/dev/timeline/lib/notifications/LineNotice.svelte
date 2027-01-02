<!--
  LineNotice: a few words, e.g. that something was saved (design: notifications.js, `ok`, `off`).
  A lost connection shows three dots, because the app keeps trying.
-->
<script lang="ts">
	import type { Notification } from '@openmates/ui/src/stores/notificationStore';
	import Glyph from '../core/Glyph.svelte';
	import RepeatCount from './RepeatCount.svelte';
	import { tileOf } from './form';
	import { S } from './strings';

	let { notice, toast }: { notice: Notification; toast: boolean } = $props();
	const tile = $derived(tileOf(notice));
	const trying = $derived(notice.type === 'connection');
</script>

<div
	class="ntf ln"
	role={notice.type === 'error' && !toast ? 'alert' : 'status'}
	data-testid={toast ? 'tl-toast' : 'notification'}
	data-type={notice.type}
>
	<i class="nic {tile.tone}"><Glyph name={tile.glyph} size={19} width={2.1} /></i>
	<b data-testid="notification-message">{trying ? S.offline : notice.title || notice.message}</b>
	{#if !trying && notice.title && notice.message}<span class="tl-notice-sr">{notice.message} {notice.messageSecondary}</span>{/if}
	<RepeatCount count={notice.count} />
	{#if trying}<span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>{/if}
</div>

<style>
	.ntf.ln {
		width: auto;
		max-width: 100%;
		border-radius: 23px;
		padding: 6px 18px 6px 6px;
		gap: 10px;
	}
	b {
		font-size: 15px;
		font-weight: 500;
		overflow-wrap: anywhere;
	}
	.nic {
		width: 34px;
		height: 34px;
		border-radius: 50%;
		background: var(--btn);
		color: var(--bi);
		display: grid;
		place-items: center;
		flex: none;
	}
	.nic.ok {
		background: var(--okb);
		color: var(--ok);
	}
	.nic.warn {
		background: var(--ask);
		color: var(--askt);
	}
	.dots {
		display: flex;
		gap: 3px;
		flex: none;
	}
	.dots i {
		width: 5px;
		height: 5px;
		border-radius: 50%;
		background: var(--dot);
		animation: tl-notice-dot 1.2s infinite;
	}
	.dots i:nth-child(2) {
		animation-delay: 0.18s;
	}
	.dots i:nth-child(3) {
		animation-delay: 0.36s;
	}
	@keyframes -global-tl-notice-dot {
		0%,
		60%,
		100% {
			transform: none;
			opacity: 0.45;
		}
		30% {
			transform: translateY(-4px);
			opacity: 1;
		}
	}
</style>
