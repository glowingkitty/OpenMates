<!--
  ShareSheet: "Share" of a card or an answer. The current app's own share section (encrypted
  link, password, expiry, QR code, stop sharing) in a sheet of this interface; nothing about
  how a chat is shared is decided here. Opening the sheet shares nothing by itself.
-->
<script lang="ts">
	import { chatDB, type Chat, type Message } from '@repo/ui';
	import ChatSettingsShareSection from '@openmates/ui/src/components/chats/ChatSettingsShareSection.svelte';
	import Glyph from '../core/Glyph.svelte';
	import { closeShare } from './share.svelte';
	import { S } from './strings';

	let { chat, title }: { chat: Chat; title: string } = $props();

	const messages: Promise<Message[]> = $derived(chatDB.getMessagesForChat(chat.chat_id));
</script>

<button class="veil" aria-label={S.closeShare} data-testid="tl-share-veil" onclick={closeShare}></button>
<div class="sheet" role="dialog" aria-modal="true" aria-label={S.share} data-testid="tl-share-sheet">
	<header>
		<b>{S.share}</b>
		<button class="x" aria-label={S.closeShare} data-testid="tl-share-close" onclick={closeShare}
			><Glyph name="x" size={22} /></button
		>
	</header>
	{#await messages}
		<p>{S.loading}</p>
	{:then rows}
		<ChatSettingsShareSection {chat} messages={rows} {title} />
	{:catch error}
		<p role="alert">{S.openFailed}: {String(error)}</p>
	{/await}
</div>

<style>
	.veil {
		position: absolute;
		inset: 0;
		z-index: 39;
		background: var(--veil);
	}
	.sheet {
		position: absolute;
		left: 0;
		right: 0;
		bottom: 0;
		z-index: 40;
		max-height: 86%;
		overflow-y: auto;
		padding: 18px 16px 24px;
		border-radius: 28px 28px 0 0;
		background: var(--card);
		color: var(--ink);
		box-shadow: var(--sh);
	}
	:global(.lap) .sheet {
		left: 50%;
		right: auto;
		bottom: auto;
		top: 50%;
		width: 460px;
		transform: translate(-50%, -50%);
		border-radius: 28px;
	}
	header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 0 4px 12px;
	}
	b {
		font-weight: 600;
		font-size: 20px;
	}
	.x {
		width: 44px;
		height: 44px;
		border-radius: 22px;
		background: var(--btn);
		color: var(--bi);
		display: grid;
		place-items: center;
	}
</style>
