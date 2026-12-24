<!-- A blog post, a release or a social post. -->
<script lang="ts">
  import { art } from './art';
  import EntryCard from './EntryCard.svelte';
  import Icon from './Icon.svelte';
  import PressBox from './PressBox.svelte';
  import Rail from './Rail.svelte';
  import { siteCopy, type SiteLanguage } from './copy';
  import type { ArticleView } from './types';

  let { article, language }: { article: ArticleView; language: SiteLanguage } = $props();
  const site = $derived(siteCopy[language]);
  const copy = $derived(site.article);
  const nextTitle = $derived(article.kind === 'release' ? copy.more : article.kind === 'blog' ? copy.next : copy.moreNews);
  const contents = $derived([
    ...article.headings,
    ...(article.kind === 'release' ? [{ id: 'press', text: site.list.forPress }] : []),
    ...(article.kind === 'blog' ? [{ id: 'more', text: nextTitle }] : []),
  ]);
  let current = $state<string | undefined>();
  let root: HTMLElement;
  const marks = () => [...root.querySelectorAll<HTMLElement>('h2[id]')].map((node) => ({ top: node.getBoundingClientRect().top + scrollY, label: '', id: node.id }));
  /** Addresses inside plain social text become links; everything else stays text. */
  const linked = $derived(article.lead.split(/(https?:\/\/[^\s]+)/));
</script>

<Rail {marks} onplace={(id) => { current = id; }} />
{#if article.kind !== 'social' && article.headings.length}
  <nav class="toc" data-testid="article-contents" aria-label={copy.toc}>
    {#each contents as item (item.id)}<a href={`#${item.id}`} aria-current={current === item.id ? 'true' : undefined}>{item.text}</a>{/each}
  </nav>
{/if}
<main class="art in" bind:this={root}>
  <article data-testid="newsroom-article" class="article-markdown">
    <div class="kind"><Icon name={article.kind} />{site.list.kind[article.kind]}</div>
    <h1>{article.title}</h1>
    <div class="meta">
      {#if article.kind === 'blog'}
        <img src="/publications/authors/marco.jpg" alt="" width="50" height="50" />
        <span><b><a href="https://www.linkedin.com/in/marco0/" target="_blank" rel="noopener noreferrer author" title={copy.profile}>{copy.founder}</a></b>{article.date} · {article.readTime}</span>
      {:else}
        <span>{article.date} · {article.kind === 'release' ? copy.newsroom : 'OpenMates'}</span>
      {/if}
    </div>
    {#if article.media?.type === 'video'}
      <!-- The published announcement videos carry their text in the picture. -->
      <!-- svelte-ignore a11y_media_has_caption -->
      <div class="p" class:post={article.kind === 'social'}><video src={article.media.url} poster={article.media.poster} aria-label={article.media.alt} controls playsinline preload="none"></video></div>
    {:else if article.art}
      <!-- Repository-owned illustrations from art.ts. -->
      <!-- eslint-disable-next-line svelte/no-at-html-tags -->
      <div class="p">{@html art[article.art]}</div>
    {:else if article.media}
      <div class="p" class:post={article.kind === 'social'}><img src={article.media.poster ?? article.media.url} alt={article.media.alt} /></div>
    {/if}
    {#if article.kind === 'social'}
      <p class="lead">{#each linked as piece, index (index)}{#if index % 2}<a href={piece} target="_blank" rel="noopener noreferrer">{piece}</a>{:else}{piece}{/if}{/each}</p>
      <div class="bs" style="margin-top:26px">
        {#each article.socialLinks as link (link.href)}<a href={link.href} target="_blank" rel="noopener noreferrer" aria-label={link.label}><Icon name="leave" />{link.platform}</a>{/each}
      </div>
    {:else}
      {#if article.lead}<p class="lead">{article.lead}</p>{/if}
      <!-- The server renders publication Markdown with raw HTML disabled. -->
      {#each article.parts as part, index (index)}
        <!-- eslint-disable-next-line svelte/no-at-html-tags -->
        {@html part.html}
        {#if part.features}
          <div class="nw">
            <!-- eslint-disable-next-line svelte/no-at-html-tags -->
            {#each part.features as feature (feature.art)}<div><span class="p">{@html art[feature.art]}</span><h3>{feature.title}</h3>{@html feature.html}</div>{/each}
          </div>
          <!-- eslint-disable-next-line svelte/no-at-html-tags -->
          {@html part.after ?? ''}
        {/if}
      {/each}
      {#if article.signed}<div class="meta"><img src="/publications/authors/marco.jpg" alt="" width="50" height="50" /><span><b>{copy.marco}</b>{copy.role}</span></div>{/if}
    {/if}
  </article>
  {#if article.kind === 'release'}<PressBox {language} />{/if}
  {#if article.next.length}
    <h2 id="more">{nextTitle}</h2>
    <div class="g" style="margin-top:20px">{#each article.next as entry (entry.id)}<EntryCard {entry} plain />{/each}</div>
  {/if}
</main>
