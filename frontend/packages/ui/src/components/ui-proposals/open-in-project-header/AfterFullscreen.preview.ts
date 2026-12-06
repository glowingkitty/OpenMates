// figma-visual-proof: not-required (UI proposal fixture; reviewed by the owner on /dev/preview/compare)
/**
 * Fixture for the "Open in Project in the header" proposal: the real CodeEmbedFullscreen fixtures,
 * so before and after differ only in where "Open in Project" sits.
 * Access at: /dev/preview/ui-proposals/open-in-project-header/AfterFullscreen
 */
import { variants as codeVariants, ready } from '../../embeds/code/CodeEmbedFullscreen.preview';

export default codeVariants.chatProjectFile;
export const variants = { chatProjectFile: codeVariants.chatProjectFile, diffFullFile: codeVariants.diffFullFile };
export { ready };
