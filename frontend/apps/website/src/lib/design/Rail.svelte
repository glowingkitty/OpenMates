<!-- The line at the left edge: it shows where you are on the page, as in the app. -->
<script lang="ts">
  import { onMount } from 'svelte';
  interface Mark { top: number; label: string; id?: string }
  let { marks, onplace }: { marks: () => Mark[]; onplace?: (id: string | undefined) => void } = $props();
  let offset = $state(24);
  let label = $state('');

  onMount(() => {
    let frame = 0;
    const place = () => {
      frame = 0;
      const max = document.documentElement.scrollHeight - innerHeight;
      const all = marks();
      const current = all.filter((mark) => mark.top <= scrollY + innerHeight * .42).pop() ?? all[0];
      offset = 24 + (innerHeight - 60) * Math.min(1, max > 0 ? scrollY / max : 0);
      label = current?.label ?? '';
      onplace?.(current?.id);
    };
    const queue = () => { frame ||= requestAnimationFrame(place); };
    addEventListener('scroll', queue, { passive: true });
    const size = new ResizeObserver(queue);
    size.observe(document.body);
    addEventListener('resize', queue);
    // Not at once: the page beside this line is connected only after this has run.
    queue();
    return () => { removeEventListener('scroll', queue); removeEventListener('resize', queue); size.disconnect(); cancelAnimationFrame(frame); };
  });
</script>

<div id="rail" aria-hidden="true"><div id="now" style:transform={`translateY(${offset}px)`}><i></i><span>{label}</span></div></div>
