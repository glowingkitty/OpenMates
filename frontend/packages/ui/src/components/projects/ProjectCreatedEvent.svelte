<!-- figma-visual-proof: not-required — Project behavior is verified in the component preview and Files browser flow. -->
<!-- frontend/packages/ui/src/components/projects/ProjectCreatedEvent.svelte
     Connects the "Created <name> project" chat event to the client core: the undo decision runs in
     the core (projectUndoCreatedGuard, via undoCreatedProject); the persisted undone state is the
     Project no longer existing, checked on mount so it survives reload.
     Spec: projects.creation.assistant-inferred -->
<script lang="ts">
  import { onMount } from 'svelte';
  import ProjectCreatedEventNotice from './ProjectCreatedEventNotice.svelte';
  import { savedMachineName } from './projectLocationDisplay';
  import { createdProjectIsGone, createdProjectUndoAvailable, undoCreatedProject } from '../../services/projectCreatedUndo';

  let { chatId, projectId, projectName, location }: {
    chatId: string; projectId: string; projectName: string; location?: 'cloud' | 'machine';
  } = $props();

  let undone = $state(false);
  let undoing = $state(false);
  let failed = $state(false);
  let machineName = $state<string | null>(null);

  $effect(() => {
    machineName = null;
    if (location !== 'machine') return;
    let active = true;
    void savedMachineName(projectId).then((name) => {
      if (active) machineName = name;
    }).catch(() => { /* The stored event still identifies a machine Project. */ });
    return () => { active = false; };
  });

  onMount(async () => {
    if (createdProjectUndoAvailable()) undone = await createdProjectIsGone(projectId);
  });

  async function undo() {
    if (undoing) return;
    undoing = true;
    failed = false;
    try {
      await undoCreatedProject(chatId, projectId);
      undone = true;
    } catch (error) {
      console.warn('[ProjectCreatedEvent] Undo failed', error);
      failed = true;
    } finally {
      undoing = false;
    }
  }
</script>

<ProjectCreatedEventNotice {projectName} {location} {machineName} {undone} {undoing} {failed}
  onOpen={() => { window.location.hash = `project-id=${encodeURIComponent(projectId)}`; }}
  onUndo={location !== 'machine' && createdProjectUndoAvailable() && chatId ? undo : undefined} />
