import { untrack } from 'svelte';
import { listProjectSpecifications } from '../../services/projectSpecificationService';
import type { ProjectViewModel } from '../../services/projectService';
import type { SpecificationListItem } from '../embeds/specifications/SpecificationRevision';

/** Loads encrypted Specification heads when the Files tab needs them. */
export function projectSpecificationFiles(
  readProject: () => ProjectViewModel | null,
  readPreview: () => SpecificationListItem[] | null,
) {
  let items = $state<SpecificationListItem[]>([]);
  let failed = $state(false);
  let loading = $state(false);
  let refreshCount = $state(0);
  let listedProject: string | undefined;
  const projectId = $derived(readProject()?.project_id);

  $effect(() => {
    const id = projectId;
    const fixture = readPreview();
    void refreshCount;
    const project = untrack(readProject);
    if (listedProject !== id || fixture) {
      items = id ? fixture ?? [] : [];
      listedProject = id;
    }
    failed = false;
    loading = !!project && !fixture;
    if (!project || fixture) return;

    let current = true;
    void listProjectSpecifications(project).then((loaded) => {
      if (current) items = loaded;
    }).catch((error: unknown) => {
      console.error('[ProjectSpecifications] Files list failed:', error);
      if (current) failed = true;
    }).finally(() => {
      if (current) loading = false;
    });
    return () => { current = false; };
  });

  return {
    get items() { return items; },
    get failed() { return failed; },
    get loading() { return loading; },
    refresh() { refreshCount += 1; },
  };
}
