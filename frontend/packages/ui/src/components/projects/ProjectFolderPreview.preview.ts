// figma-visual-proof: not-required (preview fixture data only; reviewed by the owner on /dev/preview)
/**
 * Preview data for ProjectFolderPreview, the Projects workspace folder tile.
 * Access at: /dev/preview/projects/ProjectFolderPreview
 *
 * default: a folder as the Projects workspace shows it today.
 * chatReplyProposal: the same component as a chat reply shows it after writing 7 files to the
 * "Workout log" Project (approved by the owner on 6 Dec).
 */
const noop = () => window.dispatchEvent(new CustomEvent('project-folder-preview-open'));

export const workspaceFolder = {
  id: 'preview-folder-src',
  name: 'src',
  statusText: '4 files',
  entries: [
    { kind: 'file' as const, name: 'app.js', detail: 'File' },
    { kind: 'file' as const, name: 'workouts.js', detail: 'File' },
    { kind: 'file' as const, name: 'styles.css', detail: 'File' },
    { kind: 'file' as const, name: 'weekly.js', detail: 'File' },
  ],
  onFullscreen: noop,
};
export default workspaceFolder;

/** A reply that wrote 7 top-level files and folders to the "Workout log" Project (owner-approved use, 6 Dec). */
export const chatReplyFolder = {
    id: 'preview-chat-reply-files',
    name: 'Workout log',
    statusText: '7 files',
    entries: [
      { kind: 'file' as const, name: 'index.html', detail: 'File' },
      { kind: 'file' as const, name: 'README.md', detail: 'File' },
      { kind: 'folder' as const, name: 'src', detail: 'Folder' },
      { kind: 'folder' as const, name: 'test', detail: 'Folder' },
      { kind: 'file' as const, name: 'weekly.html', detail: 'File' },
      { kind: 'file' as const, name: 'styles.css', detail: 'File' },
      { kind: 'file' as const, name: 'package.json', detail: 'File' },
    ],
    onFullscreen: noop,
};

export const variants = {
  chatReplyProposal: chatReplyFolder,
  emptyFolder: { ...workspaceFolder, id: 'preview-folder-empty', name: 'assets', statusText: '0 files', entries: [] },
};
