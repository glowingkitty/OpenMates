-- The proposal repository creates or transitions records. Terminal proposals
-- remain available for owner-scoped lookups, so the writer cannot delete them.
GRANT SELECT, INSERT, UPDATE ON TABLE public.workflow_assistant_proposals
TO om_data_items_write;
