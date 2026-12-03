// figma-visual-proof: not-required. This module relays revision metadata.
export const PROJECTS_CHANGED_EVENT = "openmates-projects-changed";
export const PROJECT_FILE_REVISION_EVENT = "openmates-project-file-revision";

export interface ProjectFileRevision {
  projectId: string;
  embedId: string;
  revision: number;
}

export function broadcastProjectFileRevision(detail: ProjectFileRevision): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(PROJECT_FILE_REVISION_EVENT, { detail }));
  }
}

export function broadcastProjectFilesChanged(projectId?: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(PROJECTS_CHANGED_EVENT, {
    detail: projectId ? { projectId } : undefined,
  }));
}
