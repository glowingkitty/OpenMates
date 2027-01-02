// Renders deck.html to per-slide PNGs and one PDF. Runs in E2B from the repo root.
const path = require('path'); const fs = require('fs');
const { createRequire } = require('module');
const { chromium } = createRequire(path.resolve('frontend/apps/web_app/package.json'))('@playwright/test');
const base = path.resolve('docs/design-concepts/voice-first-2026-12');
const names = ['cover','design-language','principles','voice-directions','voice-states','voice-devices','natural-language-activity','edit-selection-docs-slides','edit-selection-images-screenshots','proactive-levels','proactive-privacy','crossdevice-overview','flow-work-coding','flow-work-docs-research','flow-everyday-travel','flow-everyday-shopping','flow-learning-language','flow-learning-study','handoff-rules','lessons-from-ai-use','best-agent-system','navigation-onboarding-mates','orchestration-conductor','living-wallpaper','agents-in-calls','agents-in-calls-flow','priorities'];
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1.5 });
  await p.goto('file://' + base + '/tools/deck.html'); await p.waitForTimeout(1500);
  await p.evaluate(() => document.fonts.ready);
  fs.mkdirSync(base + '/mockups', { recursive: true });
  const ids = await p.$$eval('section.slide', e => e.map(s => s.id));
  for (let i = 0; i < ids.length; i++) {
    const el = await p.$('#' + ids[i]);
    await el.screenshot({ path: `${base}/mockups/${String(i + 1).padStart(2, '0')}-${names[i] || ids[i]}.png` });
  }
  await p.pdf({ path: base + '/OpenMates-voice-first-design-concept.pdf', width: '1600px', height: '900px', printBackground: true });
  await b.close(); console.log('rendered', ids.length);
})();
