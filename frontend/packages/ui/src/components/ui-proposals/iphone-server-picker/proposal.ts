import type { UiProposal } from '../types';

const component = 'ui-proposals/iphone-server-picker/After';

const proposal: UiProposal = {
    title: 'Choose a server from the iPhone sign-in footer',
    summary: 'A muted link below the sign-in options opens the server choices. Production is the default. Development and custom servers show their domain in the same footer so you can switch back.',
    reuses: ['EmailLookup', 'SettingsInput', 'SettingsButton', 'SettingsButtonGroup'],
    before: { component, variant: 'current' },
    after: { component },
    width: 390,
    height: 760
};

export default proposal;
