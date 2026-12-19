<script lang="ts">
  import { onMount } from 'svelte';
  import { featureAvailabilityStore } from '../../stores/appSkillsStore';
  import { readRecentProject } from './projectQuickCreateNavigation';
  import { text } from '../../i18n/translations';
  import { authStore } from '../../stores/authStore';
  import { userProfile } from '../../stores/userProfile';
  import { createProject, createProjectDocument, listProjects, type ProjectDocumentKind, type ProjectViewModel } from '../../services/projectService';
  import { listTeams, type TeamViewModel } from '../../services/teamService';

  type CreatedFile = Awaited<ReturnType<typeof createProjectDocument>>;

  let { initialKind, onClose, onCreated, preview }: {
    initialKind: ProjectDocumentKind | null;
    preview?: { teams: TeamViewModel[]; projects: ProjectViewModel[] };
    onClose: () => void;
    onCreated: (file: CreatedFile, project: ProjectViewModel, team: TeamViewModel | null) => void;
  } = $props();

  const kinds = [
    { id: 'document', label: 'projects.create_document', defaultName: 'projects.create_default_document_name' },
    { id: 'sheet', label: 'projects.create_sheet', defaultName: 'projects.create_default_sheet_name' },
    { id: 'slides', label: 'projects.create_slides', defaultName: 'projects.create_default_slides_name' },
    { id: 'code', label: 'projects.create_code_file', defaultName: 'projects.create_default_code_name' },
  ] as const;

  let dialog: HTMLDialogElement;
  let kind = $state<ProjectDocumentKind>('document');
  let name = $state('');
  let teams = $state<TeamViewModel[]>([]);
  let projects = $state<ProjectViewModel[]>([]);
  let unavailable = $state<string[]>([]);
  let teamId = $state('');
  let projectId = $state('');
  let loading = $state(true);
  let loadFailed = $state(false);
  let busy = $state(false);
  let failed = $state(false);
  let mounted = false;
  const destinations = $derived(projects.filter(project => (project.teamId ?? '') === teamId));
  const placeholder = $derived($text(kinds.find(entry => entry.id === kind)?.defaultName ?? kinds[0].defaultName));
  const scopeFailed = $derived(loadFailed || unavailable.includes(teamId));

  function chooseScope(id: string): void {
    teamId = id;
    projectId = projects.find(project => (project.teamId ?? '') === id)?.project_id ?? '';
  }

  async function loadDestinations(owner: string | null): Promise<void> {
    loading = true;
    try {
      // A Team list that cannot load must not block the Personal workspace: Personal Projects stay usable.
      const teamDirectory = preview?.teams ?? ($featureAvailabilityStore.disabledById?.['platform:teams'] === true
        ? []
        : await listTeams().catch(() => []));
      const writableTeams = teamDirectory.filter(team => team.status === 'active' && team.role !== 'viewer');
      const scopes = [null, ...writableTeams.map(team => team.team_id)];
      const results = await Promise.allSettled(scopes.map(teamId => preview
        ? Promise.resolve(preview.projects.filter(project => (project.teamId ?? null) === teamId))
        : listProjects({ teamId })));
      if (!mounted || $userProfile.user_id !== owner) return;
      teams = writableTeams;
      unavailable = [];
      projects = results.flatMap((result, index) => {
        if (result.status === 'fulfilled') return result.value.filter(project => !project.encrypted.archived);
        unavailable.push(scopes[index] ?? '');
        return [];
      }).sort((a, b) => b.encrypted.last_opened_at - a.encrypted.last_opened_at
        || b.encrypted.updated_at - a.encrypted.updated_at);
      const recent = projects.find(project => project.project_id === readRecentProject(owner)) ?? projects[0];
      chooseScope(recent?.teamId ?? '');
      if (recent) projectId = recent.project_id;
    } catch {
      if (mounted) loadFailed = true;
    } finally {
      if (mounted) loading = false;
    }
  }

  async function submit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (busy || loading || scopeFailed || !$authStore.isAuthenticated) return;
    const owner = $userProfile.user_id;
    if (!owner) return;
    const current = () => mounted && $authStore.isAuthenticated && $userProfile.user_id === owner;
    const team = teams.find(entry => entry.team_id === teamId) ?? null;
    let project = destinations.find(entry => entry.project_id === projectId);
    if (!project && teamId) return;
    busy = true;
    failed = false;
    try {
      if (!project) {
        project = await createProject($text('projects.quick_create_inbox'), 'always_ask', { teamId: null });
        if (!current()) return;
        projects = [...projects, project];
        projectId = project.project_id;
      }
      const file = await createProjectDocument(project, kind, name.trim() || placeholder);
      if (current()) onCreated(file, project, team);
    } catch {
      if (current()) failed = true;
    } finally {
      if (mounted) busy = false;
    }
  }

  onMount(() => {
    mounted = true;
    kind = initialKind ?? 'document';
    dialog.showModal();
    void loadDestinations($userProfile.user_id);
    return () => { mounted = false; };
  });
</script>

<dialog bind:this={dialog} aria-labelledby="quick-create-title" data-testid="project-quick-create"
  oncancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
  <h2 id="quick-create-title">{$text('projects.quick_create_title')}</h2>
  {#if loading}
    <p role="status">{$text('projects.quick_create_loading')}</p>
  {/if}
  <form onsubmit={submit}>
    <label>
      {$text('projects.quick_create_type')}
      <select bind:value={kind} disabled={busy} data-testid="quick-create-kind">
        {#each kinds as entry (entry.id)}
          <option value={entry.id}>{$text(entry.label)}</option>
        {/each}
      </select>
    </label>
    <div class="destination">
      <label>
        {$text('projects.quick_create_workspace')}
        <select value={teamId} onchange={(event) => chooseScope(event.currentTarget.value)}
          disabled={loading || busy} data-testid="quick-create-workspace">
          <option value="">{$text('projects.quick_create_personal')}</option>
          {#each teams as team (team.team_id)}
            <option value={team.team_id}>{team.name}</option>
          {/each}
        </select>
      </label>
      <label>
        {$text('projects.quick_create_project')}
        <select bind:value={projectId} disabled={loading || busy || scopeFailed || !destinations.length}
          data-testid="quick-create-project">
          {#each destinations as project (project.project_id)}
            <option value={project.project_id}>{project.name}</option>
          {:else}
            <option value="">{teamId || loading || scopeFailed ? '—' : $text('projects.quick_create_inbox')}</option>
          {/each}
        </select>
      </label>
    </div>
    <label>
      {$text('projects.quick_create_name')}
      <input bind:value={name} {placeholder} disabled={busy} data-testid="quick-create-name" />
    </label>
    {#if scopeFailed}
      <p role="alert">{$text('projects.quick_create_load_error')}</p>
    {:else if !loading && teamId && !destinations.length}
      <p>{$text('projects.quick_create_no_projects')}</p>
    {/if}
    {#if failed}<p role="alert">{$text('projects.create_file_failed')}</p>{/if}
    <div class="actions">
      <button type="button" class="btn-secondary" onclick={onClose} disabled={busy}>{$text('common.cancel')}</button>
      <button type="submit" class="primary" data-testid="quick-create-submit"
        disabled={loading || busy || scopeFailed || (!!teamId && !projectId)} aria-busy={busy}>
        {$text('projects.create_name_submit')}
      </button>
    </div>
  </form>
</dialog>

<style>
  dialog {
    box-sizing: border-box;
    width: min(30rem, calc(100% - 2rem));
    max-height: calc(100% - 2rem);
    padding: var(--spacing-12);
    border: 1px solid var(--color-grey-25);
    border-radius: 20px;
    background: var(--color-grey-0);
    color: var(--color-font-primary);
  }
  dialog::backdrop { background: var(--color-overlay, rgb(0 0 0 / 40%)); }
  h2 { margin: 0 0 var(--spacing-10); }
  form, label, .destination { display: grid; gap: var(--spacing-6); }
  label { gap: var(--spacing-3); min-width: 0; }
  .destination { grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr)); }
  input, select {
    box-sizing: border-box;
    width: 100%;
    padding: var(--spacing-4);
    border: 1px solid var(--color-grey-30);
    border-radius: 8px;
    color: var(--color-font-primary);
    background: var(--color-grey-10);
    font: inherit;
  }
  p { margin: 0; }
  .actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: var(--spacing-4); }
</style>
