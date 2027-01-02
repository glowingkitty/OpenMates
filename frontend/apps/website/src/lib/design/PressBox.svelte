<!-- Press contact: kit, address and news by email. -->
<script lang="ts">
  import Icon from './Icon.svelte';
  import { siteCopy, type SiteLanguage } from './copy';
  let { language }: { language: SiteLanguage } = $props();
  const copy = $derived(siteCopy[language]);
</script>

<div class="pr">
  <h2 id="press" style="margin:0">{copy.list.forPress}</h2>
  <p>{copy.article.pressText}</p>
  <div class="bs">
    <a href="mailto:press@openmates.org?subject=OpenMates%20press%20kit"><Icon name="dl" />{copy.article.kit}</a>
    <a href="mailto:press@openmates.org"><Icon name="ml" />press@openmates.org</a>
    <a href={`${language === 'de' ? '/de' : ''}/news#newsletter`}><Icon name="bell" />{copy.article.byMail}</a>
  </div>
</div>
