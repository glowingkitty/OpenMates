import type { UiProposal } from '../types';

const component = 'ui-proposals/iphone-server-picker/After';

const proposal: UiProposal = {
    title: 'Choose a server on the iPhone sign-in screen',
    summary: 'The Server menu starts on openmates.org. Choose Development or enter your own HTTPS OpenMates address before signing in. The custom address stays on screen if it needs correcting.',
    reuses: ['EmailLookup', 'SettingsDropdown', 'SettingsInput', 'SettingsButton'],
    before: { component, variant: 'current' },
    after: { component },
    width: 390,
    height: 680
};

export default proposal;
