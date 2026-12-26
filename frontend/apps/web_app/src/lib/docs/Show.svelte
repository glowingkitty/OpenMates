<!--
  Show: the small live examples under a step: the message field that has found an address, the message as
  the server gets it, and the finished mail. Still copies of the app's own parts with invented words.
-->
<script lang="ts">
	import AppDot from './AppDot.svelte';
	import Bubble from './Bubble.svelte';
	import Icon from './Icon.svelte';
	import TryPrivate from './private/TryPrivate.svelte';

	let { name }: { name: string } = $props();
</script>

{#if name === 'input'}
	<div class="box" role="img" aria-label="The message field. It has marked an email address and says: 1 private detail found.">
		<div class="notice"><Icon name="anonym" size={21} />1 private detail found</div>
		<p>Tell <span class="found" data-testid="docs-found">anna@wolf.de</span> that I am late</p>
		<span class="send"><Icon name="up" size={18} /></span>
	</div>
{:else if name === 'placeholder'}
	<Bubble mine>Tell <span class="mark">[EMAIL_1_.de]</span> that I am late</Bubble>
{:else if name === 'mail'}
	<div class="mail"><div class="to"><AppDot app="mail" icon="mail" size={30} />To <b>anna@wolf.de</b></div>Hi, I will be ten minutes late. See you soon!</div>
{:else if name === 'try'}
	<TryPrivate />
{/if}

<style>
	.box,
	.mail {
		max-width: 420px;
		border-radius: 22px;
		background: var(--card);
		color: var(--ink);
		box-shadow: var(--sh);
	}
	.notice {
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 12px 15px;
		border-bottom: 1px solid var(--line);
		font-weight: 600;
		font-size: 14.5px;
		line-height: 1.4;
	}
	.notice :global(i) {
		color: var(--bi);
	}
	.box p {
		padding: 14px 15px 6px;
		font-size: 16px;
		line-height: 1.5;
	}
	.found {
		padding: 1px 6px;
		border-radius: 7px;
		background: #4867cd;
		color: #fff;
		font-weight: 600;
	}
	.send {
		display: grid;
		place-items: center;
		width: 40px;
		height: 40px;
		margin: 0 11px 11px auto;
		border-radius: 50%;
		background: var(--grad);
		color: #fff;
		line-height: 0;
	}
	.box {
		padding-bottom: 1px;
	}
	.mark {
		padding: 2px 6px;
		border-radius: 6px;
		background: var(--card);
		color: var(--bi);
		font: 600 13px var(--mono);
	}
	.mail {
		padding: 15px 17px;
		border-radius: 20px;
		font-size: 15.5px;
		line-height: 1.45;
	}
	.to {
		display: flex;
		align-items: center;
		gap: 10px;
		margin-bottom: 10px;
		padding-bottom: 10px;
		border-bottom: 1px solid var(--line);
	}
</style>
