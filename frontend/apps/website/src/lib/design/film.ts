import type { Action } from 'svelte/action';

/** Loads and plays a film only while it is near the visible area; with reduced motion it waits for a press. */
export const film: Action<HTMLVideoElement, string> = (video, src) => {
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (still) video.controls = true;
  const seen = new IntersectionObserver((entries) => {
    if (!entries[entries.length - 1].isIntersecting) { video.pause(); return; }
    if (!video.src) video.src = src;
    if (still) return;
    video.play().catch((error: DOMException) => {
      // Leaving the area again aborts the start; a browser that forbids autoplay gets the controls.
      if (error.name === 'NotAllowedError') video.controls = true;
    });
  }, { rootMargin: '120px' });
  seen.observe(video);
  return { destroy: () => { seen.disconnect(); video.pause(); } };
};
