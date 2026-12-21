/**
 * Fixture for the embed loading placeholder (TASK-3650): a code card slot in an assistant
 * answer, opened while the card data loads.
 * Access at: /dev/preview/embeds/EmbedLoadingPlaceholderHarness
 */
const loop = { phase: 'loop', loadDelayMs: 700 };

export default loop;
export const variants = {
	loop,
	placeholder: { ...loop, phase: 'placeholder' },
	loaded: { ...loop, phase: 'loaded' },
	slow: { ...loop, loadDelayMs: 1500 },
};
