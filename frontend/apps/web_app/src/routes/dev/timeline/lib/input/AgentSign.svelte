<!-- AgentSign: the logo of a program that answers from the person's own computer, as ModelSign shows one. -->
<script lang="ts">
	import { getProviderIconUrl } from '@openmates/ui/src/data/providerIcons';
	import type { LocalAgentKind } from '@openmates/ui/src/services/rustCore/projects/localAgentProtocol';
	import { AGENTS } from './localAgents.svelte';

	let { agent, size }: { agent: LocalAgentKind; size: number } = $props();
</script>

<img src={getProviderIconUrl(AGENTS[agent].logo)} alt="" style:width="{size}px" style:height="{size}px" />

<style>
	img {
		display: block;
		flex: none;
		box-sizing: border-box;
		padding: 3px;
		border-radius: 8px;
		background: white;
		object-fit: contain;
	}
</style>
