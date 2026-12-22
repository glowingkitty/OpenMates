<!-- Current look: landing header (all devices), newsletter with the Apple beta opt-in, start screen with no app hint. -->
<script lang="ts">
  import PublicSiteHeader from '@repo/public-site/components/landing/PublicSiteHeader.svelte';
  import NewsletterSignup from '@repo/public-site/components/NewsletterSignup.svelte';
  import StartScreenRowPreviewHarness from '../../welcome/StartScreenRowPreviewHarness.svelte';
  const app = 'https://app.dev.openmates.org';
  const site = 'https://landing.dev.openmates.org';
</script>

<div class="board" data-testid="proposal-board">
  <h3>Landing header (iPhone, iPad, Mac, others)</h3>
  <PublicSiteHeader appBaseUrl={app} websiteBaseUrl={site} language="en" onLanguageChange={() => {}} />
  <h3>Landing: devices link goes to the newsletter with "Apple app beta updates"</h3>
  <NewsletterSignup apiBaseUrl={app} websiteBaseUrl={site} language="en" />
  <h3>Web app start screen (iPhone/iPad): no app hint</h3>
  <StartScreenRowPreviewHarness ownCount={4} inspirationCount={2} showUpcoming={false} guest={true} />
</div>

<style>
  .board { display: grid; grid-template-columns: minmax(0, 1fr); width: 100%; max-width: 100%; box-sizing: border-box; overflow-x: clip; gap: var(--spacing-6); padding-bottom: var(--spacing-24); background: var(--color-grey-0); }
  h3 { margin: var(--spacing-12) var(--spacing-8) 0; font-size: var(--font-size-small); color: var(--color-font-tertiary); text-transform: uppercase; letter-spacing: .04em; }
</style>
