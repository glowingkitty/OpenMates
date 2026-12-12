// figma-visual-proof: not-required (UI proposal fixture; reviewed by the owner on /dev/preview/compare)
/**
 * Fixture for the self-hosted "OpenMates API key" settings page proposal: one variant per key state,
 * with balances like the ones a workshop attendee sees (a 1,500-credit gift code after a few chats).
 * Access at: /dev/preview/ui-proposals/selfhost-openmates-key-balance/After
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
