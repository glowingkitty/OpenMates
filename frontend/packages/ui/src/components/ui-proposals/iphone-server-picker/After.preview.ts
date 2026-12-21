// figma-visual-proof: not-required (reviewed on /dev/preview/compare)
const defaults = { showPicker: true, server: 'production', customURL: '', error: '' };

export default defaults;
export const variants = {
    current: { ...defaults, showPicker: false },
    development: { ...defaults, server: 'development' },
    custom: { ...defaults, server: 'custom', customURL: 'https://mates.example.org' },
    invalid: { ...defaults, server: 'custom', customURL: 'http://mates.example.org', error: 'Enter an HTTPS server address.' },
    unreachable: { ...defaults, server: 'custom', customURL: 'https://mates.example.org', error: 'Couldn’t reach this server. Check the address and try again.' },
    otherSite: { ...defaults, server: 'custom', customURL: 'https://example.org', error: 'This address doesn’t appear to run OpenMates.' }
};
