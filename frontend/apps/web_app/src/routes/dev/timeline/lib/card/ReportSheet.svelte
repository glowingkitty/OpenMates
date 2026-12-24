<!--
  ReportSheet: "Report a problem" and "Bad answer". The current app's own report form in a sheet
  of this interface; it says itself what goes along with a report. Nothing is sent before the
  person sends it. The form takes the opened chat from the app's active chat (chat/thread).
-->
<script lang="ts">
	import SettingsReportIssue from '@openmates/ui/src/components/settings/SettingsReportIssue.svelte';
	import { showToast } from '../input/inputState.svelte';
	import Sheet from './Sheet.svelte';
	import { closeSheet } from './sheets.svelte';
	import { S } from './strings';

	/** The form asks for the app's confirmation page once the report arrived. */
	function onNavigate(event: CustomEvent<{ settingsPath?: string }>): void {
		if (event.detail.settingsPath !== 'report_issue/confirmation') return;
		closeSheet();
		showToast(S.reported);
	}
</script>

<Sheet title={S.report} testid="tl-report">
	<SettingsReportIssue on:openSettings={onNavigate} />
</Sheet>
