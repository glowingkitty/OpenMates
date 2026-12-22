<!--
  Landing section for the public Apple app beta (TASK-8596, approved on
  /dev/preview/compare/testflight-get-the-app). It replaces the old "sign up to
  test the apps" newsletter target and links straight to the public TestFlight link.
  Shown only once APPLE_APP_BETA_LIVE is on (or with ?apple_beta_preview=1).
  Apple rules: public links may be shared in marketing; labelled beta, free, plain
  "TestFlight" text, no App Store badge or Apple logo.
  Spec: specifications/features/marketing-landing (marketing-landing.apple-app-beta)
-->
<script lang="ts">
  import { TESTFLIGHT_PUBLIC_URL } from '../../appleBeta';
  import { landingCopy } from './landingLocale';

  let { language = 'en' }: { language?: 'en' | 'de' } = $props();
  let copy = $derived(landingCopy[language]);
  let steps = $derived([copy.appBetaStep1, copy.appBetaStep2, copy.appBetaStep3]);
</script>

<section class="get-the-app" aria-labelledby="get-the-app-title" data-testid="landing-get-the-app-section">
  <div class="get-the-app-copy">
    <span class="beta-badge">{copy.appBetaBadge}</span>
    <h2 id="get-the-app-title">{copy.appBetaTitle}</h2>
    <p>{copy.appBetaBody}</p>
  </div>
  <div class="get-the-app-action">
    <ol>{#each steps as step}<li>{step}</li>{/each}</ol>
    <a class="cta" href={TESTFLIGHT_PUBLIC_URL} target="_blank" rel="noopener noreferrer" data-testid="landing-testflight-link">{copy.appBetaCta}</a>
    <p class="note">{copy.appBetaNote}</p>
    <p class="note" data-testid="landing-android-note">{copy.appBetaAndroid}</p>
  </div>
</section>

<style>
  .get-the-app { max-width: 1260px; margin: auto; padding: clamp(72px, 9vw, 150px) var(--spacing-24); display: grid; grid-template-columns: minmax(220px, .8fr) minmax(280px, 1.2fr); gap: var(--spacing-24); color: var(--color-font-primary); }
  .beta-badge { display: inline-block; margin-bottom: var(--spacing-6); padding: var(--spacing-1) var(--spacing-5); border-radius: var(--radius-full); background: var(--color-grey-blue); color: var(--color-primary-start); font-size: var(--font-size-small); font-weight: 700; }
  h2 { margin: 0 0 var(--spacing-8); font-size: clamp(1.75rem, 2.6vw, 2.5rem); line-height: 1.24; }
  p, li { line-height: 1.6; }
  ol { margin: 0 0 var(--spacing-12); padding-inline-start: 1.4em; display: grid; gap: var(--spacing-3); }
  .cta { display: inline-flex; align-items: center; justify-content: center; padding: var(--spacing-6) var(--spacing-12); border-radius: var(--radius-full); background: var(--color-button-primary); color: var(--color-font-button); font-weight: 700; text-decoration: none; }
  .cta:hover { background: var(--color-button-primary-hover); }
  .cta:focus-visible { outline: 3px solid var(--color-button-primary); outline-offset: 3px; }
  .note { margin: var(--spacing-8) 0 0; color: var(--color-font-tertiary); font-size: var(--font-size-small); }
  .note + .note { margin-top: var(--spacing-4); }
  @media (max-width: 760px) { .get-the-app { grid-template-columns: 1fr; gap: var(--spacing-8); padding: var(--spacing-24) var(--spacing-8); } .cta { width: 100%; box-sizing: border-box; } }
</style>
