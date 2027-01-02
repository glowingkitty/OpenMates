<!-- One moment of the day on the start page: time, text and a short film. -->
<script lang="ts">
  import Icon from './Icon.svelte';
  import type { DayMoment } from './copy';
  import { film } from './film';
  let { moment, right = false, first = false, id, soon }: { moment: DayMoment; right?: boolean; first?: boolean; id?: string; soon?: string } = $props();
</script>

<section class="mo" class:r={right} class:first {id}>
  <div class="in">
    <div class="tx">
      <div class="hr"><span class="hic"><Icon name={moment.icon} width={2} /></span><time>{moment.time}</time>{#if soon}<span class="soon" data-testid="landing-soon">{soon}</span>{/if}</div>
      <h2>{moment.title}</h2>
      <p class="big">{moment.text}</p>
      {#if moment.points}<ul>{#each moment.points as point (point.text)}<li><Icon name={point.icon} width={2.2} /><span>{point.text}</span></li>{/each}</ul>{/if}
      {#if moment.say}<p class="say">{moment.say}</p>{/if}
    </div>
    <div><div class="ph"><video poster={`/site/${moment.film}.jpg`} muted loop playsinline preload="none" aria-label={moment.label} use:film={`/site/${moment.film}.mp4`}></video></div></div>
  </div>
</section>
