<!--
  ModelBars: the three strength bars of the model choice (prototype `bars(n)`): Fast fills
  one, Thorough fills three.
-->
<script lang="ts">
	let { n, small = false }: { n: number; small?: boolean } = $props();
</script>

<i class="aic brz" class:small aria-hidden="true">
	{#each [1, 2, 3] as k (k)}
		<s class:f={k <= n} style:height="{5 + k * 5}px"></s>
	{/each}
</i>

<style>
	.aic {
		width: 30px;
		height: 30px;
		display: flex;
		flex: none;
		align-items: flex-end;
		justify-content: center;
		gap: 3px;
		padding-bottom: 6px;
	}
	.small {
		width: 22px;
		height: 24px;
		padding-bottom: 3px;
	}
	s {
		width: 5px;
		border-radius: 2px;
		background: var(--line);
	}
	s.f {
		background: var(--main-a);
	}
</style>
