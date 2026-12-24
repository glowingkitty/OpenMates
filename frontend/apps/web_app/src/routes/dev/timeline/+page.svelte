<!--
  /dev/timeline: the new timeline interface, development server only (the /dev layout
  refuses production hosts). Everything lives in ./lib; the current app is not touched.
-->
<script lang="ts">
	import './lib/core/tokens.css';
	import Shell from './lib/shell/Shell.svelte';
</script>

<Shell />
