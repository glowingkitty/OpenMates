// figma-visual-proof: not-required (reviewed on /dev/preview/compare)
const defaults = { showPicker: true, server: 'production' };

export default defaults;
export const variants = {
    current: { ...defaults, showPicker: false },
    choices: { ...defaults, initialChoice: 'production' },
    custom: { ...defaults, initialChoice: 'custom' },
    development: { ...defaults, server: 'development' },
    selfHosted: { ...defaults, server: 'custom', customDomain: 'mates.example.org' }
};
