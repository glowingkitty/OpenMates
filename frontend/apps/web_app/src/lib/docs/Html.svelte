<!-- Html: a line of a documentation page. It is made from docs/*.md when the site is built, never from what a visitor types. -->
<script lang="ts">
	let { html }: { html: string } = $props();
</script>

<!-- eslint-disable-next-line svelte/no-at-html-tags -- built from our own Markdown, see above -->
{@html html}
