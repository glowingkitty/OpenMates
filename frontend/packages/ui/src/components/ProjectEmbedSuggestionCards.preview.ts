import type { ProjectEmbedSuggestion } from '../services/projectEmbedSuggestions';

const entries: ProjectEmbedSuggestion[] = [
  {
    embedId: 'budget-sheet', title: 'Workshop budget', appId: 'sheets', subtitle: 'Sheet',
    updatedAt: 1, searchText: 'workshop budget', projectId: 'workshop',
    projectName: 'Workshop planning', teamId: null, embedType: 'sheets-sheet',
  },
];

export default {
  entries,
  onSelect: (entry: ProjectEmbedSuggestion) => window.dispatchEvent(
    new CustomEvent('preview-project-embed-selected', { detail: entry.embedId }),
  ),
};
