const defaults = {
  event: {
    type: 'memories_loaded', count: 2, set_key: 'a'.repeat(64), memories: [
      { id: 'app:code:python', title: 'Python best practices', source: 'app', app_id: 'code', revision: 'b'.repeat(64), body: '- Preserve task cancellation.\n- Release resources with context managers.' },
      { id: 'project:preview:design', title: 'Mobile first design', source: 'project', project_id: 'Preview Project', revision: 'c'.repeat(64), body: '- Keep primary actions visible.\n- Reflow text at narrow widths.' },
    ],
  },
};
export default defaults;
export const variants = {
  legacy: { ...defaults, event: { ...defaults.event, type: 'rules_loaded', memories: undefined, rules: defaults.event.memories } },
  correction: { event: { type: 'chat_direction_correction', delivery_id: 'preview-delivery', notice: 'Chat is drifting too far away from the goals. Correction instruction was sent.', instruction: 'Return to the approved signup accessibility fix. Keep the related screen-reader discovery; leave the unrelated dashboard redesign for a separate task.' } },
  recommendations: { event: { type: 'project_authoring_recommendations', recommendations: [
    { recommendation_id: 'preview-create', chat_id: 'preview-chat', project_id: 'preview-project', kind: 'focus', action: 'create', target_id: null, expected_revision: null, expires_at: 4_000_000_000 },
    { recommendation_id: 'preview-update', chat_id: 'preview-chat', project_id: 'preview-project', kind: 'workflow', action: 'update', target_id: 'preview-workflow', expected_revision: 'v2', expires_at: 4_000_000_000 },
  ] } },
  focus: { event: { type: 'project_authoring_recommendation', recommendation_id: 'preview-create', chat_id: 'preview-chat', project_id: 'preview-project', kind: 'focus', action: 'create', target_id: null, expected_revision: null } },
};
