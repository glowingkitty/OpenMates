import type { UiProposal } from '../types';

/** Owner request 12 Dec (receipt 629895b87d8ce4ba): show the credit left on the self-hosted server's OpenMates API key. */
const proposal: UiProposal = {
	title: 'Self-hosted server settings: credits left on the OpenMates API key',
	summary:
		'New page "OpenMates API key" under Settings > Server, only on self-hosted servers and only for admins. It shows the credits left on the key, its status (connected, waiting for approval, key rejected, not set up) with the one fix for each, and the privacy note. Switch variants to see each state: connected, lowBalance, waitingForApproval, keyRejected, notSetUp.',
	reuses: [
		'settings/elements/SettingsSectionHeading',
		'settings/elements/SettingsBalanceDisplay',
		'settings/elements/SettingsCard',
		'settings/elements/SettingsDetailRow',
		'settings/elements/SettingsInfoBox',
		'settings/elements/SettingsButton'
	],
	before: null,
	after: { component: 'ui-proposals/selfhost-openmates-key-balance/After', variant: 'connected' },
	width: 480,
	height: 720
};

export default proposal;
