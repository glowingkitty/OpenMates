<!--
  NoticeDeck: every notice of the timeline interface as one deck at the top (design:
  docs/design-concepts/timeline-2026-12/source/notifications.*). The newest lies in front and is
  the only one that can be used; at most two edges look out above it and a number says how many
  wait. It draws the app's own notification store, the timeline's short lines and the push
  question. Mount it once, outside the root: it brings the root's colours itself, so it also
  works over the login. `held`: something lies over the page, notices wait unseen;
  `conversationChat`: the chat of the one conversation, which needs no notice while the person is in it.
-->
<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { notificationStore, text } from '@repo/ui';
	import {
		browseTakeoverActive,
		notificationsForTakeover
	} from '@openmates/ui/src/stores/browseTakeoverStore';
	import { sheet } from '../card/sheets.svelte';
	import Glyph from '../core/Glyph.svelte';
	import { nav } from '../core/nav.svelte';
	import { inView, watchAnswerNotices } from '../shell/answerNotices';
	import { input } from '../input/inputState.svelte';
	import ActionNotice from './ActionNotice.svelte';
	import ChatNotice from './ChatNotice.svelte';
	import LineNotice from './LineNotice.svelte';
	import { openChatNotice, replyToChat } from './actions';
	import { acceptTestNotices, playSounds } from './appHooks';
	import { drag } from './drag';
	import { dismiss, entriesOf, keep, offerPush, timeRuns, type Entry } from './entries.svelte';
	import { formOf, hasGoneOut } from './form';
	import { enter, leave, type Leaving } from './motion';
	import { S } from './strings';
	import './notices.css';

	let { held = false, conversationChat }: { held?: boolean; conversationChat: string | null } = $props();

	const VISIBLE = 3;
	const TOAST_MS = 2600;
	const TOAST_ERROR_MS = 5000;

	let dragging = $state<string | null>(null);

	const current = $derived(
		notificationsForTakeover($notificationStore.notifications, $browseTakeoverActive).filter((n) => !n.isExiting)
	);
	const all = $derived(
		entriesOf(
			current,
			$text
		)
	);
	const shown = $derived(all.slice(0, VISIBLE));
	const line = $derived(shown.length > 0 && formOf(shown[0].notice) === 'line');

	/** A short line has its full time once it can be read; a new one starts it again. */
	$effect(() => {
		const toast = input.toast;
		if (!toast || held || sheet.open || dragging?.startsWith('toast')) return;
		const timer = setTimeout(() => (input.toast = null), toast.error ? TOAST_ERROR_MS : TOAST_MS);
		return () => clearTimeout(timer);
	});

	/** The push question comes after the first message that went out, as in the app. */
	let onTheWay = 0;
	$effect(() => {
		const now = input.onTheWay.length;
		if (now < onTheWay) untrack(() => hasGoneOut(input) && offerPush());
		onTheWay = now;
	});

	onMount(() => {
		playSounds();
		const stops = [watchAnswerNotices((id) => inView(id, conversationChat)), acceptTestNotices()];
		return () => stops.forEach((stop) => stop?.());
	});

	/** The deck was empty before the change that is being drawn; asked after every change, also by nobody else. */
	let count = 0;
	const first = $derived.by(() => {
		const before = count;
		count = shown.length;
		return before === 0;
	});
	$effect(() => void first);

	let draggedOut: string | null = null;
	const leaving = (id: string) => (): Leaving => ({ dragged: draggedOut === id, last: all.length === 0 });

	function out(entry: Entry): void {
		draggedOut = entry.notice.id;
		dragging = null;
		dismiss(entry);
	}

	function primary(entry: Entry): void {
		const { notice } = entry;
		if (notice.actionsDisabled) return;
		notice.onAction?.();
		if (!notice.keepOnAction) dismiss(entry);
	}

	function toChat(entry: Entry, chatId: string, how: (id: string) => void): void {
		dismiss(entry);
		how(chatId);
	}

	/** Turning to a chat's notice stops its time, as in the app. */
	function attend(entry: Entry): void {
		if (entry.notice.type === 'chat_message') keep(entry);
	}
</script>

<div
	class="tl-root nst"
	class:lap={nav.device === 'laptop'}
	class:dark={nav.dark}
	class:eve={nav.dayPart === 'evening'}
	class:held={held || (sheet.open !== null && shown[0]?.from === 'toast')}
	data-testid={shown.length ? 'notification-stack' : undefined}
>
	<div class="deck" class:line data-n={shown.length}>
		{#each shown as entry, depth (entry.notice.id)}
			{@const { notice } = entry}
			{@const form = formOf(notice)}
			{@const mayLeave = notice.dismissible !== false}
			<div
				class="ndk"
				class:drg={dragging === notice.id}
				class:up={depth === 1 && dragging === shown[0]?.notice.id}
				style:--d={depth}
				aria-hidden={depth ? 'true' : undefined}
				inert={depth > 0}
				role="presentation"
				data-testid="notification-stack-item"
				data-stack-depth={depth}
				use:drag={{
					enabled: depth === 0,
					mayLeave,
					onStart: () => {
						dragging = notice.id;
						keep(entry);
					},
					onBack: () => (dragging = null),
					onOut: () => out(entry)
				}}
				onpointerenter={() => attend(entry)}
				onfocusin={() => attend(entry)}
				in:enter={{ first: first && depth === 0 }}
				out:leave={leaving(notice.id)}
			>
				<div class="box" class:ln={form === 'line'}>
					{#if form === 'chat' && notice.chatId}
						{@const chatId = notice.chatId}
						<ChatNotice
							{notice}
							{chatId}
							onOpen={() => toChat(entry, chatId, openChatNotice)}
							onReply={() => toChat(entry, chatId, replyToChat)}
						/>
					{:else if form === 'line'}
						<LineNotice {notice} toast={entry.from === 'toast'} />
					{:else}
						<ActionNotice {notice} running={!held && timeRuns(notice)} onPrimary={() => primary(entry)} />
					{/if}
					{#if depth === 0}
						{#if all.length > 1}
							<em class="ncnt" role="img" aria-label={S.waiting(all.length)} data-testid="tl-notice-count">{all.length}</em>
						{/if}
						{#if mayLeave}
							<button
								class="nxx"
								aria-label={S.dismiss}
								onclick={() => dismiss(entry)}
								data-no-drag
								data-testid="notification-dismiss"><Glyph name="x" size={15} width={2.8} /></button
							>
						{/if}
					{/if}
				</div>
			</div>
		{/each}
	</div>
</div>
