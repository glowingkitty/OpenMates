<!--
  Proposal: landing section that replaces the old "sign up to test the apps" flow.
  It links straight to the public TestFlight link and explains TestFlight in one line.
  Apple rules (checked 22 Dec 2026): public links may be shared in marketing; no
  App Store badge (only for apps on the App Store); the beta is free and labelled beta.
-->
<script lang="ts">
  let { testflightUrl = 'https://testflight.apple.com/join/jbHpeV9F', language = 'en' }: { testflightUrl?: string; language?: 'en' | 'de' } = $props();
  const copy = {
    en: {
      badge: 'Beta',
      title: 'Get OpenMates on your iPhone & iPad',
      body: 'The OpenMates app for iPhone and iPad is in public beta. You join it through TestFlight, Apple’s free app for trying apps before they reach the App Store.',
      steps: ['Open the link on your iPhone or iPad.', 'If asked, install TestFlight from the App Store.', 'Tap Accept, then Install.'],
      cta: 'Join the beta on TestFlight',
      note: 'Free. Beta versions can still have bugs; you can send feedback from the TestFlight app. The Mac app follows soon.'
    },
    de: {
      badge: 'Beta',
      title: 'OpenMates auf iPhone & iPad',
      body: 'Die OpenMates-App für iPhone und iPad ist in der öffentlichen Beta. Du nimmst über TestFlight teil, Apples kostenlose App zum Testen von Apps vor ihrem Start im App Store.',
      steps: ['Öffne den Link auf deinem iPhone oder iPad.', 'Installiere TestFlight aus dem App Store, falls nötig.', 'Tippe auf Akzeptieren und dann auf Installieren.'],
      cta: 'Bei TestFlight an der Beta teilnehmen',
      note: 'Kostenlos. Beta-Versionen können noch Fehler haben; Feedback kannst du direkt in der TestFlight-App senden. Die Mac-App folgt bald.'
    }
  };
  let t = $derived(copy[language]);
</script>

<section class="get-the-app" id="get-the-app" aria-labelledby="get-the-app-title" data-testid="landing-get-the-app-section">
  <div class="get-the-app-copy">
    <span class="beta-badge">{t.badge}</span>
    <h2 id="get-the-app-title">{t.title}</h2>
    <p>{t.body}</p>
  </div>
  <div class="get-the-app-action">
    <ol>{#each t.steps as step}<li>{step}</li>{/each}</ol>
    <a class="cta" href={testflightUrl} target="_blank" rel="noopener noreferrer" data-testid="landing-testflight-link">{t.cta}</a>
    <p class="note">{t.note}</p>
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
  .note { margin-top: var(--spacing-8); color: var(--color-font-tertiary); font-size: var(--font-size-small); }
  @media (max-width: 760px) { .get-the-app { grid-template-columns: 1fr; gap: var(--spacing-8); padding: var(--spacing-24) var(--spacing-8); } .cta { width: 100%; box-sizing: border-box; } }
</style>
