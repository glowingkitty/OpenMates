<!--
  /dev/timeline only leads to the timeline at the main address; the query and the hash stay.
-->
<script lang="ts">
	import { goto } from '$app/navigation';
	import { onMount } from 'svelte';

	onMount(() => void goto(`/${location.search}${location.hash}`, { replaceState: true }));
</script>
