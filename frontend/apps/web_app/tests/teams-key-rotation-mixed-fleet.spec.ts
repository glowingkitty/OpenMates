/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers expose CommonJS exports. */
/**
 * Mixed-fleet Team key rotation, the new client claims first through OMTK2 (see helpers/rotation-mixed-fleet.ts).
 */
export {};
import type { Browser, Page, TestInfo } from '@playwright/test';
import { runMixedFleetRotation } from './helpers/rotation-mixed-fleet';

const { test } = require('./helpers/cookie-audit');
const { skipIfFeaturesDisabled } = require('./helpers/env-guard');

test.describe.configure({ retries: 0 });

// contract-test: direct surface=cli assertions=teams.direct-chat.post-quantum-envelopes,teams.membership.role-gated
test('after a Team key rotation the new CLI claims through OMTK2 and reads pre-rotation chats, the alpha.2 CLI reads its write and the removed member is locked out', async (
  { page, browser }: { page: Page; browser: Browser }, testInfo: TestInfo,
) => {
  test.setTimeout(1_140_000);
  await skipIfFeaturesDisabled(test, page, ['platform:teams']);
  await runMixedFleetRotation(page, browser, testInfo, 'new-first');
});
