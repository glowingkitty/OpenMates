<!-- /dev/timeline/pictures: all answer pictures with invented examples, development server only. -->
<script lang="ts">
	import { page } from '$app/state';
	import { usesProductionApi } from '../lib/shell/environment';

	const refused = usesProductionApi();
</script>

{#if refused}
	<p data-testid="tl-development-only">The timeline is development only.</p>
{:else}
	{#await import('../lib/pictures/info/Gallery.svelte') then { default: Gallery }}
		<Gallery query={page.url.searchParams} />
	{:catch error}
		<p role="alert">The pictures could not be loaded: {String(error)}</p>
	{/await}
{/if}
