<!--
  ActionNotice: something that can be done or needs explaining (design: notifications.js, `err`,
  `upd`, `key`, `out`). Icon tile, title, text and one button with its icon; a second choice and
  the buttons of a long text stand below. A thin bar at the lower edge shows the remaining time,
  or that something is being worked on. Text is never cut: it may be what is agreed to.
-->
<script lang="ts">
	import type { Notification } from '@openmates/ui/src/stores/notificationStore';
	import Glyph from '../core/Glyph.svelte';
	import RepeatCount from './RepeatCount.svelte';
	import { actionGlyph, buttonsBelow, hasPrimary, hasSecondary, tileOf } from './form';
	import { S } from './strings';

	let {
		notice,
		running,
		onPrimary
	}: {
		notice: Notification;
		/** Its time runs: show how much is left. */
		running: boolean;
		onPrimary: () => void;
	} = $props();

	const tile = $derived(tileOf(notice));
	const primary = $derived(hasPrimary(notice));
	const secondary = $derived(hasSecondary(notice));
	const below = $derived(buttonsBelow(notice));
	const loud = $derived(notice.type === 'error' || notice.type === 'warning' || notice.type === 'auto_logout');
</script>

{#snippet main()}
	<button class="nbt" disabled={notice.actionsDisabled} onclick={onPrimary} data-testid="notification-action"
		><Glyph name={actionGlyph(notice)} size={18} width={2.2} />{notice.actionLabel}</button
	>
{/snippet}

<div
	class="ntf"
	role={loud ? 'alert' : 'status'}
	data-testid="notification"
	data-type={notice.type}
>
	<i class="nic {tile.tone}"><Glyph name={tile.glyph} size={23} width={2.1} /></i>
	<div class="nx3">
		{#if notice.title}
			<b><span data-testid="notification-title">{notice.title}</span><RepeatCount count={notice.count} /></b>
			{#if notice.message}<p data-testid="notification-message">{notice.message}</p>{/if}
		{:else}
			<b class="solo"><span data-testid="notification-message">{notice.message}</span><RepeatCount count={notice.count} /></b>
		{/if}
		{#if notice.messageSecondary}<p data-testid="notification-message-secondary">{notice.messageSecondary}</p>{/if}
		{#if notice.messageLink}
			<a href={notice.messageLink.href} target="_blank" rel="noopener noreferrer" data-testid="notification-message-link"
				>{notice.messageLink.label}</a
			>
		{/if}
	</div>
	{#if primary && !below}{@render main()}{/if}
	{#if secondary || (primary && below)}
		<div class="row">
			{#if secondary}
				<button
					class="nbt sec"
					disabled={notice.actionsDisabled}
					onclick={() => notice.onSecondaryAction?.()}
					data-testid="notification-secondary-action"
					><Glyph name="x" size={18} width={2.2} />{notice.secondaryActionLabel}</button
				>
			{/if}
			{#if primary && below}{@render main()}{/if}
		</div>
	{/if}
	{#if running}
		<span class="edge" aria-hidden="true" data-testid="notification-progress"
			><i class="time" style:animation-duration="{notice.duration}ms"></i></span
		>
	{:else if notice.isProcessing}
		<span class="edge" role="progressbar" aria-label={S.working} data-testid="notification-activity"><i class="busy"></i></span>
	{/if}
</div>

<style>
	.ntf {
		flex-wrap: wrap;
	}
	.nic {
		width: 46px;
		height: 46px;
		border-radius: 15px;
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
	.nx3 {
		flex: 1;
		overflow-wrap: anywhere;
	}
	b {
		display: flex;
		gap: 7px;
		align-items: center;
		font-size: 16px;
		font-weight: 600;
		line-height: 1.25;
	}
	b.solo {
		font-size: 15px;
		font-weight: 500;
		line-height: 1.35;
	}
	p,
	a {
		display: block;
		font-size: 14.5px;
		font-weight: 400;
		line-height: 1.3;
		color: var(--mut);
		margin: 2px 0 0;
	}
	a {
		width: fit-content;
		padding: 4px 0;
		color: var(--bi);
		text-decoration: underline;
	}
	.nbt {
		height: 42px;
		border-radius: 21px;
		background: var(--btn);
		color: var(--bi);
		font-weight: 600;
		font-size: 15px;
		padding: 0 15px 0 12px;
		display: flex;
		gap: 6px;
		align-items: center;
		flex: none;
		max-width: 100%;
		margin-right: 3px;
	}
	.nbt:disabled {
		opacity: 0.55;
		cursor: default;
	}
	.nbt.sec {
		background: none;
	}
	.row {
		flex: 0 0 100%;
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		gap: 6px;
		margin-top: -4px;
	}
	.edge {
		position: absolute;
		left: 24px;
		right: 24px;
		bottom: 0;
		height: 2.5px;
		border-radius: 2px;
		overflow: hidden;
	}
	.edge i {
		display: block;
		height: 100%;
		border-radius: 2px;
		background: var(--dot);
		transform-origin: 0 50%;
	}
	.time {
		animation: tl-notice-time linear forwards;
	}
	.busy {
		width: 40%;
		animation: tl-notice-busy 1.4s ease-in-out infinite;
	}
	@keyframes -global-tl-notice-time {
		to {
			transform: scaleX(0);
		}
	}
	@keyframes -global-tl-notice-busy {
		from {
			transform: translateX(-100%);
		}
		to {
			transform: translateX(250%);
		}
	}
	/* Nothing moves then, and a bar that stands still would say nothing. */
	@media (prefers-reduced-motion: reduce) {
		.time {
			display: none;
		}
	}
</style>
