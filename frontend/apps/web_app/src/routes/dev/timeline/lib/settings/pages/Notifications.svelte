<!--
  Notifications: what may make itself heard and by which way (drawing `PG.notes`).
  The choices for chats and for the reminder open the current app's pages, where they are saved.
  Quiet hours join at the top once they exist.
-->
<script lang="ts">
	import { setSilentMode, silentMode } from '@openmates/ui/src/services/eventSounds';
	import { pushNotificationStore } from '@openmates/ui/src/stores/pushNotificationStore';
	import { userProfile } from '@openmates/ui/src/stores/userProfile';
	import SettingGroup from '../SettingGroup.svelte';
	import SettingRow from '../SettingRow.svelte';
	import { openAppPage } from '../appPage';
	import { N } from '../stringsNotifications';

	const email = $derived($userProfile.email_notifications_enabled);
	const push = $derived($pushNotificationStore.permission === 'granted' && $pushNotificationStore.enabled);
	/** "Off" is claimed only when the profile has said so; until then the value is left out. */
	const chats = $derived(
		push || email ? N.on : $pushNotificationStore.permission === 'denied' ? N.blocked : email === undefined ? undefined : N.off
	);
	const reminder = $derived($userProfile.email_notification_preferences?.backupReminder);
	const days = $derived($userProfile.backup_reminder_interval_days ?? 30);
</script>

<div class="gap"></div>
<SettingGroup>
	<SettingRow glyph="ch" title={N.chats} note={N.chatsNote} value={chats} testId="tl-set-notify-chats" onOpen={() => openAppPage('notifications/chat')} />
	<SettingRow glyph="lb" title={N.save} value={reminder === undefined ? undefined : reminder ? N.every(days) : N.off} testId="tl-set-notify-backup" onOpen={() => openAppPage('notifications/backup')} />
	<SettingRow glyph="bo" title={N.silent} note={N.silentNote} testId="tl-set-notify-silent" checked={$silentMode} onSwitch={(on) => setSilentMode(on)} />
</SettingGroup>

<style>
	/* Without a heading the list would touch the bar above it. */
	.gap {
		height: 14px;
	}
</style>
