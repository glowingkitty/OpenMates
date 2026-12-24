<!--
  ShareSheet: "Share" of a card or an answer. The current app's own share section (encrypted
  link, password, expiry, QR code, stop sharing) in a sheet of this interface; nothing about
  how a chat is shared is decided here. Opening the sheet shares nothing by itself.
-->
<script lang="ts">
	import { chatDB, type Chat, type Message } from '@repo/ui';
	import ChatSettingsShareSection from '@openmates/ui/src/components/chats/ChatSettingsShareSection.svelte';
	import Sheet from './Sheet.svelte';
	import { S } from './strings';

	let { chat, title }: { chat: Chat; title: string } = $props();

	const messages: Promise<Message[]> = $derived(chatDB.getMessagesForChat(chat.chat_id));
</script>

<Sheet title={S.share} icon="up2" testid="tl-share">
	{#await messages}
		<p>{S.loading}</p>
	{:then rows}
		<ChatSettingsShareSection {chat} messages={rows} {title} />
	{:catch error}
		<p role="alert">{S.openFailed}: {String(error)}</p>
	{/await}
</Sheet>
