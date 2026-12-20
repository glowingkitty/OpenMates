-- Existing workflow item mutations keep their tables, constraints and caller checks.
-- Transaction endpoints continue to own workflow admission and revision changes.
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
    public.daily_inspiration_defaults,
    public.workflow_chat_notifications,
    public.workflow_encrypted_blobs,
    public.workflow_input_events,
    public.workflow_input_mutations,
    public.workflow_input_sessions,
    public.workflow_runs,
    public.workflow_template_projections,
    public.workflow_triggers
TO om_data_items_write;
