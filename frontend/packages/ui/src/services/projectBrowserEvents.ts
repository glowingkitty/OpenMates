// figma-visual-proof: not-required. This module relays revision metadata.
export const PROJECTS_CHANGED_EVENT = "openmates-projects-changed";

export interface ProjectFileRevision {
  projectId: string;
  embedId: string;
  revision: number;
}

export function projectFileRevisionFromMessage(event: Event): ProjectFileRevision | null {
  const message = (event as CustomEvent<{ type?: string; payload?: Record<string, unknown> }>).detail;
  if (message?.type !== "embed_revision_committed") return null;
  const payload = message.payload;
  if (payload?.source !== "project_sandbox" || payload.kind !== "update"
      || typeof payload.project_id !== "string" || typeof payload.embed_id !== "string"
      || typeof payload.current_revision !== "number" || !Number.isSafeInteger(payload.current_revision)
      || payload.current_revision <= 1) return null;
  return { projectId: payload.project_id, embedId: payload.embed_id, revision: payload.current_revision };
}

export function broadcastProjectFilesChanged(projectId?: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(PROJECTS_CHANGED_EVENT, {
    detail: projectId ? { projectId } : undefined,
  }));
}
