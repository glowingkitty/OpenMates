/**
 * frontend/packages/ui/src/components/embeds/code/diffProjectFile.ts
 *
 * Reads the current full text of a Project file for the diff fullscreen,
 * through the existing Project read paths only: the hosted file revision read
 * for a cloud Project and the authorized remote read_text for a machine
 * Project. Returns null when the file cannot be read (offline, not saved yet).
 */
import { get } from 'svelte/store';
import {
  listProjectSources, preparePersonalProjectInventory, readEncryptedProjectFile,
  requestProjectRemoteAccess, type ProjectRemoteTextResult,
} from '../../../services/projectService';
import { userProfile } from '../../../stores/userProfile';

export async function loadProjectFileText(chatId: string, path: string): Promise<string | null> {
  const inventory = await preparePersonalProjectInventory(chatId);
  if (!inventory) return null;
  const { project, contents } = inventory;
  const hosted = contents.items.find(
    (item) => item.item_type === 'embed' && item.metadata.source === 'hosted_project_file' && item.metadata.path === path,
  );
  if (hosted) {
    const file = await readEncryptedProjectFile(project, hosted.target_id);
    return typeof file.content.code === 'string' ? file.content.code : null;
  }
  const ownerId = get(userProfile).user_id;
  if (!ownerId) return null;
  const sources = await listProjectSources(project);
  const source = sources.find((candidate) => candidate.status === 'connected' && candidate.capabilities.includes('read'));
  if (!source) return null;
  const result = await requestProjectRemoteAccess<ProjectRemoteTextResult>(
    project, source, { ownerId, teamId: null }, 'read_text', { path },
  );
  return result.truncated ? null : result.content;
}
