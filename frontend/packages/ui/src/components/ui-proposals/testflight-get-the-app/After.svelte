<!-- Proposed look for TASK-8596: public TestFlight link on the landing page and in the web app. -->
<script lang="ts">
  import AfterHeader from './AfterHeader.svelte';
  import AfterNewsletter from './AfterNewsletter.svelte';
  import GetTheAppSection from './GetTheAppSection.svelte';
  import HomeAppCard from './HomeAppCard.svelte';
  import Notification from '../../Notification.svelte';
  import StartScreenRowPreviewHarness from '../../welcome/StartScreenRowPreviewHarness.svelte';
  const app = 'https://app.dev.openmates.org';
  const site = 'https://landing.dev.openmates.org';
  const notice = {
    id: 'preview-testflight-notice', type: 'info' as const,
    title: 'iPhone & iPad app',
    message: 'Try the OpenMates app for iPhone & iPad (beta). Free via TestFlight, Apple’s app for beta testing.',
    actionLabel: 'Get the app', onAction: () => {},
    secondaryActionLabel: 'Not now', onSecondaryAction: () => {},
    dismissible: true
  };
</script>

<div class="board" data-testid="proposal-board">
  <p class="rules" data-testid="testflight-rules-note">Apple rules checked: public TestFlight links may be shared in marketing; labelled "beta", free, plain "TestFlight" text, no App Store badge or Apple logo.</p>
  <h3>1. Landing header on iPhone / iPad: "Get the app" pill, smaller "Open web app" link to its left</h3>
  <AfterHeader appBaseUrl={app} websiteBaseUrl={site} language="en" onLanguageChange={() => {}} appleTouch={true} />
  <h3>Mac and all other devices: unchanged</h3>
  <AfterHeader appBaseUrl={app} websiteBaseUrl={site} language="en" onLanguageChange={() => {}} appleTouch={false} />
  <h3>2. Landing: new "Get the app" section (devices link scrolls here)</h3>
  <GetTheAppSection />
  <h3>3. Newsletter without "Apple app beta updates"</h3>
  <AfterNewsletter apiBaseUrl={app} websiteBaseUrl={site} language="en" />
  <h3>4A. Web app, iPhone/iPad: notice a few seconds after opening (shown once)</h3>
  <div class="notice"><Notification notification={notice} /></div>
  <h3>4B. Web app, iPhone/iPad: card below the example chats (recommended)</h3>
  <div class="home">
    <StartScreenRowPreviewHarness ownCount={4} inspirationCount={2} showUpcoming={false} guest={true} />
    <div class="card-row"><HomeAppCard /></div>
  </div>
</div>

<style>
  .board { display: grid; grid-template-columns: minmax(0, 1fr); width: 100%; max-width: 100%; box-sizing: border-box; overflow-x: clip; gap: var(--spacing-6); padding-bottom: var(--spacing-24); background: var(--color-grey-0); }
  h3 { margin: var(--spacing-12) var(--spacing-8) 0; font-size: var(--font-size-small); color: var(--color-font-tertiary); text-transform: uppercase; letter-spacing: .04em; }
  .rules { margin: var(--spacing-8); padding: var(--spacing-6) var(--spacing-8); border-radius: var(--radius-4); background: var(--color-grey-blue); font-size: var(--font-size-small); line-height: 1.5; }
  .notice { position: relative; padding: var(--spacing-8); background: var(--color-grey-20); }
  /* On a phone the real notice is 100vw - 40px wide; inside this padded board, match that by the board width. */
  .notice :global(.notification) { max-width: 100%; }
  .home { background: var(--color-grey-20); }
  /* Sits where the card would go in ActiveChat: centred below the row, above the suggestions. */
  .card-row { display: flex; justify-content: center; padding: 0 var(--spacing-8) var(--spacing-12); }
</style>
