// figma-visual-proof: not-required (approved by the owner on /dev/preview/compare/selfhost-openmates-key-balance)
/**
 * Fixture for the self-hosted "OpenMates API key" settings page: one variant per key state,
 * with balances like the ones a workshop attendee sees (a 1,500-credit gift code after a few chats).
 * Access at: /dev/preview/settings/server/SettingsOpenMatesKeyView
 */
const connected = { state: 'ok', credits: 1_215, keyHint: 'sk-api-…7Qm2', checkedAt: 'Today, 10:42' };

export default connected;
export const variants = {
	connected,
	lowBalance: { state: 'ok', credits: 240, keyHint: 'sk-api-…7Qm2', checkedAt: 'Today, 16:05' },
	waitingForApproval: { state: 'device_not_approved', keyHint: 'sk-api-…7Qm2', checkedAt: 'Today, 10:31' },
	keyRejected: { state: 'invalid_key', keyHint: 'sk-api-…7Qm2', checkedAt: 'Yesterday, 18:20' },
	notSetUp: { state: 'not_configured' }
};
