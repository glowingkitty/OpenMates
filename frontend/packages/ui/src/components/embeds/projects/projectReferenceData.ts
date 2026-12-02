/** Project skill embeds contain references, never copies of connected file content. */
type DocumentLocation =
  | { kind: 'page' | 'paragraph' | 'slide'; number: number }
  | { kind: 'cell'; row: number; column: number };

export interface ProjectFileReference {
  project_id: string;
  project_name: string;
  team_id?: string | null;
  source_id?: string;
  path: string;
  embed_id?: string;
  line?: number;
  location?: DocumentLocation;
  expected_base?: string;
}

function positiveIndex(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 1_000_000
    ? value : undefined;
}

function documentLocation(value: unknown): DocumentLocation | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { kind, number, row, column } = value as Record<string, unknown>;
  if (kind === 'cell') {
    const rowIndex = positiveIndex(row);
    const columnIndex = positiveIndex(column);
    return rowIndex && columnIndex ? { kind, row: rowIndex, column: columnIndex } : undefined;
  }
  const index = positiveIndex(number);
  return index && (kind === 'page' || kind === 'paragraph' || kind === 'slide')
    ? { kind, number: index } : undefined;
}

export function referenceLocation(ref: ProjectFileReference) {
  const location = ref.location;
  if (location?.kind === 'cell') {
    let letters = '';
    for (let column = location.column; column > 0; column = Math.floor((column - 1) / 26)) {
      letters = String.fromCharCode(65 + (column - 1) % 26) + letters;
    }
    return { kind: location.kind, value: letters + location.row };
  }
  return location ? { kind: location.kind, value: location.number } : undefined;
}

export function referenceHitKey(ref: ProjectFileReference): string {
  return JSON.stringify([ref.project_id, ref.source_id, ref.embed_id, ref.path, ref.line, ref.location]);
}

const OUTCOME_TRANSLATIONS: Record<string, string> = {
  no_matches: 'embeds.projects.references.no_matches',
  reconnect: 'embeds.projects.references.reconnect_and_retry',
  verify_path: 'embeds.projects.references.verify_path',
  retry_revision: 'embeds.projects.references.retry_revision',
  load_media: 'embeds.projects.references.load_media',
};

export function projectReferenceOutcome(content: Record<string, unknown>): string | undefined {
  const outcome = stringField(content.project_reference_outcome);
  return outcome && Object.hasOwn(OUTCOME_TRANSLATIONS, outcome) ? OUTCOME_TRANSLATIONS[outcome] : undefined;
}

export function projectFileReferences(content: Record<string, unknown>): ProjectFileReference[] {
  const results = Array.isArray(content.results) ? content.results : [];
  return results.flatMap((value): ProjectFileReference[] => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
    const row = value as Record<string, unknown>;
    const projectId = stringField(row.project_id) || stringField(content.project_id);
    const projectName = stringField(row.project_name) || stringField(content.project_name) || '';
    const sourceId = stringField(row.source_id);
    const embedId = stringField(row.embed_id);
    const path = stringField(row.path);
    if (!projectId || !path || (!sourceId && !embedId)) return [];
    const line = typeof row.line === 'number' && Number.isInteger(row.line) && row.line > 0 ? row.line : undefined;
    const location = documentLocation(row.location);
    const teamId = stringField(row.team_id) || stringField(content.team_id);
    const revisionHash = stringField(row.expected_base);
    return [{ project_id: projectId, project_name: projectName, path,
      ...(sourceId ? { source_id: sourceId } : {}), ...(embedId ? { embed_id: embedId } : {}),
      ...(teamId ? { team_id: teamId } : {}), ...(line ? { line } : {}),
      ...(location ? { location } : {}),
      ...(revisionHash && /^[a-f0-9]{64}$/.test(revisionHash) ? { expected_base: revisionHash } : {}) }];
  });
}

export function stringField(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}
