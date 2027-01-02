SET LOCAL search_path TO pg_catalog;

-- The one-time consent of the orchestrator conversation (docs/plans/timeline-interface/
-- wire-contract.md, section 3): one row per user with ids and a decision, no chat content.
-- Add-only. Only the existing items gateway roles reach it, with the privileges they hold
-- on the other everyday tables. user_id ties the row to its account: PostgreSQL removes it in
-- the transaction that deletes the account, and refuses a consent for a deleted account.
CREATE TABLE IF NOT EXISTS public.orchestrator_consents (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL UNIQUE REFERENCES public.directus_users(id) ON DELETE CASCADE,
    hashed_user_id character varying(128) NOT NULL UNIQUE,
    orchestrator_chat_id uuid NOT NULL,
    state character varying(16) NOT NULL CHECK (state IN ('granted', 'declined')),
    decided_at bigint NOT NULL
);

GRANT SELECT ON TABLE public.orchestrator_consents TO om_data_items_read;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.orchestrator_consents TO om_data_items_write;
