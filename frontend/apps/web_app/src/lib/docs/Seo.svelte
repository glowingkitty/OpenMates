<!-- Seo: title, description and share picture of a documentation page. -->
<script lang="ts">
	let { title, description, path }: { title: string; description: string; path: string } = $props();
	const address = $derived(`https://app.openmates.org${path}`);
	const full = $derived(title === 'Docs' ? 'OpenMates Docs' : `${title} | OpenMates Docs`);
</script>

<svelte:head>
	<title>{full}</title>
	<meta name="description" content={description} />
	<meta name="robots" content="index, follow" />
	<link rel="canonical" href={address} />
	<meta property="og:type" content="article" />
	<meta property="og:url" content={address} />
	<meta property="og:title" content={full} />
	<meta property="og:description" content={description} />
	<meta property="og:image" content="https://openmates.org/images/og-image.jpg" />
	<meta property="og:site_name" content="OpenMates" />
	<meta name="twitter:card" content="summary_large_image" />
	<meta name="twitter:title" content={full} />
	<meta name="twitter:description" content={description} />
	<meta name="twitter:image" content="https://openmates.org/images/og-image.jpg" />
</svelte:head>
