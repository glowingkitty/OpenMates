import type { UiProposal } from '../types';

/** Owner decision 23 Dec 2026 (TASK-475): no purchases in the Apple app until it is in the App Store. */
const proposal: UiProposal = {
  title: 'Apple app: Billing without buying (no Stripe in the app)',
  summary:
    'Left: Billing in the Apple app today; "Buy credits" and "Auto top-up" open the Stripe checkout. Right: in the Apple app both entries are gone and your line takes their place. Any other purchase page (gift card buy, support, low-balance prompt, signup payment step) shows only that line, no checkout and no link. The web is unchanged. Other variants: proposedPurchasePage, proposedGerman.',
  reuses: [
    'SettingsItem submenu rows (as on the Billing page today)',
    'settings.css .settings-note (the neutral line)',
    'SettingsBilling balance display'
  ],
  before: { component: 'ui-proposals/apple-app-no-purchases/After', variant: 'current' },
  after: { component: 'ui-proposals/apple-app-no-purchases/After', variant: 'proposed' },
  width: 440,
  height: 520
};

export default proposal;
