SET LOCAL search_path TO pg_catalog;

DO $timeline_cards$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_timeline_cards'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing timeline cards role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_timeline_cards') IS NULL THEN
        CREATE ROLE om_data_timeline_cards NOLOGIN NOINHERIT;
    END IF;
END;
$timeline_cards$;

-- One row per account and older chat or new answer: what the operator paid for its picture and
-- short title. No text, no title and no result is kept here. Deleting the account deletes its rows.
CREATE TABLE public.timeline_card_runs (
    account_id uuid NOT NULL REFERENCES public.directus_users(id) ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('older_chat', 'new_answer')),
    entry_id uuid NOT NULL,
    state text NOT NULL CHECK (state IN ('running', 'done', 'failed')),
    attempts smallint NOT NULL CHECK (attempts BETWEEN 1 AND 2),
    held_microusd bigint NOT NULL CHECK (held_microusd >= 0),
    cost_microusd bigint NOT NULL CHECK (cost_microusd >= 0),
    held_day date NOT NULL,
    started_at timestamptz NOT NULL,
    PRIMARY KEY (account_id, kind, entry_id)
);
-- The total of all accounts per UTC day. Its row is the lock every reservation takes first.
CREATE TABLE public.timeline_card_days (
    day date PRIMARY KEY,
    committed_microusd bigint NOT NULL DEFAULT 0 CHECK (committed_microusd >= 0)
);
REVOKE ALL ON TABLE public.timeline_card_runs, public.timeline_card_days FROM PUBLIC;

GRANT USAGE ON SCHEMA public TO om_data_timeline_cards;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.timeline_card_runs TO om_data_timeline_cards;
GRANT SELECT, INSERT, UPDATE ON public.timeline_card_days TO om_data_timeline_cards;
