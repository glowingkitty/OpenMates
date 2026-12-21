SET LOCAL search_path TO pg_catalog;

DO $openmates_chat_cleanup_role$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_chat_cleanup_disqualify'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing chat cleanup role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_chat_cleanup_disqualify') IS NULL THEN
        CREATE ROLE om_data_chat_cleanup_disqualify NOLOGIN NOINHERIT;
    END IF;
END;
$openmates_chat_cleanup_role$;

-- PostgreSQL requires UPDATE privilege to lock a chat row FOR UPDATE. Preserve
-- that lock without giving the cleanup login permission to edit chat metadata.
CREATE FUNCTION public.openmates_lock_chat_cleanup_scope(chat_id uuid, owner_hash text)
RETURNS text
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog
AS $scope$
    SELECT CASE
        WHEN nullif(chat.hashed_team_id, '') IS NOT NULL
          OR (chat.chat_visibility IS NOT NULL AND chat.chat_visibility <> 'team')
          OR coalesce(to_jsonb(chat.participant_user_hashes), 'null'::jsonb) <> 'null'::jsonb
          OR coalesce(to_jsonb(chat.participant_key_envelopes), 'null'::jsonb) <> 'null'::jsonb
            THEN 'shared'
        WHEN chat.hashed_user_id IS DISTINCT FROM owner_hash THEN 'foreign'
        ELSE 'personal'
    END
    FROM public.chats AS chat WHERE chat.id = chat_id FOR UPDATE OF chat;
$scope$;

REVOKE ALL ON FUNCTION public.openmates_lock_chat_cleanup_scope(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_lock_chat_cleanup_scope(uuid, text) TO om_data_chat_cleanup_disqualify;
GRANT USAGE ON SCHEMA public TO om_data_chat_cleanup_disqualify;
GRANT SELECT (id) ON public.chat_recovery_account_fences,
    public.chat_recovery_chat_deletion_fences TO om_data_chat_cleanup_disqualify;
GRANT SELECT (id, hashed_user_id, state), INSERT (id, hashed_user_id, state, created_at), UPDATE (state)
    ON public.chat_call_cleanup_candidates TO om_data_chat_cleanup_disqualify;
