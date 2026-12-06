// figma-visual-proof: not-required (UI proposal fixture; reviewed by the owner on /dev/preview/compare)
/**
 * Fixture for the "five rows" proposal: the same realistic data as the real component's preview,
 * so before and after differ only in the change under review.
 * Access at: /dev/preview/ui-proposals/project-folder-five-rows/After
 */
import { chatReplyFolder, workspaceFolder } from '../../projects/ProjectFolderPreview.preview';

export default chatReplyFolder;
export const variants = { chatReplyProposal: chatReplyFolder, workspace: workspaceFolder };
