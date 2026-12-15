/**
 * Top-level entries of a set of Project file paths, as the Projects folder tile lists them:
 * root files as files, the first path segment of nested files as folders, in first-seen order.
 */
/** One row of the folder tile (the shape ProjectFolderPreview takes). */
export interface ProjectFolderPreviewEntry {
  kind: 'file' | 'folder';
  name: string;
  detail?: string;
}

export function projectFolderEntries(paths: string[]): ProjectFolderPreviewEntry[] {
  const seen = new Map<string, ProjectFolderPreviewEntry>();
  for (const raw of paths) {
    const parts = raw.trim().split('/').filter((part) => part && part !== '.');
    if (parts.length === 0) continue;
    const kind = parts.length > 1 ? 'folder' : 'file';
    const key = `${kind}:${parts[0]}`;
    if (!seen.has(key)) seen.set(key, { kind, name: parts[0], detail: kind === 'folder' ? 'Folder' : 'File' });
  }
  return [...seen.values()];
}
