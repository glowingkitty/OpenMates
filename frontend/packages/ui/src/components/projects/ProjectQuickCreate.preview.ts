import type { ProjectViewModel } from '../../services/projectService';
import type { TeamViewModel } from '../../services/teamService';

function project(id: string, name: string, teamId: string | null, timestamp: number): ProjectViewModel {
  return {
    project_id: id, name, teamId, description: '', icon: 'folder', projectKey: new Uint8Array(32),
    encrypted: {
      project_id: id, encrypted_project_key: 'preview', encrypted_name: 'preview',
      created_at: timestamp, updated_at: timestamp, last_opened_at: timestamp,
    },
  };
}

const team = {
  team_id: 'preview-team', name: 'Design team', role: 'member', status: 'active',
} as TeamViewModel;

export default {
  initialKind: 'sheet',
  preview: {
    teams: [team],
    projects: [
      project('personal-plans', 'Kitchen renovation', null, 2),
      project('team-plans', 'Workshop planning', team.team_id, 1),
    ],
  },
  onCreated: () => undefined,
  onClose: () => window.dispatchEvent(new Event('preview-quick-create-closed')),
};
