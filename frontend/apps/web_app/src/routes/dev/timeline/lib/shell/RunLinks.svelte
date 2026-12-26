<!--
  RunLinks: a link to the run of a workflow would open the page of the current app in a new tab. It is
  caught from the first moment stored messages can be seen; pressed before the sign-in is confirmed, it
  is followed as soon as it is, because the workflow is read from the server.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { follow, runTargetOf, type Target } from './links';
	import { session } from './session.svelte';

	let asked = $state.raw<Target>();

	function onLink(e: MouseEvent): void {
		const link = e.target instanceof Element ? e.target.closest('a[href]') : null;
		const target = link && runTargetOf(link.getAttribute('href'));
		if (!target) return;
		e.preventDefault();
		asked = target;
	}

	$effect(() => {
		if (!asked || !session.confirmed) return;
		const target = asked;
		asked = undefined;
		follow(target);
	});

	onMount(() => {
		document.addEventListener('click', onLink, true);
		return () => document.removeEventListener('click', onLink, true);
	});
</script>
