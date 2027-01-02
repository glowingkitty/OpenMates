<!--
  AgentLimit: the person's own plan is used up. Two ways to go on: the computer does it by itself
  when the plan is free again, or OpenMates takes over in the same chat; only that costs credits.
  figma-visual-proof: not-required (built from the design approved by the owner; compared with the pictures of the browser test)
-->
<script lang="ts">
	import { goOnLater, handOverToOpenMates, localAgentState, type LocalAgentChat } from '@openmates/ui/src/services/localAgentChat';
	import Glyph from '../core/Glyph.svelte';
	import { sendParts } from '../input/composerSend';
	import { showToast } from '../input/inputState.svelte';
	import { limitOf, S, timeOf, via } from './agentStrings';

	let { chatId, chat, alone = false }: {
		chatId: string;
		chat: LocalAgentChat;
		/** It stands in a bubble of its own, so nothing else names the program. */
		alone?: boolean;
	} = $props();
	const agent = $derived(localAgentState(chatId));
	const words = $derived(limitOf(chat, $agent));
	const over = $derived($agent.resetsAt !== null && $agent.resetsAt * 1000 <= Date.now());
	let sending = $state(false);

	async function press(action: () => Promise<void>): Promise<void> {
		if (sending) return;
		sending = true;
		try {
			await action();
		} catch (error) {
			console.error('[timeline/chat] going on failed', error);
			showToast(S.tryAgain, true);
		} finally {
			sending = false;
		}
	}
	const handOver = (): Promise<void> =>
		handOverToOpenMates(chatId, (question) => sendParts(chatId, [question]));
</script>

{#if words}
	<p class="words" role="status" data-testid="tl-agent-limit">{words}</p>
	<div class="ways">
		{#if $agent.resetsAt !== null}
			{@const at = $agent.resetsAt}
			<button type="button" aria-pressed={$agent.later !== null} disabled={sending || $agent.later !== null} onclick={() => void press(() => goOnLater(chatId, at))} data-testid="tl-agent-go-on">
				{#if $agent.later !== null}<Glyph name="ck" size={17} width={2.8} />{/if}{over ? S.goOnNow : S.goOnAt(timeOf(at))}
			</button>
		{/if}
		<button type="button" disabled={sending} onclick={() => void press(handOver)} data-testid="tl-agent-hand-over">{S.handOver}</button>
	</div>
	{#if alone}<p class="via">{via(chat)}</p>{/if}
{/if}

<style>
	.words {
		margin: 0;
		font-size: 17px;
		line-height: 1.5;
	}
	.ways {
		display: flex;
		flex-wrap: wrap;
		gap: 9px;
		margin: 11px 0 5px;
	}
	.via {
		margin: 8px 0 0;
		font-size: 13px;
		color: var(--mut);
	}
	.ways button {
		display: flex;
		align-items: center;
		gap: 6px;
		min-height: 44px;
		padding: 0 15px;
		border-radius: 16px;
		background: var(--btn);
		color: var(--bi);
		font-size: 15px;
		font-weight: 500;
	}
</style>
