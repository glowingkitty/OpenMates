<!--
  MessageActions: the row under an answer (prototype `.mact`). Only actions with an existing
  function that works on this page are shown: Copy (clipboardUtils.copyToClipboard), Bookmark
  (messageBookmarks, the account's encrypted bookmarks) and Share, which shares the whole chat
  as in the current app (card/ShareSheet.svelte). "Bad answer" opens the current app's report
  screen, which this page does not have, so it is left out.
-->
<script lang="ts">
	import { copyToClipboard } from '@openmates/ui/src/utils/clipboardUtils';
	import {
		getMessageBookmarkIds,
		loadMessageBookmarks,
		messageBookmarksStore,
		toggleMessageBookmark
	} from '@openmates/ui/src/services/messageBookmarks';
	import { mayShare, share } from '../card/share.svelte';
	import Glyph from '../core/Glyph.svelte';
	import { showToast } from '../input/inputState.svelte';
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
		if (!chatId) return;
		loadMessageBookmarks(chatId, 'account').catch((error: unknown) => {
			console.error('[timeline/chat] loading bookmarks failed', error);
		});
	});

	async function copy(): Promise<void> {
		const r = await copyToClipboard(message.content);
		showToast(r.success ? S.copied : S.copyFailed, !r.success);
	}

	async function bookmark(): Promise<void> {
		if (busy || !chatId) return;
		busy = true;
		try {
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
	<button
		aria-label={marked ? S.removeBookmark : S.bookmark}
		aria-pressed={marked}
		class:on={marked}
		disabled={busy}
		onclick={bookmark}
		data-testid="tl-msg-bookmark"><Glyph name="bm" size={20} /></button
	>
	{#if mayShare(thread.chat)}
		<button aria-label={S.share} data-testid="tl-msg-share" onclick={() => (share.chat = thread.chat)}
			><Glyph name="up2" size={20} /></button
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
