<!--
  Credits: what is left, the use of the last seven days and the ways to pay (drawing `PG.credits`).
  Buying, topping up, invoices and gift cards open the current app's pages with their own checks.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { loadReferralStatus, referralStatus } from '@openmates/ui/src/services/referralService';
	import { userProfile } from '@openmates/ui/src/stores/userProfile';
	import Glyph from '../../core/Glyph.svelte';
	import SettingGroup from '../SettingGroup.svelte';
	import SettingRow from '../SettingRow.svelte';
	import { openAppPage } from '../appPage';
	import { USAGE } from '../leaf/leafRoutes';
	import { S } from '../strings';
	import { C } from '../stringsCredits';
	import { dayName, heightOf, loadWeek, type UsedDay } from '../weekUsage';

	let week = $state.raw<UsedDay[]>();
	let failed = $state(false);
	const credits = $derived($userProfile.credits ?? 0);
	const topUp = $derived($userProfile.auto_topup_low_balance_enabled);

	async function load(): Promise<void> {
		failed = false;
		try {
			week = await loadWeek();
		} catch (error) {
			failed = true;
			console.error('[timeline/settings] The use of the week could not be loaded:', error);
		}
	}
	onMount(() => {
		void load();
		void loadReferralStatus();
	});
</script>

<div class="big3">
	<div><h1 data-testid="tl-set-balance">{credits.toLocaleString('en')}</h1><p>{C.left}</p></div>
	<button class="buy" data-testid="tl-set-buy" onclick={() => openAppPage('billing/buy-credits')}><Glyph name="p" size={19} width={2.4} />{C.buy}</button>
</div>

<h2><i class="ci"><Glyph name="ch3" size={18} /></i>{C.week}</h2>
{#if failed}
	<p class="say" role="alert">{C.failed} <button class="again" data-testid="tl-set-week-again" onclick={load}>{C.again}</button></p>
{:else if week?.every((day) => day.credits === 0)}
	<p class="say" data-testid="tl-set-week-none">{C.nothing}</p>
{:else}
	<div class="wk" data-testid="tl-set-week">
		{#each week ?? [] as day (day.date)}
			<span role="img" aria-label={`${dayName(day.date)}: ${S.credits(day.credits)}`} title={S.credits(day.credits)}><i style:height="{heightOf(day, week ?? [])}%"></i><em>{dayName(day.date)}</em></span>
		{/each}
	</div>
{/if}
<div class="gap"></div>
<SettingGroup>
	<SettingRow glyph="ch3" title={C.usage} note={C.usageNote} testId="tl-set-usage" onOpen={() => openAppPage(USAGE)} />
	<SettingRow glyph="rf" title={C.topUp} value={topUp === undefined ? undefined : topUp ? C.on : C.off} testId="tl-set-topup" onOpen={() => openAppPage('billing/auto-topup')} />
</SettingGroup>
<SettingGroup heading={C.payment} glyph="ca2">
	<SettingRow glyph="iv" title={C.invoices} testId="tl-set-invoices" onOpen={() => openAppPage('billing/invoices')} />
	<SettingRow glyph="hm2" title={C.address} testId="tl-set-billing-address" onOpen={() => openAppPage('billing/address')} />
	<SettingRow glyph="gf" title={C.giftCards} testId="tl-set-gift-cards" onOpen={() => openAppPage('billing/gift-cards')} />
	{#if $referralStatus?.available}
		<SettingRow glyph="if" title={C.invite} testId="tl-set-invite" onOpen={() => openAppPage('billing/referral-code')} />
	{/if}
</SettingGroup>

<style>
	.big3 {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 14px;
		margin-top: 10px;
		padding: 20px;
		border-radius: 24px;
		background: #fdebd3;
		color: #17191e;
	}
	.big3 h1 {
		font-size: 44px;
		line-height: 1;
		letter-spacing: -0.03em;
	}
	.big3 p {
		margin-top: 4px;
	}
	.buy {
		display: flex;
		align-items: center;
		gap: 7px;
		height: 44px;
		padding: 0 17px;
		border-radius: 22px;
		background: #4867cd;
		color: white;
		font-size: 15px;
		font-weight: 600;
		white-space: nowrap;
	}
	.wk {
		display: flex;
		align-items: flex-end;
		gap: 9px;
		height: 150px;
	}
	.wk span {
		display: flex;
		flex: 1;
		flex-direction: column;
		align-items: center;
		justify-content: flex-end;
		gap: 6px;
		height: 100%;
		color: var(--mut);
		font-size: 13px;
	}
	/* The bars share the height that the names of the days leave. */
	.wk i {
		width: 100%;
		max-height: calc(100% - 24px);
		border-radius: 9px;
		background: #e8963a;
	}
	.wk em {
		font-style: normal;
	}
	.say {
		color: var(--mut);
	}
	.again {
		min-height: 32px;
		color: var(--bi);
		font-weight: 600;
	}
	.gap {
		height: 14px;
	}
</style>
