<!--
  Step: one workflow step (prototype `stp()`): coloured glyph square, kind label, main value,
  one plain line, chevron or "Changed" badge. A step opens when there is more: a line that does not
  fit, or the test where the server allows it. Any other step is no button and has no chevron.
-->
<script lang="ts">
	import { tick } from 'svelte';
	import type { WorkflowNode } from '@repo/ui';
	import Glyph from '../core/Glyph.svelte';
	import { canTest, testStep, type StepTestResult } from '../data/workflows.svelte';
	import { CHANGED_OUTLINE } from './palette';
	import { S } from './strings';
	import { plain } from './plainText';
	import { stepFace } from './words';

	let {
		workflowId,
		node,
		changed = false
	}: { workflowId: string; node: WorkflowNode; changed?: boolean } = $props();

	const face = $derived(stepFace(node));
	const testable = $derived(canTest(node));
	/** The line is longer than its room while the step is closed. */
	let cut = $state(false);
	const more = $derived(testable || cut);
	let open = $state(false);
	let testing = $state(false);
	let result = $state<StepTestResult | null>(null);
	const found = $derived(plain(result?.text ?? ''));

	/** Watches whether the closed line fits; an open one always does. */
	function fits(line: HTMLElement, _text: string): { update(): void; destroy(): void } {
		const look = (): void => {
			if (!open) cut = line.scrollHeight > line.clientHeight + 1;
		};
		const observer = new ResizeObserver(look);
		observer.observe(line);
		return { update: () => void tick().then(look), destroy: () => observer.disconnect() };
	}

	async function test(): Promise<void> {
		testing = true;
		result = null;
		result = await testStep(workflowId, node);
		testing = false;
	}
</script>

<div class="wrap">
	<svelte:element
		this={more ? 'button' : 'div'}
		class="sp"
		class:chg={changed}
		style:--chg-outline={CHANGED_OUTLINE}
		role={more ? 'button' : 'group'}
		onclick={more ? () => (open = !open) : undefined}
		data-testid="tl-workflow-step"
		data-node-id={node.id}
		data-changed={changed ? 'true' : 'false'}
		aria-expanded={more ? open : undefined}
	>
		<i style:background={face.color}><Glyph name={face.glyph} size={22} width={2} /></i>
		<span>
			<small>{face.small}</small>
			<b>{face.main}</b>
			{#if face.extra}<em class:whole={open} use:fits={face.extra}>{face.extra}</em>{/if}
		</span>
		{#if changed}<u>{S.changed}</u>{:else if more}<Glyph name="d" size={18} width={2.2} />{/if}
	</svelte:element>
	{#if open && testable}
		<div class="fields">
			<button class="test" onclick={test} data-testid="tl-workflow-step-test" disabled={testing}>{testing ? S.testing : S.testStep}</button>
			{#if result}
				<p class="res" class:bad={!result.ok} role="status">
					<b>{result.ok ? S.testDone : S.testFailed}</b>
					{#if found}<span>{found}</span>{/if}
				</p>
			{/if}
		</div>
	{/if}
</div>

<style>
	.wrap {
		width: 100%;
	}
	.sp {
		display: flex;
		gap: 13px;
		align-items: center;
		width: 100%;
		text-align: left;
		background: var(--card);
		border-radius: 20px;
		box-shadow: 0 2px 10px rgba(38, 52, 110, 0.11);
		padding: 12px 14px;
		color: var(--ink);
	}
	.sp > i {
		width: 44px;
		height: 44px;
		border-radius: 14px;
		color: white;
		display: grid;
		place-items: center;
		flex: none;
	}
	.sp span {
		flex: 1;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.sp small,
	.sp em {
		display: block;
		font-size: 13.5px;
		color: var(--mut);
		font-style: normal;
	}
	.sp em {
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		overflow: hidden;
	}
	.sp em.whole {
		-webkit-line-clamp: none;
		line-clamp: none;
	}
	.sp b {
		display: block;
		font-weight: 600;
		font-size: 16px;
		line-height: 1.25;
	}
	.sp > :global(svg) {
		color: var(--mut);
	}
	.sp u {
		text-decoration: none;
		font-size: 13px;
		font-weight: 600;
		background: var(--btn);
		color: var(--bi);
		border-radius: 9px;
		padding: 3px 9px;
	}
	.chg {
		outline: 3px solid var(--chg-outline);
		outline-offset: 2px;
	}
	:global(.brs) .sp {
		padding: 11px;
		gap: 10px;
	}
	:global(.brs) .sp > :global(svg) {
		display: none;
	}
	:global(.brs) .sp > i {
		width: 38px;
		height: 38px;
	}
	:global(.brs) .sp b {
		font-size: 15px;
	}
	.fields {
		margin: 6px 4px 0;
		padding: 12px 14px;
		border-radius: 16px;
		background: var(--btn);
		color: var(--ink);
		font-size: 14px;
		display: grid;
		gap: 4px;
	}
	.fields p {
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
	.test {
		justify-self: start;
		margin-top: 6px;
		height: 36px;
		padding: 0 16px;
		border-radius: 18px;
		background: var(--card);
		color: var(--bi);
		font-weight: 600;
		font-size: 14px;
	}
	.test:disabled {
		opacity: 0.6;
	}
	.res b {
		display: block;
		color: var(--ok);
	}
	.res.bad b {
		color: var(--askt);
	}
</style>
