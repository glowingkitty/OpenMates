<!--
  Permissions: the questions only the user may answer, at the end of the opened chat: use of a memory,
  use of a connected account, code for the cloud computer. The three windows are the app's own,
  unchanged. A window closes with a press, with an answer from another device or when the server takes
  its question back; none of these is a yes unless the user pressed it.
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import { chatSyncService } from '@repo/ui';
	import AppSettingsMemoriesPermissionDialog from '@openmates/ui/src/components/AppSettingsMemoriesPermissionDialog.svelte';
	import ConnectedAccountPermissionDialog from '@openmates/ui/src/components/ConnectedAccountPermissionDialog.svelte';
	import E2bUploadConsentRequest, {
		parseE2bConsentRequest,
		type E2bConsentChoice
	} from '@openmates/ui/src/components/E2bUploadConsentRequest.svelte';
	import { answerE2bUploadConsent } from '@openmates/ui/src/services/chatSyncServiceHandlersE2bConsent';
	import { e2bConsentAnswerOf } from '@openmates/ui/src/services/rustCore/e2bConsent/e2bConsentClient';
	import { appSettingsMemoriesPermissionStore } from '@openmates/ui/src/stores/appSettingsMemoriesPermissionStore';
	import { connectedAccountPermissionStore } from '@openmates/ui/src/stores/connectedAccountPermissionStore';
	import { openCallCore } from '../call/core';
	import { S as CARD } from '../card/strings';
	import { showToast } from '../input/inputState.svelte';
	import { answeredMemory, closed, waitingMemory } from './memoryQuestions';
	import { askAgain } from './permissions';
	import { thread } from './thread.svelte';

	const memory = $derived($appSettingsMemoriesPermissionStore);
	const account = $derived($connectedAccountPermissionStore);
	const memoryHere = $derived(memory.isVisible && memory.currentRequest?.chatId === thread.chatId);
	const accountHere = $derived(account.isVisible && account.currentRequest?.chatId === thread.chatId);

	const waits = $derived(waitingMemory(thread.messages));
	$effect(() => {
		// The window of another chat gives way; its own question comes back when that chat is opened.
		if (waits && thread.chatId && !memoryHere && !closed.has(waits.request_id)) askAgain(thread.chatId, waits);
	});
	$effect(() => {
		const asked = memoryHere ? memory.currentRequest?.messageId : undefined;
		if (asked && answeredMemory(thread.messages).has(asked)) appSettingsMemoriesPermissionStore.hideDialog();
	});

	const systemContents = $derived(thread.messages.filter((m) => m.role === 'system').map((m) => m.content));
	const codeAt = $derived(thread.messages.findLastIndex((m) => m.role === 'system' && !!parseE2bConsentRequest(m.content)));
	const code = $derived(codeAt < 0 ? null : parseE2bConsentRequest(thread.messages[codeAt].content));
	/** What the core reads from the stored messages; a question is only shown once it has said "no answer yet". */
	let read = $state.raw<{ id: string; choice: E2bConsentChoice | null } | null>(null);
	let sending = $state(false);
	const codeId = $derived(code?.request_id);
	const known = $derived(read && read.id === codeId ? read : null);
	/** An answered one stays until the answer of the assistant is there, then it would only stand in its way. */
	const codeHere = $derived(
		!!code && !!known && (known.choice === null || !thread.messages.slice(codeAt + 1).some((m) => m.role === 'assistant'))
	);
	$effect(() => {
		const id = codeId;
		const contents = systemContents;
		if (!id || untrack(() => known?.choice)) return;
		let gone = false;
		openCallCore();
		e2bConsentAnswerOf(contents, id).then(
			(choice) => {
				if (!gone) read = { id, choice };
			},
			(error: unknown) => {
				console.error('[timeline/chat] reading the answer about running code failed', error);
				// Better asked twice than never; the server keeps the last press.
				if (!gone && !known) read = { id, choice: null };
			}
		);
		return () => (gone = true);
	});

	async function answerCode(choice: E2bConsentChoice, requestId: string): Promise<void> {
		const chatId = thread.chatId;
		if (!chatId || sending) return;
		sending = true;
		try {
			openCallCore();
			await answerE2bUploadConsent(chatSyncService, chatId, requestId, choice);
			read = { id: requestId, choice };
		} catch (error) {
			console.error('[timeline/chat] sending the answer about running code failed', error);
			showToast(CARD.actionFailed, true);
		} finally {
			sending = false;
		}
	}

	/** A question that appears is brought into view. */
	function show(node: HTMLElement): void {
		requestAnimationFrame(() => node.scrollIntoView({ block: 'nearest' }));
	}
</script>

{#if memoryHere}
	<div class="ask" use:show><AppSettingsMemoriesPermissionDialog /></div>
{/if}
{#if accountHere}
	<div class="ask" use:show><ConnectedAccountPermissionDialog /></div>
{/if}
{#if code && codeHere}
	<div class="ask" use:show>
		<E2bUploadConsentRequest
			requestId={code.request_id}
			privacyPolicyUrl={code.privacy_policy_url}
			remoteAccessCommand={code.remote_access_command}
			answeredChoice={known?.choice ?? null}
			busy={sending}
			onAnswer={(choice, requestId) => void answerCode(choice, requestId)}
		/>
	</div>
{/if}

<style>
	.ask {
		flex: none;
		width: 100%;
		display: flex;
		justify-content: center;
		padding: 20px 0;
	}
</style>
