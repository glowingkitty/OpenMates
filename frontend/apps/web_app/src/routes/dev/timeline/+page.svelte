<!--
  /dev/timeline: the new timeline interface, development server only (the /dev layout
  refuses production hosts). Against the production API it shows one line and does not even
  load the interface. Everything lives in ./lib; the current app is not touched.
-->
<script lang="ts">
	import './lib/core/tokens.css';
	import { usesProductionApi } from './lib/shell/environment';

	const refused = usesProductionApi();
	const shell = refused ? null : import('./lib/shell/Shell.svelte');
</script>

{#if refused}
	<p data-testid="tl-development-only">The timeline is development only.</p>
{:else if shell}
	{#await shell then { default: Shell }}
		<Shell />
	{:catch error}
		<p role="alert" data-testid="tl-load-error">The timeline could not be loaded: {error.message}</p>
	{/await}
{/if}
