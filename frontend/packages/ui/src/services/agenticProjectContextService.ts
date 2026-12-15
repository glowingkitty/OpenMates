/** Fresh active-Project catalogs; private bodies are resolved only for selected IDs. */
// figma-visual-proof: not-required. This service supplies context documents.
import { get } from 'svelte/store';
import { parseDocument, isAlias, visit } from 'yaml';
import { projectFocusDocumentFromMetadata, type ProjectFocusDocument } from '../../../projectFocusDocument';
export type { ProjectFocusDocument } from '../../../projectFocusDocument';
import { authStore } from '../stores/authStore';
import { userProfile } from '../stores/userProfile';
import { projectRecordRevision } from '../utils/projectContextRevision';
import { getApiEndpoint } from '../config/api';
import {
  getActiveProjectFocus, getProject, getProjectContents,
  type ActiveProjectFocus, type ProjectItemViewModel, type ProjectViewModel,
} from './projectService';
import { readActiveProjectMarkdownDocuments } from './ruleDocumentService';
import type { ProjectSendInventory } from './projectSendInventory';
import { WorkspaceQueryCache } from './workspaceQueryCache';
import { PROJECTS_CHANGED_EVENT } from './projectBrowserEvents';

export interface ProjectFocusCatalogEntry {
  kind: 'focus';
  id: string;
  title: string;
  summary: string;
  when_to_use: string;
  revision: string;
  display_path: string;
}

/** Transient routing metadata. File paths and instructions stay on the client. */
export interface ProjectFocusCandidateMetadata {
  item_id: string;
  revision: string;
  title: string;
  description: string;
  when_to_use: string;
}

export interface ProjectFocusRoutingCandidate {
  project_id: string;
  name: string;
  summary: string;
  /** Absent means uninspected, while [] means inspected with no Focus files. */
  focuses?: ProjectFocusCandidateMetadata[];
}

const routingFocusMetadataCache = new WorkspaceQueryCache<ProjectFocusCandidateMetadata[]>({
  ttlMs: 30_000, maxEntries: 40, maxBytes: 1024 * 1024,
});
if (typeof window !== 'undefined') {
  window.addEventListener(PROJECTS_CHANGED_EVENT, () => routingFocusMetadataCache.invalidate());
}

async function focusRoutingMetadataForProject(project: ProjectViewModel, teamId?: string | null): Promise<ProjectFocusCandidateMetadata[]> {
  const key = JSON.stringify([teamId ?? null, project.project_id, project.encrypted?.version ?? 0]);
  return routingFocusMetadataCache.load(key, async () => {
    const items = (await getProjectContents(project, { teamId })).items.filter(focusItem).slice(0, 20);
    return Promise.all(items.map(async (item) => ({
      item_id: item.project_item_id,
      revision: await projectItemRevision(item),
      title: String(item.metadata.focus_title).slice(0, 180),
      description: String(item.metadata.focus_description).slice(0, 640),
      when_to_use: String(item.metadata.focus_when_to_use).slice(0, 640),
    })));
  });
}


export async function projectItemRevision(item: ProjectItemViewModel): Promise<string> {
  return projectRecordRevision(item.encrypted as unknown as Record<string, unknown>);
}

type InitialFocusRead = () => Promise<ActiveProjectFocus | null>;

async function activeWorkspace(
  chatId: string, projectId?: string | null, initialFocus?: InitialFocusRead, inventory?: ProjectSendInventory,
) {
  const owner = get(userProfile).user_id;
  if (!get(authStore).isAuthenticated || !owner) return null;
  const focus = await (initialFocus ? initialFocus() : getActiveProjectFocus(chatId));
  if (!focus || projectId && focus.project_id !== projectId) return null;
  const context = { teamId: focus.team_id };
  const shared = inventory?.read(chatId, focus);
  if (inventory?.isStale()) return null;
  const projectRead = shared?.project ?? getProject(focus.project_id, context);
  const [project, contents] = await Promise.all([
    projectRead,
    shared?.contents ?? projectRead.then(value => getProjectContents(value, context)),
  ]);
  const fresh = await (shared && inventory ? inventory.readInitialFreshFocus() : getActiveProjectFocus(chatId));
  inventory?.observe(fresh);
  if (inventory?.isStale() || !get(authStore).isAuthenticated || get(userProfile).user_id !== owner
    || fresh?.project_id !== focus.project_id || fresh?.team_id !== focus.team_id
    || fresh?.activation_id !== focus.activation_id) return null;
  return { owner, focus, project, contents, context };
}

function focusItem(item: ProjectItemViewModel): boolean {
  return !!item.target_id && ['embed', 'upload'].includes(item.item_type)
    && typeof item.metadata.focus_title === 'string'
    && typeof item.metadata.focus_description === 'string'
    && typeof item.metadata.focus_when_to_use === 'string'
    && typeof item.metadata.display_path === 'string'
    && /^\.openmates\/focuses\/[a-zA-Z0-9_-]+\/SKILL\.md$/.test(item.metadata.display_path);
}

/** Counts only (no names, paths or text): which Focus condition a stored item fails. */
function logFocusCatalogShape(items: ProjectItemViewModel[]): void {
  const atPath = items.filter((item) => typeof item.metadata.display_path === 'string'
    && /^\.openmates\/focuses\//.test(item.metadata.display_path)
    || typeof item.metadata.path === 'string' && /^\.openmates\/focuses\//.test(item.metadata.path));
  const types = [...new Set(atPath.map((item) => item.item_type))].join(',') || 'none';
  console.info(`[ProjectFocusContext] items=${items.length} focus_path=${atPath.length} types=${types}`
    + ` target=${atPath.filter((item) => !!item.target_id).length}`
    + ` meta=${atPath.filter((item) => typeof item.metadata.focus_title === 'string').length}`
    + ` display_path=${atPath.filter((item) => typeof item.metadata.display_path === 'string').length}`
    + ` focus_items=${items.filter(focusItem).length}`);
}

function specialistItemId(projectId: string, focusId?: string | null): string | undefined {
  const prefix = `project-focus:${projectId}:`;
  return focusId?.startsWith(prefix) ? focusId.slice(prefix.length) : focusId ?? undefined;
}

/** Get only encrypted-list metadata for Projects visible to this account. No file body is read. */
export async function collectProjectFocusRoutingCandidates(
  projects: readonly ProjectViewModel[], teamId?: string | null, text = '',
): Promise<ProjectFocusRoutingCandidate[]> {
  const owner = get(userProfile).user_id;
  if (!get(authStore).isAuthenticated || !owner) return [];
  const visible = projects.filter((project) => project.teamId == null || project.teamId === (teamId ?? null));
  const normalized = ` ${text.replace(/\s+/g, ' ')} `;
  const named = visible.filter((project) => project.name.trim() && new RegExp(
    `(^|[^\\p{L}\\p{N}_])${project.name.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}_])`, 'iu',
  ).test(normalized));
  const selectedId = named.length === 1 ? named[0].project_id : null;
  // A unique full-name mention narrows discovery metadata, while activation
  // still requires server validation and the Project's consent policy.
  const namedIds = new Set(named.map(project => project.project_id));
  const routingProjects = selectedId ? named
    : [...named, ...visible.filter(project => !namedIds.has(project.project_id))].slice(0, 40);
  const result: ProjectFocusRoutingCandidate[] = routingProjects.map((project) => ({
    project_id: project.project_id,
    name: project.name.slice(0, 160),
    summary: project.description.slice(0, 640),
  }));
  if (selectedId) {
    const project = visible.find((value) => value.project_id === selectedId)!;
    try {
      result.find((value) => value.project_id === selectedId)!.focuses = await focusRoutingMetadataForProject(project, teamId);
    } catch {
      // An unavailable list stays unknown; it cannot suppress the Project.
    }
  }
  return get(authStore).isAuthenticated && get(userProfile).user_id === owner
    ? result.filter((candidate): candidate is ProjectFocusRoutingCandidate => !!candidate) : [];
}

/** Stage two: one server-selected Project's encrypted list, still before consent. */
export async function collectSelectedProjectFocusRoutingCatalog(
  projectId: string, teamId?: string | null,
): Promise<ProjectFocusCandidateMetadata[]> {
  const owner = get(userProfile).user_id;
  if (!get(authStore).isAuthenticated || !owner) throw new Error('project_catalog_unavailable');
  const project = await getProject(projectId, { teamId });
  const focuses = await focusRoutingMetadataForProject(project, teamId);
  if (!get(authStore).isAuthenticated || get(userProfile).user_id !== owner) throw new Error('project_catalog_stale');
  return focuses;
}

export async function collectProjectFocusCatalog(input: { chatId: string; projectId?: string | null; initialFocus?: InitialFocusRead }): Promise<ProjectFocusCatalogEntry[]> {
  return focusCatalog(await activeWorkspace(input.chatId, input.projectId, input.initialFocus));
}

type ProjectGuidanceInput = {
  chatId: string; projectId?: string | null; text: string;
  initialFocus?: InitialFocusRead; inventory?: ProjectSendInventory;
};
type ActiveWorkspace = Awaited<ReturnType<typeof activeWorkspace>>;

async function focusCatalog(workspace: ActiveWorkspace): Promise<ProjectFocusCatalogEntry[]> {
  if (!workspace) {
    console.info('[ProjectFocusContext] workspace=none');
    return [];
  }
  logFocusCatalogShape(workspace.contents.items);
  const specialistId = specialistItemId(workspace.focus.project_id, workspace.focus.specialist_focus_id);
  const ordered = workspace.contents.items.filter(focusItem).sort((a, b) =>
    Number(b.project_item_id === specialistId) - Number(a.project_item_id === specialistId));
  if (ordered.length > 40) throw new Error('focus_catalog_limit');
  const result = await Promise.all(ordered.map(async (item) => ({
    kind: 'focus' as const, id: item.project_item_id,
    title: String(item.metadata.focus_title).slice(0, 180),
    summary: String(item.metadata.focus_description).slice(0, 1_200),
    when_to_use: String(item.metadata.focus_when_to_use).slice(0, 1_200),
    revision: await projectItemRevision(item), display_path: String(item.metadata.display_path),
  })));
  return get(authStore).isAuthenticated && get(userProfile).user_id === workspace.owner ? result : [];
}

export function parseProjectFocusDocument(markdown: string): ProjectFocusDocument {
  if (markdown.length > 96_000) throw new Error('focus_document_limit');
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/);
  if (!match) throw new Error('invalid_focus_document');
  try {
    const parsed = parseDocument(match[1], { uniqueKeys: true, schema: 'core' });
    if (parsed.errors.length) throw new Error('invalid_focus_document');
    visit(parsed, (_key, node) => { if (isAlias(node)) throw new Error('invalid_focus_document'); });
    return projectFocusDocumentFromMetadata(parsed.toJS({ maxAliasCount: 0 }), match[2]);
  } catch { throw new Error('invalid_focus_document'); }
}

export async function loadSelectedProjectFocusDocuments(
  chatId: string, projectId: string, itemIDs: readonly string[],
): Promise<Array<{ id: string; revision: string; document: ProjectFocusDocument; markdown: string }>> {
  if (!itemIDs.length) return [];
  if (itemIDs.length > 6 || new Set(itemIDs).size !== itemIDs.length) throw new Error('focus_selection_limit');
  const workspace = await activeWorkspace(chatId, projectId);
  if (!workspace) return [];
  const result = [];
  let total = 0;
  const selectedItems = workspace.contents.items.filter((candidate) => itemIDs.includes(candidate.project_item_id) && focusItem(candidate));
  const files = await readActiveProjectMarkdownDocuments({ chatId, projectId,
    requests: selectedItems.map((item) => ({ itemId: item.project_item_id, path: String(item.metadata.display_path) })),
  });
  for (const file of files) {
    const item = selectedItems.find((candidate) => candidate.project_item_id === file.item_id)!;
    if (!get(authStore).isAuthenticated || get(userProfile).user_id !== workspace.owner) return [];
    const markdown = file.document;
    total += markdown.length;
    if (total > 60_000) throw new Error('focus_selection_limit');
    result.push({ id: item.project_item_id, revision: await projectItemRevision(item), document: parseProjectFocusDocument(markdown), markdown });
  }
  const fresh = await activeWorkspace(chatId, projectId);
  if (!fresh || fresh.owner !== workspace.owner || fresh.focus.activation_id !== workspace.focus.activation_id) return [];
  const retained = [];
  for (const entry of result) {
    const current = fresh.contents.items.find((item) => item.project_item_id === entry.id);
    if (current && await projectItemRevision(current) === entry.revision) retained.push(entry);
  }
  return get(authStore).isAuthenticated && get(userProfile).user_id === workspace.owner ? retained : [];
}

/** Resolve one discovery choice only after the base Project became active. */
export async function loadAcceptedProjectSpecialistFocusDocument(
  chatId: string, projectId: string, itemId: string, revision: string,
): Promise<{ item_id: string; revision: string; document: string } | null> {
  const selected = await loadSelectedProjectFocusDocuments(chatId, projectId, [itemId]);
  const current = selected.find((entry) => entry.id === itemId && entry.revision === revision);
  return current ? { item_id: current.id, revision: current.revision, document: current.markdown } : null;
}

export async function collectPrivateFocusForRequest(input: ProjectGuidanceInput) {
  const workspace = await activeWorkspace(input.chatId, input.projectId, input.initialFocus);
  return collectPrivateFocus(input, workspace, await focusCatalog(workspace));
}

async function collectPrivateFocus(
  input: ProjectGuidanceInput, workspace: ActiveWorkspace, catalog: ProjectFocusCatalogEntry[],
): Promise<Array<{ item_id: string; revision: string; document: string }>> {
  if (!workspace) return [];
  if (!catalog.length) {
    console.info('[ProjectFocusContext] catalog=0');
    return [];
  }
  const focus = await getActiveProjectFocus(input.chatId);
  input.inventory?.observe(focus);
  if (input.inventory?.isStale() || !focus || focus.project_id !== workspace.focus.project_id || focus.team_id !== workspace.focus.team_id
      || focus.activation_id !== workspace.focus.activation_id
      || !get(authStore).isAuthenticated || get(userProfile).user_id !== workspace.owner) {
    console.info(`[ProjectFocusContext] catalog=${catalog.length} active_project=changed`);
    return [];
  }
  const response = await fetch(getApiEndpoint(`/v1/projects/${encodeURIComponent(focus.project_id)}/context/select${focus.team_id ? `?team_id=${encodeURIComponent(focus.team_id)}` : ''}`), {
    method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: input.chatId, text: input.text.slice(0, 8_000), candidates: catalog.slice(0, 24).map((item) => ({
      kind: item.kind, id: item.id, title: item.title, description: item.summary.slice(0, 640),
      when_to_use: item.when_to_use.slice(0, 640), revision: item.revision,
    })) }),
  });
  const result: unknown = response.ok ? await response.json() : null;
  const offered = result && typeof result === 'object' && Array.isArray((result as Record<string, unknown>).selected)
    ? (result as Record<string, unknown>).selected as Array<Record<string, unknown>> : [];
  const selected = offered
    .filter((item) => item.kind === 'focus' && typeof item.id === 'string' && typeof item.revision === 'string'
      && catalog.some((candidate) => candidate.id === item.id && candidate.revision === item.revision)).slice(0, 4);
  const activeIds = (focus.specialist_focus_ids ?? [focus.specialist_focus_id])
    .map((id) => specialistItemId(focus.project_id, id));
  const accepted = catalog.filter((item) => activeIds.includes(item.id));
  const eligible = [...accepted, ...selected.filter((item) => !activeIds.includes(String(item.id)))].slice(0, 5);
  const documents = await loadSelectedProjectFocusDocuments(input.chatId, focus.project_id, eligible.map((item) => String(item.id)));
  const bodies = documents.filter((item) => eligible.some((candidate) => candidate.id === item.id && candidate.revision === item.revision))
    .map((item) => ({ item_id: item.id, revision: item.revision, document: item.markdown }));
  // Counts and status only: shows where a stored Focus drops out before the turn is sent.
  console.info(`[ProjectFocusContext] catalog=${catalog.length} select_status=${response.status} selected=${eligible.length} bodies=${bodies.length}`);
  return bodies;
}

export interface ProjectReferenceDocument {
  item_id: string;
  kind: 'spec' | 'memory' | 'fact' | 'folder';
  title: string;
  description: string;
  document: string;
  revision: string;
}

export async function collectProjectReferenceDocuments(input: ProjectGuidanceInput): Promise<ProjectReferenceDocument[]> {
  return collectProjectReferences(input, await activeWorkspace(input.chatId, input.projectId, input.initialFocus));
}

/** Read one inventory for both collectors. Selected files still require fresh authorization and revision checks. */
export async function collectProjectGuidanceForRequest(input: ProjectGuidanceInput) {
  const workspace = await activeWorkspace(input.chatId, input.projectId, input.initialFocus, input.inventory);
  const catalog = focusCatalog(workspace);
  return Promise.all([
    catalog,
    catalog.then((entries) => collectPrivateFocus(input, workspace, entries)),
    collectProjectReferences(input, workspace),
  ]);
}

async function collectProjectReferences(
  input: ProjectGuidanceInput, workspace: ActiveWorkspace,
): Promise<ProjectReferenceDocument[]> {
  if (!workspace) return [];
  const catalog: Array<{ kind: ProjectReferenceDocument['kind']; id: string; title: string; description: string; revision: string; path?: string; document?: string }> = [];
  for (const item of workspace.contents.items) {
    const path = item.metadata.path ?? item.metadata.display_path;
    if (typeof path !== 'string' || !/^\.openmates\/(specs|memories|facts)\/[^\0]+\.md$/.test(path)
      || path.split('/').some((part) => !part || part === '..' || part === '.')) continue;
    catalog.push({ kind: path.startsWith('.openmates/specs/') ? 'spec' : 'memory', id: item.project_item_id,
      title: String(item.metadata.title ?? item.displayName ?? path).slice(0, 200),
      description: String(item.metadata.description ?? item.metadata.summary ?? '').slice(0, 640),
      revision: await projectItemRevision(item), path });
    if (catalog.length >= 20) break;
  }
  for (const folder of workspace.contents.folders.slice(0, 24 - catalog.length)) {
    catalog.push({ kind: 'folder', id: folder.folder_id, title: folder.name.slice(0, 200), description: '',
      revision: await projectRecordRevision(folder.encrypted as unknown as Record<string, unknown>),
      document: JSON.stringify({ name: folder.name, parent_reference: folder.parentHash }) });
  }
  if (!catalog.length || !get(authStore).isAuthenticated || get(userProfile).user_id !== workspace.owner) return [];
  const response = await fetch(getApiEndpoint(`/v1/projects/${encodeURIComponent(workspace.project.project_id)}/context/select${workspace.focus.team_id ? `?team_id=${encodeURIComponent(workspace.focus.team_id)}` : ''}`), {
    method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: input.chatId, text: input.text.slice(0, 8_000), candidates: catalog.map(({ kind, id, title, description, revision }) => ({ kind, id, title, description, revision })) }),
  });
  if (!response.ok) return [];
  const value: unknown = await response.json();
  if (!value || typeof value !== 'object' || !Array.isArray((value as Record<string, unknown>).selected)) return [];
  const selected = ((value as Record<string, unknown>).selected as Array<Record<string, unknown>>).slice(0, 4)
    .flatMap((entry) => {
      const candidate = catalog.find((item) => item.id === entry.id && item.kind === entry.kind && item.revision === entry.revision);
      return candidate ? [candidate] : [];
    });
  const files = selected.some((item) => item.path) ? await readActiveProjectMarkdownDocuments({
    chatId: input.chatId, projectId: workspace.project.project_id,
    requests: selected.filter((item) => item.path).map((item) => ({ itemId: item.id, path: item.path! })),
  }) : [];
  const fresh = await activeWorkspace(input.chatId, workspace.project.project_id);
  input.inventory?.observe(fresh?.focus ?? null);
  if (!fresh || fresh.owner !== workspace.owner || fresh.focus.activation_id !== workspace.focus.activation_id) return [];
  const result: ProjectReferenceDocument[] = [];
  for (const entry of selected) {
    const source = entry.kind === 'folder'
      ? fresh.contents.folders.find((item) => item.folder_id === entry.id)?.encrypted
      : fresh.contents.items.find((item) => item.project_item_id === entry.id)?.encrypted;
    if (!source || await projectRecordRevision(source as unknown as Record<string, unknown>) !== entry.revision) continue;
    const document = entry.document ?? files.find((file) => file.item_id === entry.id)?.document;
    if (document) result.push({ item_id: entry.id, kind: entry.kind, title: entry.title,
      description: entry.description, document, revision: entry.revision });
  }
  return get(authStore).isAuthenticated && get(userProfile).user_id === workspace.owner ? result : [];
}
