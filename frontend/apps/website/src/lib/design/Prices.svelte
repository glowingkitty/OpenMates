<!-- What real chats cost: six public example chats with the credits that were charged. Numbers: scripts/real-chats.mjs. -->
<script lang="ts">
  import Icon from './Icon.svelte';
  import { siteCopy, type SiteLanguage } from './copy';
  import real from './realChats.json';

  let { appBaseUrl, language }: { appBaseUrl: string; language: SiteLanguage } = $props();
  const copy = $derived(siteCopy[language].prices);
  const number = (value: number) => value.toLocaleString(language === 'de' ? 'de-DE' : 'en-US', { maximumFractionDigits: 1 });
</script>

<section class="mo prices" id="prices" data-testid="landing-prices"><div class="in" style="display:block">
  <div class="hr"><span class="hic"><Icon name="euro" width={2} /></span></div>
  <h2>{copy.title}</h2>
  <p class="big">{copy.text}</p>
  <div class="pc">
    {#each real.chats as chat (chat.id)}
      <a href={`${appBaseUrl}/example/${chat.slug}`} data-testid="landing-price" data-credits={chat.credits}>
        <img src={`/site/price-${chat.id}-${language}.webp`} width="400" height="250" alt="" loading="lazy" decoding="async" />
        <b>{number(chat.cents)} {copy.cents}</b>
        <span>{copy.questions[chat.id as keyof typeof copy.questions]}</span>
      </a>
    {/each}
  </div>
  <p class="nt">{copy.note(number(real.pack.credits), real.pack.euro, number(real.smallest.credits), real.smallest.euro)}</p>
  <!-- #apps: this site is live before the app. An older /docs page opens as it is, the new one goes on to "Apps and prices". -->
  <div class="cta"><a class="lt" href={`${appBaseUrl}/docs#apps`} data-testid="landing-all-prices">{copy.all}</a></div>
</div></section>
