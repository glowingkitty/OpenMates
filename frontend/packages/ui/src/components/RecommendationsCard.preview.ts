// Preview states for the chat Recommendations card:
// /dev/preview/RecommendationsCard?chrome=0 (3 items), &variant=single (1), &variant=six (6),
// &variant=busy, &variant=up_to_date, &variant=no_category (primary color); any item list via &props={"items":[...]}.
import type { ProjectAuthoringJob } from '../services/projectAuthoringClientService';
import type { RecommendationCardItem } from '../types/recommendations';

const catalogue: RecommendationCardItem[] = [
  { id: 'preview-rec-1', kind: 'memory', action: 'create', target_id: null, title: 'Conference day pacing', summary: 'Plan conference days with a balance of talks, hallway conversations and rest breaks.' },
  { id: 'preview-rec-2', kind: 'memory', action: 'create', target_id: null, title: 'Weekly open source conference digest', summary: 'Prefer a Monday summary of upcoming open source conferences and their talk submission deadlines.' },
  { id: 'preview-rec-3', kind: 'memory', action: 'update', target_id: 'personal:preview-memory', title: 'Preferred conference topics', summary: 'Add developer tooling and privacy to the topics you prioritize.' },
  { id: 'preview-rec-4', kind: 'memory', action: 'update', target_id: 'personal:preview-budget', title: 'Monthly travel budget check', summary: 'Also include conference tickets in the monthly budget summary.' },
  { id: 'preview-rec-5', kind: 'memory', action: 'create', target_id: null, title: 'Talk note format', summary: 'Keep talk notes as three key takeaways plus one follow-up question.' },
  { id: 'preview-rec-6', kind: 'memory', action: 'create', target_id: null, title: 'Speaker follow-up reminders', summary: 'Two days after each conference, remind me to contact the speakers I noted.' },
];

// Project focus suggestions of the active Project, as ChatRecommendations maps them.
const projectFocus: RecommendationCardItem[] = [
  { id: 'project-focus-preview-1', kind: 'focus', action: 'create', target_id: null, title: 'New focus for this Project', summary: 'Turn the reusable way of working from this chat into a focus that later chats in this Project can start.' },
  { id: 'project-focus-preview-2', kind: 'focus', action: 'update', target_id: 'preview-focus', title: 'Kitchen renovation planning', summary: 'Add what this chat established to the Project focus, so later chats follow it.' },
];

const triageUpdate: RecommendationCardItem = {
  ...projectFocus[1], title: 'Incident triage', summary: 'Add a time-window check to the existing incident triage process.',
};

function focusReview(item: RecommendationCardItem): ProjectAuthoringJob {
  return {
    job_id: item.id, recommendation_id: item.id, chat_id: 'preview-chat', project_id: 'preview-project',
    kind: 'focus', action: item.action, status: 'needs_save', target_id: item.target_id, expected_revision: null,
    draft: {
      markdown: '---\nname: Incident triage\npreprocessor_hint: Do not render YAML\n---\nStart with the latest errors.',
      document: {
        name: 'Incident triage',
        description: 'Investigate service incidents.',
        when_to_use: 'Use during incident triage.',
        instructions: 'Start with the latest errors and group them by component. Tell me the time window you checked.',
        phases: item.action === 'update' ? [
          { id: 'check-errors', name: 'Check the latest errors', instructions: 'Group errors by affected component.' },
          { id: 'summarize', name: 'Report the time window', instructions: 'State the start and end times in UTC.' },
        ] : [],
      },
      collision_check: item.action === 'update' ? 'checked' : 'not_checked',
      collisions: item.action === 'update' ? [{ topic: 'Changing service settings', winner: 'project', touches_project_constraint: true }] : [],
    },
  };
}

const props = {
  items: catalogue.slice(0, 3),
  category: 'software_development' as string | null,
  busyId: null as string | null,
  statusText: null as string | null,
  focusJobs: {},
  saveErrorId: null,
  onFocusSave: (_item: RecommendationCardItem, jobId: string) => {
    document.body.dataset.focusSaves = String(Number(document.body.dataset.focusSaves ?? 0) + 1);
    document.body.dataset.focusSaved = jobId;
  },
  // Records the last opened recommendation so the component spec can prove that the
  // embed preview and the Create/Update button trigger the same action.
  onAction: (item: RecommendationCardItem) => {
    if (typeof document !== 'undefined') document.body.dataset.recommendationOpened = `${item.id}:${Date.now()}`;
  },
};

export default props;
export const variants = {
  single: { ...props, items: catalogue.slice(0, 1) },
  six: { ...props, items: catalogue },
  busy: { ...props, busyId: 'preview-rec-1' },
  no_category: { ...props, category: null },
  project_focus: { ...props, items: [projectFocus[0], catalogue[0], projectFocus[1]] },
  focus_create_review: { ...props, items: [projectFocus[0], catalogue[0]], focusJobs: { [projectFocus[0].id]: focusReview(projectFocus[0]) } },
  focus_update_review: { ...props, items: [triageUpdate, catalogue[0]], focusJobs: { [triageUpdate.id]: focusReview(triageUpdate) } },
  up_to_date: { ...props, items: [catalogue[2]], statusText: 'This memory is already up to date.' },
};
