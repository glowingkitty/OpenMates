// figma-visual-proof: not-required — the folder card has no Figma frame; verified in the chat-project-folder-card component preview screenshots.
/** One Project file shown by the chat folder card (a finished or still streaming code embed). */
export interface ProjectFolderItem {
  embedId: string;
  path: string;
  change: 'new' | 'changed';
  status: 'processing' | 'finished' | 'error' | 'cancelled';
  language?: string;
  lineCount?: number;
  codeContent?: string;
}
