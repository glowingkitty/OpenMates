<!-- The line of the start page: its clock follows the times written in the sections. -->
<script lang="ts">
  import { onMount } from 'svelte';
  let night = $state(false);
  let offset = $state(24);
  let clock = $state('');
  const DAY_START = 7 * 60;
  const DAY_END = 23 * 60 + 30;

  onMount(() => {
    let frame = 0;
    let marks: [number, number][] = [];
    const page = document.documentElement;
    const dusk = document.querySelector<HTMLElement>('.om-landing .dusk');
    const place = () => {
      frame = 0;
      const y = scrollY;
      const max = page.scrollHeight - innerHeight;
      const found = marks.findIndex((mark) => mark[0] >= y);
      const index = found < 0 ? marks.length - 1 : Math.max(1, found);
      const [from, to] = [marks[index - 1], marks[index]];
      const share = Math.max(0, Math.min(1, (y - from[0]) / ((to[0] - from[0]) || 1)));
      const minutes = Math.round((from[1] + (to[1] - from[1]) * share) / 5) * 5;
      offset = 24 + (innerHeight - 60) * Math.min(1, max > 0 ? y / max : 0);
      clock = `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
      night = dusk ? dusk.getBoundingClientRect().top + dusk.offsetHeight * .2 < offset : false;
    };
    const measure = () => {
      marks = [[0, DAY_START], ...[...document.querySelectorAll('.om-landing time')].map((node): [number, number] => {
        const [hours, minutes] = (node.textContent ?? '').split(':').map(Number);
        return [node.getBoundingClientRect().top + scrollY - innerHeight * .4, hours * 60 + minutes];
      }), [page.scrollHeight - innerHeight, DAY_END]];
      place();
    };
    const queue = () => { frame ||= requestAnimationFrame(place); };
    addEventListener('scroll', queue, { passive: true });
    addEventListener('resize', measure);
    const size = new ResizeObserver(measure);
    size.observe(document.body);
    measure();
    return () => { removeEventListener('scroll', queue); removeEventListener('resize', measure); size.disconnect(); cancelAnimationFrame(frame); };
  });
</script>

<div id="rail" class:n={night} aria-hidden="true"><div id="now" style:transform={`translateY(${offset}px)`}><i></i><span>{clock}</span></div></div>
