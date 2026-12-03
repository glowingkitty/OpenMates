// figma-visual-proof: covered. The Project mention preview exercises early results and preserved selection.
import {getOpenMatesMentionResult, type ProjectMentionResult, type SettingsMemoryEntryMentionResult, type SettingsMemoryMentionResult} from './services/mentionSearchService';
import {get} from 'svelte/store';
import {settingsDeepLink} from '../../stores/settingsDeepLinkStore';

// Synthetic migrated discovery exercises the production selection controls.
// The live discovery service and owner invalidation have separate unit coverage.
const entry: SettingsMemoryEntryMentionResult = {
  id: 'openmates:memories:account-memory-preview-mobile', type: 'settings_memory_entry',
  displayName: 'Mobile preference', mentionDisplayName: 'Openmates-Memories-Mobile-Preference',
  subtitle: '', icon: 'heart.svg', searchTerms: ['mobile', 'preference'],
  mentionSyntax: '@memory-entry:openmates:memories:account-memory-preview-mobile',
  appId: 'openmates', appIcon: 'heart.svg', memoryCategoryId: 'memories',
  entryId: 'account-memory-preview-mobile', entryTitle: 'Mobile preference',
};
const category: SettingsMemoryMentionResult = {
  id: 'openmates:memories', type: 'settings_memory', displayName: 'memories.manage',
  mentionDisplayName: 'Openmates-Memories', subtitle: 'memories.source_personal',
  icon: 'heart.svg', searchTerms: ['memories'], mentionSyntax: '@memory:openmates:memories:list',
  appId: 'openmates', appIcon: 'heart.svg', memoryCategoryId: 'memories', memoryType: 'list', entryCount: 1,
};
export const layout = 'fill';
export default {
  show: true, query: 'Mobile preference', positionY: 16, positionDirection: 'below',
  source: {
    search: async (query: string, _limit?: number, teamActive = false) => teamActive
      ? [getOpenMatesMentionResult()]
      : query === 'memories' ? [category] : [entry],
    projects: async () => [],
    entries: () => ({entries: [entry], totalCount: 1}),
  },
  onselect: (result: unknown) => {
    window.dispatchEvent(new CustomEvent('preview-memory-selected', {detail: result}));
    window.dispatchEvent(new CustomEvent('preview-mention-selected', {detail: result}));
  },
  onclose: () => {
    window.dispatchEvent(new Event('preview-memory-closed'));
    window.dispatchEvent(new CustomEvent('preview-mention-settings', {detail: get(settingsDeepLink)}));
  },
};
const projectId = 'c0d7b4fc-a25c-4c36-aee7-33c563d25fe6';
const project: ProjectMentionResult = {
  id: `project:${projectId}`, type: 'project', displayName: 'Kitchen renovation',
  mentionDisplayName: 'Kitchen-renovation', subtitle: 'Project context', icon: 'project',
  searchTerms: ['Kitchen renovation'], mentionSyntax: `@project:${projectId}:read_write`,
  projectId, projectAccessMode: 'read_write',
};
const file: ProjectMentionResult = {
  ...project, id: 'project-file:measurements.md', type: 'project_file', displayName: 'Kitchen renovation-measurements.md',
  mentionDisplayName: 'Kitchen-renovation-measurements.md', subtitle: 'measurements.md', projectPath: 'measurements.md',
  mentionSyntax: `@project-file:${projectId}:measurements.md:read_write`,
};
const projectSource: typeof import('./services/mentionSearchService').searchProjectMentions = async (_query, _limit, options) => {
  options?.onProjects?.([project]);
  return new Promise((resolve) => {
    window.addEventListener('preview-receive-project-files', () => resolve([file, project]),
      {once: true, signal: options?.signal});
    options?.signal?.addEventListener('abort', () => resolve([]), {once: true});
  });
};

export const variants = {
  project: {query: 'Kitchen', source: {search: async () => [], projects: projectSource,
    entries: () => ({entries: [], totalCount: 0})}},
  category: {query: 'memories'},
  team: {teamActive: true, query: ''},
  teamSearch: {teamActive: true, query: 'OpenMates'},
};
