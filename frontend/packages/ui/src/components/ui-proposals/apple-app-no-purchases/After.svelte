<!--
  UI proposal (TASK-475): Settings > Billing inside the Apple app while buying credits in the
  app is not available (owner decision 23 Dec 2026). Today the app shows the web Billing page:
  "Buy credits" and "Auto top-up" open the Stripe checkout. Proposed: in the Apple app these two
  entries are gone and one neutral line takes their place; balance, invoices, billing address,
  gift cards (redeem only) and usage stay. Every purchase page reached another way (a link, a
  low-balance prompt, gift card buy, support, signup payment step) shows the same line instead
  of a checkout. Wording is the owner's. Fixture text only, never imported by product code.
  Variants: current (today in the app), proposed (Billing overview), proposedPurchasePage
  (what a purchase page shows instead of the checkout), proposedGerman.
-->
<script lang="ts">
  import SettingsItem from '../../SettingsItem.svelte';

  let {
    behaviour = 'proposed',
    page = 'overview',
    language = 'en',
    credits = 12480,
  }: {
    behaviour?: 'current' | 'proposed';
    page?: 'overview' | 'purchase';
    language?: 'en' | 'de';
    credits?: number;
  } = $props();

  const notice = $derived(
    language === 'de'
      ? 'Credits kannst du in dieser App noch nicht kaufen. Das kommt bald.'
      : "Buying credits isn't available in this app yet. It's coming soon."
  );
  const formatted = $derived(credits.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.'));
</script>

<div class="proposal-page">
  {#if page === 'purchase'}
    <div class="settings-note" data-testid="apple-purchase-unavailable"><p>{notice}</p></div>
  {:else}
    <div class="balance-info">
      <div class="balance-display">
        <span class="coin-icon"></span>
        <span class="balance-amount">{formatted}</span>
        <span class="balance-label">{language === 'de' ? 'Credits' : 'credits'}</span>
      </div>
    </div>

    {#if behaviour === 'current'}
      <SettingsItem type="submenu" icon="subsetting_icon coins" title="Buy credits" onClick={() => {}} />
      <SettingsItem type="submenu" icon="subsetting_icon reload" title="Auto top-up" onClick={() => {}} />
    {:else}
      <div class="settings-note" data-testid="apple-purchase-unavailable"><p>{notice}</p></div>
    {/if}
    <SettingsItem type="submenu" icon="subsetting_icon document" title={language === 'de' ? 'Rechnungen' : 'Invoices'} onClick={() => {}} />
    <SettingsItem type="submenu" icon="subsetting_icon pin" title={language === 'de' ? 'Rechnungsadresse' : 'Billing address'} onClick={() => {}} />
    <SettingsItem type="submenu" icon="subsetting_icon icon_gift" title={language === 'de' ? 'Geschenkkarten' : 'Gift cards'} onClick={() => {}} />
  {/if}
</div>

<style>
  .proposal-page { padding: var(--spacing-4) 0; width: 100%; box-sizing: border-box; }
  .balance-info { padding: var(--spacing-5); margin-bottom: var(--spacing-4); }
  .balance-display {
    display: flex; align-items: center; justify-content: center; gap: var(--spacing-5);
    padding: var(--spacing-8); background: var(--color-grey-10);
    border-radius: var(--radius-5); box-shadow: var(--shadow-xs);
  }
  .balance-amount { color: var(--color-grey-100); font-size: var(--font-size-h2-mobile); font-weight: 600; }
  .balance-label { color: var(--color-grey-60); font-size: var(--font-size-small); }
  .coin-icon {
    width: 28px; height: 28px;
    -webkit-mask-image: url('@openmates/ui/static/icons/coins.svg'); -webkit-mask-size: contain; -webkit-mask-repeat: no-repeat;
    mask-image: url('@openmates/ui/static/icons/coins.svg'); mask-size: contain; mask-repeat: no-repeat;
    background-color: var(--color-grey-90);
  }
</style>
