import { getProject, listProjectSources, type ProjectSourceViewModel } from '../../services/projectService';

export function creationMachineName(sources: ProjectSourceViewModel[]): string | null {
  for (const source of sources) {
    const name = source.metadata.creation_machine_name;
    if (source.status !== 'revoked' && typeof name === 'string' && name.trim()) return name;
  }
  return null;
}

export async function savedMachineName(projectId: string): Promise<string | null> {
  return creationMachineName(await listProjectSources(await getProject(projectId)));
}
