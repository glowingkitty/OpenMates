/** Account-scoped UI preference. The Project list remains the source of access. */
function recentProjectKey(owner: string): string {
  return `openmates:recent-project:${owner}`;
}

export function readRecentProject(owner: string | null | undefined): string | null {
  if (!owner) return null;
  try {
    return localStorage.getItem(recentProjectKey(owner));
  } catch {
    return null;
  }
}

export function rememberRecentProject(owner: string | null | undefined, projectId: string): void {
  if (!owner) return;
  try {
    localStorage.setItem(recentProjectKey(owner), projectId);
  } catch {
    // The server timestamps still give a default when browser storage is unavailable.
  }
}
