<!--
  Terms: the quiet line below the three buttons for people without an account (owner, 25 Dec).
  Two lines on the phone, one on a wide screen; a third part (an imprint) would find room behind it.
  The part of a text in [ ] is the link; links are bold and never underlined.
-->
<script lang="ts">
	import { locale } from 'svelte-i18n';
	import { text } from '@repo/ui';
	import { getPublicLegalUrl } from '@openmates/ui/src/config/links';
	import { F } from './strings';

	const lines = $derived(
		F.terms.map(({ words, page }) => {
			const [before, link = '', after = ''] = $text(words).split(/[[\]]/);
			return { page, before, link, after, href: getPublicLegalUrl(`/legal/${page}?lang=${encodeURIComponent($locale || 'en')}`) };
		})
	);
</script>

{#each lines as line (line.page)}
	<span>{line.before}<a href={line.href} target="_blank" rel="noopener noreferrer" data-testid="tl-first-open-{line.page}">{line.link}</a>{line.after}</span>{' '}
{/each}

<style>
	a {
		font: inherit;
		font-weight: 700;
		color: inherit;
		text-decoration: none;
		/* Easier to hit than the words are high. */
		padding: 5px 2px;
		margin: 0 -2px;
	}
	a:focus-visible {
		outline: 2px solid currentColor;
		border-radius: 6px;
	}
	@media (max-width: 699px) {
		span {
			display: block;
		}
	}
</style>
