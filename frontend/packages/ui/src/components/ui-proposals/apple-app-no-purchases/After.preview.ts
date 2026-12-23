// figma-visual-proof: not-required (UI proposal fixture; reviewed by the owner on /dev/preview/compare)
/**
 * Fixture for the "no purchases in the Apple app" proposal (TASK-475).
 * Access at: /dev/preview/ui-proposals/apple-app-no-purchases/After
 */
const proposed = { behaviour: 'proposed', page: 'overview', language: 'en', credits: 12480 };

export default proposed;
export const variants = {
  current: { ...proposed, behaviour: 'current' },
  proposed,
  proposedPurchasePage: { ...proposed, page: 'purchase' },
  proposedGerman: { ...proposed, language: 'de' },
};
