import type { UiProposal } from '../types';

/** Owner design 16 Dec (TASK-3289): fewer false alarms in privacy protection and no replacing the user never saw. */
const proposal: UiProposal = {
	title: 'Privacy protection: choose what counts as personal, and nothing replaced unseen',
	summary:
		'Settings: one "Privacy protection" switch (the "Enhanced" switch is gone), a note that slower devices use the quick check, a "What counts as personal" list with cities and companies off by default, and an editable "Never flagged" word list (stored encrypted). Message input: tapping a highlight offers "Keep this" or "Never flag this word"; if the final check at send finds something new, the message is not sent and the new item is highlighted. Also fixes the four blank icons (phone, address, bank, ID) the current page shows. Switch variants: settings, settingsSlowDevice, highlightMenu, foundAtSend.',
	reuses: [
		'settings/elements/SettingsItem',
		'settings/elements/SettingsSectionHeading',
		'settings/elements/SettingsInfoBox',
		'enter_message/PIIWarningBanner (same banner look)',
		'enter_message/in_message_previews/PressAndHoldMenu (same menu look)',
		'MessageInput .pii-highlight (same yellow highlight)'
	],
	before: { component: 'settings/privacy/SettingsHidePersonalDataPreview' },
	after: { component: 'ui-proposals/privacy-protection-choices/After', variant: 'settings' },
	width: 480,
	height: 900
};

export default proposal;
