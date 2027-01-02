<!-- "What is new": releases, posts, social posts and press mentions in one list with filters. -->
<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { replaceState } from '$app/navigation';
  import { page } from '$app/state';
  import EntryCard from './EntryCard.svelte';
  import Icon from './Icon.svelte';
  import NewsletterCard from './NewsletterCard.svelte';
  import Rail from './Rail.svelte';
  import { siteCopy, type SiteLanguage } from './copy';
  import type { Entry, ListFilter } from './types';

  let { entries, filter: initial, language, apiBaseUrl }: { entries: Entry[]; filter: ListFilter; language: SiteLanguage; apiBaseUrl: string } = $props();
  const filters = ['all', 'release', 'blog', 'social', 'press'] as const;
  const copy = $derived(siteCopy[language].list);
  const base = $derived(language === 'de' ? '/de' : '');
  // Follows the address, and changes at once when a filter is pressed.
  let filter = $derived(initial);
  // The press box stands on the release pages; the link leads to the newest version release.
  const pressUrl = $derived(`${entries.find((entry) => entry.kind === 'release' && entry.id.includes('introducing'))?.href ?? ''}#press`);
  let list: HTMLElement;

  const address = (kind: ListFilter) => kind === 'blog' ? `${base}/blog` : `${base}/news${kind === 'all' ? '' : `?show=${kind}`}`;
  const shown = $derived(entries.filter((entry) => filter === 'all' || entry.kind === filter));
  // Months share a row block until it holds an even number, so no card stands alone in the middle.
  const groups = $derived.by(() => {
    const result: { key: string; items: Entry[] }[] = [];
    for (const entry of shown.slice(1)) {
      const last = result.at(-1);
      if (last && (last.key === entry.monthKey || last.items.length % 2)) { last.items.push(entry); last.key = entry.monthKey; }
      else result.push({ key: entry.monthKey, items: [entry] });
    }
    // One last single card joins the block before it.
    if (result.length > 1 && result[result.length - 1].items.length === 1) {
      const single = result.pop();
      if (single) { const last = result[result.length - 1]; last.items.push(...single.items); last.key = single.key; }
    }
    return result;
  });
  function heading(items: Entry[]): string {
    const newest = items[0];
    const oldest = items[items.length - 1];
    if (newest.monthKey === oldest.monthKey) return newest.monthYear;
    const sameYear = newest.monthKey.slice(0, 4) === oldest.monthKey.slice(0, 4);
    return `${sameYear ? oldest.month : oldest.monthYear} ${copy.to} ${newest.monthYear}`;
  }
  const marks = () => [
    { top: 0, label: shown[0]?.monthShort ?? '' },
    ...[...list.querySelectorAll<HTMLElement>('[data-month]')].map((node) => ({ top: node.getBoundingClientRect().top + scrollY, label: node.dataset.month ?? '' })),
  ];

  function choose(event: MouseEvent, kind: ListFilter): void {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const change = async () => { filter = kind; await tick(); };
    if (document.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) document.startViewTransition(change);
    else void change();
    replaceState(address(kind), page.state);
  }
  // Links from the drawing and older posts name the filter after the #.
  function followHash(): void {
    const named = filters.find((kind) => kind === location.hash.slice(1));
    if (named) filter = named;
  }
  onMount(followHash);
</script>

<svelte:window onhashchange={followHash} />

<Rail {marks} />
<main class="in">
  <div class="top"><h1>{copy.title}</h1><a class="fp" href={pressUrl} data-testid="press-link"><Icon name="press" />{copy.forPress}</a></div>
  <div class="tabs" role="group" aria-label={copy.show}>
    {#each filters as kind (kind)}
      <a href={address(kind)} aria-current={filter === kind ? 'true' : undefined} data-testid={`news-filter-${kind}`} onclick={(event) => choose(event, kind)}><Icon name={kind} />{copy.kinds[kind]}</a>
    {/each}
  </div>
  <div bind:this={list} data-testid="news-list" data-filter={filter}>
    {#if shown[0]}<EntryCard entry={shown[0]} big />{/if}
    {#each groups as group (group.items[0].id)}
      <h2 class="mon" data-month={group.items[0].monthShort}><Icon name="cal" />{heading(group.items)}</h2>
      <div class="g">{#each group.items as entry (entry.id)}<EntryCard {entry} />{/each}</div>
    {/each}
  </div>
  <NewsletterCard {apiBaseUrl} {language} />
</main>
