import { getProjectContents, listProjects } from './projectService';
import { PROJECTS_CHANGED_EVENT } from './projectBrowserEvents';
import { WorkspaceQueryCache } from './workspaceQueryCache';
import { rankSavedEmbedIndex, type IndexedSavedEmbed } from './embedSuggestionSearch';

export interface ProjectEmbedSuggestion extends IndexedSavedEmbed {
  projectId: string;
  projectName: string;
  teamId: string | null;
  embedType: string;
}

const fileKinds: Record<string, { appId: string; label: string }> = {
  'docs-doc': { appId: 'docs', label: 'Document' },
  'sheets-sheet': { appId: 'sheets', label: 'Sheet' },
  'slides-deck': { appId: 'slides', label: 'Slides' },
  'code-code': { appId: 'code', label: 'Code' },
};
const files = new WorkspaceQueryCache<ProjectEmbedSuggestion[]>({ ttlMs: 30_000 });

if (typeof window !== 'undefined') {
  window.addEventListener(PROJECTS_CHANGED_EVENT, () => files.invalidate());
}

/** Composer projection over the active scope's encrypted Project links. */
export async function searchProjectEmbedSuggestions(query: string, teamId: string | null, signal: AbortSignal): Promise<ProjectEmbedSuggestion[]> {
  const normalized = query.trim().toLowerCase();
  if (normalized.length < 2) return [];
  const entries = await files.load(teamId ?? 'personal', async () => {
    const projects = await listProjects({ teamId });
    const suggestions: ProjectEmbedSuggestion[] = [];
    // Bound a cold read to the same recent-project scope as the home page.
    for (const project of projects.slice(0, 8)) {
      const { items } = await getProjectContents(project, { teamId });
      for (const item of items) {
        const embedType = String(item.metadata.embed_type ?? '');
        const file = fileKinds[embedType];
        if (item.item_type !== 'embed' || !file || !item.target_id || !item.displayName) continue;
        suggestions.push({
          embedId: item.target_id, embedType, title: item.displayName,
          subtitle: file.label, appId: file.appId, searchText: item.displayName.toLowerCase(),
          updatedAt: item.encrypted.updated_at, projectId: project.project_id, projectName: project.name, teamId,
        });
      }
    }
    return suggestions;
  });
  signal.throwIfAborted();
  const byId = new Map(entries.map(entry => [entry.embedId, entry]));
  const matches = import.meta.env.VITE_OPENMATES_RUST_CORE === '1'
    ? await (await import('../components/enter_message/services/rustComposerSuggestions')).rustRankSavedEmbeds(entries, normalized, 6)
    : rankSavedEmbedIndex(entries, normalized, 6);
  signal.throwIfAborted();
  return matches.flatMap(match => byId.get(match.embedId) ?? []);
}
