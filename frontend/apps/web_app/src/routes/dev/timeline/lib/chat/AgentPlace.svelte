<!--
  AgentPlace: what a chat answered by an agent on the person's own computer shows after its messages:
  words that wait for the computer, the question before something is run or changed as an ordinary
  answer bubble, and why it does not go on. Nothing is a yes unless the person pressed it, and there
  is no yes to everything.
  figma-visual-proof: not-required (built from the design approved by the owner; compared with the pictures of the browser test)
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import {
		answerLocalAgent, followLocalAgent, localAgentState, stopLocalAgent, type LocalAgentChat, type LocalAgentQuestion
	} from '@openmates/ui/src/services/localAgentChat';
	import { showToast } from '../input/inputState.svelte';
	import AgentLimit from './AgentLimit.svelte';
	import { agentNotice, askedOf, limitOf, S } from './agentStrings';

	let { chatId, chat, answered, mine, answer }: {
		chatId: string;
		chat: LocalAgentChat;
		/** The newest message is an answer; a used-up plan is told inside its bubble. */
		answered: boolean;
		/** The bubbles of the chat. */
		mine: Snippet<[string]>;
		answer: Snippet<[Snippet]>;
	} = $props();

	const agent = $derived(localAgentState(chatId));
	const notice = $derived(agentNotice(chat, $agent));
	let sending = $state(false);

	$effect(() => {
		followLocalAgent(chatId).catch((error: unknown) => console.error('[timeline/chat] following the agent failed', error));
	});

	async function press(action: () => Promise<void>): Promise<void> {
		if (sending) return;
		sending = true;
		try {
			await action();
		} catch (error) {
			console.error('[timeline/chat] the agent was not reached', error);
			showToast(S.tryAgain, true);
		} finally {
			sending = false;
		}
	}
	const settle = (question: LocalAgentQuestion, allow: boolean): Promise<void> =>
		press(() => answerLocalAgent(chatId, question.question, allow));

	/** What appears is brought into view. */
	function show(node: HTMLElement): void {
		requestAnimationFrame(() => node.scrollIntoView({ block: 'nearest' }));
	}
</script>

{#snippet asks()}
	{#if $agent.question}
		{@const question = $agent.question}
		{@const { title, where, yes } = askedOf(chat, question)}
		<div class="ask" role="group" aria-label={title} data-testid="tl-agent-question" data-question={question.question} use:show>
			<div><b>{title}</b><p>{where}</p></div>
			{#if question.paths.length}<pre data-testid="tl-agent-paths">{question.paths.join('\n')}</pre>{/if}
			{#if question.detail}<pre data-testid="tl-agent-detail">{question.detail}</pre>{/if}
			<div class="ways">
				<button type="button" class="yes" disabled={sending} onclick={() => void settle(question, true)} data-testid="tl-agent-allow">{yes}</button>
				<button type="button" disabled={sending} onclick={() => void settle(question, false)} data-testid="tl-agent-decline">{S.no}</button>
			</div>
		</div>
	{/if}
{/snippet}
{#snippet limit()}<AgentLimit {chatId} {chat} alone />{/snippet}

{#if $agent.question}{@render answer(asks)}{/if}
{#if !answered && limitOf(chat, $agent)}{@render answer(limit)}{/if}
{#each $agent.waiting as message (message.id)}{@render mine(message.text)}{/each}
{#if notice}<p class="notice" class:waits={$agent.waiting.length > 0} role="status" data-testid="tl-agent-notice" use:show>{notice}</p>{/if}
{#if $agent.working}
	<button type="button" class="stop" disabled={sending} onclick={() => void press(() => stopLocalAgent(chatId))} data-testid="tl-agent-stop">{S.stop}</button>
{/if}

<style>
	.ask {
		display: flex;
		flex-direction: column;
		gap: 12px;
	}
	b {
		display: block;
		font-size: 18px;
		font-weight: 600;
		line-height: 1.3;
	}
	p {
		margin: 0;
	}
	.ask p {
		margin-top: 4px;
		font-size: 15px;
		line-height: 1.45;
		color: var(--mut);
	}
	/* Shown whole, however long it is: nobody says yes to something cut off. */
	pre {
		margin: 0;
		padding: 10px 13px;
		border-radius: 12px;
		background: var(--btn);
		font: 500 15px/1.45 ui-monospace, 'DejaVu Sans Mono', monospace;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
	.ways {
		display: flex;
		gap: 9px;
		margin-bottom: 5px;
	}
	.ways button {
		display: flex;
		align-items: center;
		justify-content: center;
		flex: 1;
		height: 50px;
		border-radius: 19px;
		background: var(--btn);
		color: var(--bi);
		font-size: 16.5px;
		font-weight: 600;
	}
	.ways .yes {
		background: #c84a12;
		color: white;
	}
	button:disabled {
		opacity: 0.5;
	}
	.notice {
		font-size: 14.5px;
		font-weight: 600;
		line-height: 1.45;
		color: var(--askt);
	}
	.waits {
		align-self: flex-end;
		max-width: 92%;
		text-align: right;
	}
	.stop {
		align-self: flex-start;
		min-height: 44px;
		padding: 0;
		border: 0;
		background: none;
		font-size: 14.5px;
		font-weight: 600;
		color: var(--bi);
	}
</style>
