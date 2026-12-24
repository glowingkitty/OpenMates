<!-- One release, post or press mention, as a picture with its title. -->
<script lang="ts">
  import { art } from './art';
  import Icon from './Icon.svelte';
  import type { Entry } from './types';
  let { entry, big = false, plain = false }: { entry: Entry; big?: boolean; plain?: boolean } = $props();
  const colours = { release: '#4867cd', blog: '#7a46c9', social: '#0f7c8c', press: '#b4531a' } as const;
</script>

<a class="c" class:big href={entry.href} target={entry.external ? '_blank' : undefined} rel={entry.external ? 'noopener noreferrer' : undefined} data-testid="news-entry" data-kind={entry.kind}>
  <!-- Repository-owned illustrations from art.ts. -->
  <!-- eslint-disable-next-line svelte/no-at-html-tags -->
  <span class="p">{#if entry.art}{@html art[entry.art]}{:else if entry.image}<img src={entry.image} alt="" loading={big ? undefined : 'lazy'} decoding="async" />{/if}{#if entry.playable && !plain}<i class="pl"><Icon name="play" /></i>{/if}</span>
  {#if plain}
    <span class="t" style="grid-template-columns:1fr"><span><b>{entry.title}</b></span></span>
  {:else}
    <span class="t"><i style:background={colours[entry.kind]}><Icon name={entry.kind} /></i><span><b>{entry.title}</b><small>{entry.day}{entry.detail ? ` · ${entry.detail}` : ''}</small></span></span>
  {/if}
</a>
