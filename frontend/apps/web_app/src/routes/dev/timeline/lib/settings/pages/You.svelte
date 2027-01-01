<!--
  You: name, ways to sign in and the person's data (drawing `PG.you`). Every row opens the current
  app's page, with its own checks. A value stands here only when it is known.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { getEmailDecryptedWithMasterKey } from '@openmates/ui/src/services/cryptoService';
	import { authStore } from '@openmates/ui/src/stores/authStore';
	import { isRestrictedSession } from '@openmates/ui/src/stores/pairSessionStore';
	import { userProfile } from '@openmates/ui/src/stores/userProfile';
	import Glyph from '../../core/Glyph.svelte';
	import ProfilePicture from '../ProfilePicture.svelte';
	import SettingGroup from '../SettingGroup.svelte';
	import SettingRow from '../SettingRow.svelte';
	import { openAppPage } from '../appPage';
	import { loadSignInMethods, type SignInMethods } from '../signInMethods';
	import { A } from '../stringsAccount';

	const Y = A.you;
	let email = $state<string>();
	let methods = $state<SignInMethods>();
	const username = $derived(($userProfile.username ?? '').trim());
	/** "Europe/Berlin" reads as "Berlin". */
	const timeZone = $derived($userProfile.timezone?.split('/').at(-1)?.replaceAll('_', ' '));
	const known = (is: boolean | undefined, yes: string, no: string): string | undefined => (is === undefined ? undefined : is ? yes : no);

	onMount(() => {
		if ($isRestrictedSession || !$authStore.isAuthenticated) return;
		getEmailDecryptedWithMasterKey().then(
			(address) => (email = address ?? undefined),
			// Only the kind of error: its text could carry account data.
			(error) => console.error('[timeline/settings] An account line could not be read:', error instanceof Error ? error.name : typeof error)
		);
		loadSignInMethods().then(
			(set) => (methods = set),
			(error) => console.error('[timeline/settings] The ways to sign in could not be loaded:', error)
		);
	});
</script>

{#if $isRestrictedSession || !$authStore.isAuthenticated}
	<p class="say" data-testid="tl-set-you-none">{Y.notHere}</p>
{:else}
	<div class="head">
		<ProfilePicture />
		<div class="who"><h1 data-testid="tl-set-name">{username}</h1>{#if email}<p>{email}</p>{/if}</div>
		<button class="pill3" data-testid="tl-set-picture" onclick={() => openAppPage('account/profile-picture')}><Glyph name="c" size={19} />{Y.picture}</button>
	</div>
	<SettingGroup>
		<SettingRow glyph="us" title={Y.username} value={username} testId="tl-set-username" onOpen={() => openAppPage('account/username')} />
		<SettingRow glyph="zml" title={Y.email} value={email} testId="tl-set-email" onOpen={() => openAppPage('account/email')} />
		<SettingRow glyph="gl" title={Y.timeZone} value={timeZone} testId="tl-set-timezone" onOpen={() => openAppPage('account/timezone')} />
		<SettingRow glyph="he" title={Y.interests} testId="tl-set-interests" onOpen={() => openAppPage('account/interests')} />
	</SettingGroup>
	<SettingGroup heading={Y.signIn} glyph="ky">
		<SettingRow glyph="ky" title={Y.passkeys} testId="tl-set-passkeys" onOpen={() => openAppPage('account/security/passkeys')} />
		<SettingRow glyph="pw" title={Y.passwordRow} value={known(methods?.password, Y.isSet, Y.notSet)} testId="tl-set-password" onOpen={() => openAppPage('account/security/password')} />
		<SettingRow glyph="tf" title={Y.twoFactor} value={known(methods?.twoFactor, Y.on, Y.off)} testId="tl-set-2fa" onOpen={() => openAppPage('account/security/2fa')} />
		<SettingRow glyph="lb" title={Y.recoveryKey} value={known(methods?.recoveryKey, Y.saved, Y.notSaved)} testId="tl-set-recovery" onOpen={() => openAppPage('account/security/recovery-key')} />
		<SettingRow glyph="dv2" title={Y.sessions} testId="tl-set-sessions" onOpen={() => openAppPage('account/security/sessions')} />
	</SettingGroup>
	<SettingGroup heading={Y.data} glyph="st2">
		<SettingRow glyph="ch" title={Y.chats} testId="tl-set-chats" onOpen={() => openAppPage('account/chats')} />
		<SettingRow glyph="st2" title={Y.storage} testId="tl-set-storage" onOpen={() => openAppPage('account/storage')} />
		<SettingRow glyph="dw" title={Y.export} testId="tl-set-export" onOpen={() => openAppPage('account/export')} />
		<SettingRow glyph="zup2" title={Y.import} testId="tl-set-import" onOpen={() => openAppPage('account/import')} />
	</SettingGroup>
	<button class="del" data-testid="tl-set-delete" onclick={() => openAppPage('account/delete')}><Glyph name="tr2" size={20} />{Y.delete}</button>
{/if}

<style>
	.head {
		--av-size: 68px;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 14px;
		margin: 12px 0 20px;
	}
	.who {
		flex: 1;
		min-width: 0;
	}
	h1 {
		font-size: 24px;
		overflow-wrap: anywhere;
	}
	.who p {
		overflow: hidden;
		color: var(--mut);
		font-size: 14px;
		text-overflow: ellipsis;
	}
	.head .pill3 {
		padding: 0 13px;
		font-size: 14px;
	}
	@media (max-width: 599px) {
		.head .pill3 {
			width: 100%;
		}
	}
	.say {
		padding: 6px 2px;
		color: var(--mut);
	}
</style>
