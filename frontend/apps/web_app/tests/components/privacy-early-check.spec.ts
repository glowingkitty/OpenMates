// playwright-account: not_required reason=isolated_component_preview
/** With the real model: a text that was partly looked through while it was written gives the same matches as one that was not. */
import { test, expect } from '../helpers/cookie-audit';
import { waitForComponentPreview } from '../helpers/component-preview';

const PREVIEW = '/dev/preview/enter_message/MessageInputPIIPreview?chrome=0&theme=light&background=%23dbeafe&width=680';
const FILLER = 'please keep the parcel dry and leave it by the side door when nobody opens because the bell is broken'.split(' ');
const DETAILS = 'Amina Okafor lives at 42 Maple Avenue, Bristol BS1 4QA, and reads private.reference@example.net every day';
/** The details begin at every place of a window, which begin every 8 words. */
const TEXTS = Array.from({ length: 8 }, (_, shift) =>
  `${FILLER.slice(0, 4 + shift).join(' ')}. ${DETAILS}, so ${FILLER.join(' ')}. Thank you, Eleanor Whitmore`);

type Hook = {
  ahead: (whole: string[], growing: string) => Promise<void>;
  full: (text: string) => Promise<{ type: string; match: string; startIndex: number; endIndex: number }[]>;
  load: () => Promise<void>;
};

// contract-test: direct surface=gui.web assertions=pii.web.local-bounded-inference
test('the real model gives the same matches with and without an early check', async ({ page }) => {
  test.setTimeout(420_000);
  const availability = { active: true, can_send_text: true, reason: null };
  await page.route('**/v1/settings/server-status', route => route.fulfill({ json: {
    is_self_hosted: false, payment_enabled: true, server_edition: 'development', ai_models_configured: true, anonymous_free_usage: availability,
  } }));
  await page.route('**/v1/anonymous/free-usage/status**', route => route.fulfill({ json: availability }));
  await page.goto(PREVIEW);
  await waitForComponentPreview(page);
  await expect(page.getByTestId('composer-focus-fixture')).toHaveAttribute('data-ready', 'true');
  const results = await page.evaluate(async (texts) => {
    const { ahead, full, load } = (window as unknown as { __piiEarlyCheck: Hook }).__piiEarlyCheck;
    const look = async (text: string) => {
      const began = performance.now();
      const found = (await full(text)).map(({ type, match, startIndex, endIndex }) => [type, match, startIndex, endIndex].join('|'));
      return { found, ms: Math.round(performance.now() - began) };
    };
    await load();
    // All without an early check first: nothing is remembered yet.
    const plain = [];
    for (const text of texts) plain.push(await look(text));
    const out = [];
    for (const [index, text] of texts.entries()) {
      // Pieces as they arrive, cut inside the name, the street and the address of the e-mail.
      for (const word of ['kafor', 'aple', 'reference', 'Whit']) await ahead([], text.slice(0, text.indexOf(word) + 2));
      out.push({ plain: plain[index], early: await look(text) });
    }
    return out;
  }, TEXTS);
  await test.info().attach('early-check-timings', { body: JSON.stringify(results.map(({ plain, early }) => ({ plain: plain.ms, early: early.ms, matches: plain.found.length }))), contentType: 'application/json' });
  console.log('[early check] ms per text', JSON.stringify(results.map(({ plain, early }) => [plain.ms, early.ms, plain.found.length])));
  for (const { plain, early } of results) {
    expect(plain.found.join('\n')).toContain('private.reference@example.net');
    expect(plain.found.join('\n')).toContain('Okafor');
    expect(plain.found.join('\n')).toContain('Maple');
    expect(early.found).toEqual(plain.found);
  }
});
