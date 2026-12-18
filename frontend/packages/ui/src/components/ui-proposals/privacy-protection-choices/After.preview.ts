// figma-visual-proof: not-required (UI proposal fixture; reviewed by the owner on /dev/preview/compare)
/**
 * Fixture for the privacy protection proposal (TASK-3289): the Privacy settings page and the
 * message input states, with words a Berlin user would really type.
 * Access at: /dev/preview/ui-proposals/privacy-protection-choices/After
 */
const neverFlagged = ['Brandenburger Tor', 'Kubernetes', 'Café Einstein'];

const settings = { view: 'settings', slowDevice: false, neverFlagged };

export default settings;
export const variants = {
	settings,
	settingsSlowDevice: { view: 'settings', slowDevice: true, neverFlagged },
	highlightMenu: { view: 'highlightMenu' },
	foundAtSend: { view: 'foundAtSend' }
};
