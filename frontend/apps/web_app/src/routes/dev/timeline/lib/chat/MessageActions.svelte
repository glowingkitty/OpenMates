<!--
  MessageActions: the row under an answer (prototype `.mact`). Only actions with an existing
  function that works on this page are shown: Copy (clipboardUtils.copyToClipboard), Bookmark
  (messageBookmarks, the account's encrypted bookmarks), Share, which shares the whole chat
  as in the current app (card/ShareSheet.svelte), and Bad answer, which opens the current app's
  report form (card/ReportSheet.svelte) with its usual first line.
-->
<script lang="ts">
	import { copyToClipboard } from '@openmates/ui/src/utils/clipboardUtils';
	import {
		getMessageBookmarkIds,
		loadMessageBookmarks,
		messageBookmarksStore,
		toggleMessageBookmark
	} from '@openmates/ui/src/services/messageBookmarks';
	import { mayShare, openReport, openSheet } from '../card/sheets.svelte';
	import Glyph from '../core/Glyph.svelte';
	import { namesFrom } from '../data/hiddenNames';
	import { showToast } from '../input/inputState.svelte';
	import { signInConfirmed } from '../shell/confirmed';
	import { thread, type ThreadMessage } from './thread.svelte';
	import { S } from './strings';

	let { message }: { message: ThreadMessage } = $props();

	let busy = $state(false);
	const chatId = $derived(thread.chatId ?? '');
	const marked = $derived.by(() => {
		void $messageBookmarksStore;
		return chatId ? getMessageBookmarkIds(chatId, 'account').has(message.id) : false;
	});

	$effect(() => {
		if (!chatId || thread.chat?.is_incognito) return;
		loadMessageBookmarks(chatId, 'account').catch((error: unknown) => {
			console.error('[timeline/chat] loading bookmarks failed', error);
		});
	});

	async function copy(): Promise<void> {
		const r = await copyToClipboard(namesFrom(thread.messages)(message.content));
		showToast(r.success ? S.copied : S.copyFailed, !r.success);
	}

	async function bookmark(): Promise<void> {
		if (busy || !chatId) return;
		busy = true;
		try {
			if (!(await signInConfirmed())) return;
			await toggleMessageBookmark(chatId, message.id, 'account');
		} catch (error) {
			console.error('[timeline/chat] bookmark failed', error);
			showToast(S.bookmarkFailed, true);
		} finally {
			busy = false;
		}
	}
</script>

<div class="mact">
	<button aria-label={S.copy} data-testid="tl-msg-copy" onclick={copy}><Glyph name="cp" size={20} /></button>
	<!-- A bookmark is kept in the account, with the id of its chat: nothing for an Incognito chat. -->
	{#if !thread.chat?.is_incognito}
		<button
			aria-label={marked ? S.removeBookmark : S.bookmark}
			aria-pressed={marked}
			class:on={marked}
			disabled={busy}
			onclick={bookmark}
			data-testid="tl-msg-bookmark"><Glyph name="bm" size={20} /></button
		>
	{/if}
	{#if mayShare(thread.chat)}
		<button aria-label={S.share} data-testid="tl-msg-share" onclick={() => thread.chat && openSheet('share', thread.chat, message.id)}
			><Glyph name="up2" size={20} /></button
		>
	{/if}
	{#if thread.chat}
		<button
			aria-label={S.badAnswer}
			onclick={() => thread.chat && openReport(thread.chat, S.badAnswerReport)}
			data-testid="tl-msg-bad"><Glyph name="td" size={20} /></button
		>
	{/if}
</div>

<style>
	.mact {
		display: flex;
		gap: 4px;
		color: var(--mut);
		margin: -6px 0 0 -10px;
	}
	.mact button {
		width: 44px;
		height: 44px;
		border-radius: 22px;
		display: grid;
		place-items: center;
	}
	.mact .on {
		color: var(--main-a);
	}
</style>
