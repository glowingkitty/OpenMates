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

<Sheet title={S.report} icon="bu" testid="tl-report">
	<div class="form"><SettingsReportIssue on:openSettings={onNavigate} /></div>
</Sheet>

<style>
	/* The form keeps its parts and its order; its own colours are set to this interface's, light and dark. */
	.form {
		--color-button-primary: var(--bi);
		--color-primary: var(--bi);
		--color-primary-start: var(--bi);
		--color-font-primary: var(--ink);
		--color-font-secondary: var(--mut);
		--color-info: var(--line);
		--color-info-light: var(--bg);
		--color-info-dark: var(--mut);
		--color-border: var(--line);
		--color-grey-0: var(--card);
		--color-grey-10: var(--bg);
		--color-grey-20: var(--btn);
		--color-grey-30: var(--btn);
		--color-grey-40: var(--line);
		--font-size-p: 16px;
		--font-size-small: 16px;
		--font-size-xs: 14px;
		--font-size-xxs: 14px;
		--font-size-tiny: 13px;
	}
	.form :global(.report-issue-settings) {
		margin: 0 4px;
	}
	.form :global(.button-container button) {
		min-height: 50px;
		border-radius: 25px;
		color: var(--card);
		font-weight: 600;
	}
	.form :global(.copy-debug-info-button) {
		min-height: 44px;
		border: 0;
		border-radius: 22px;
		color: var(--bi);
	}
	.form :global(.device-info-notice),
	.form :global(.signal-reminder) {
		border-radius: 20px;
	}
</style>
