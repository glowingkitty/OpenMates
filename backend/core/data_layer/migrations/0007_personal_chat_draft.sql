SET LOCAL search_path TO pg_catalog;

DO $openmates_personal_draft_role$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_personal_chat_draft'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing personal draft role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_personal_chat_draft') IS NULL THEN
        CREATE ROLE om_data_personal_chat_draft NOLOGIN NOINHERIT;
    END IF;
END;
$openmates_personal_draft_role$;

-- Lock and compare inside Postgres. The workload cannot read an existing key or
-- rewrite any chat column, even though legacy registration locks the row.
CREATE FUNCTION public.openmates_lock_personal_draft(chat_id uuid, owner_hash text, wrapped_key text)
RETURNS text
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog
AS $scope$
    SELECT CASE
        WHEN chat.hashed_user_id IS DISTINCT FROM owner_hash OR nullif(chat.hashed_team_id, '') IS NOT NULL
          OR (chat.chat_visibility IS NOT NULL AND chat.chat_visibility <> 'team')
          OR coalesce(to_jsonb(chat.participant_user_hashes), 'null'::jsonb) <> 'null'::jsonb
          OR coalesce(to_jsonb(chat.participant_key_envelopes), 'null'::jsonb) <> 'null'::jsonb
          OR chat.storage_state = 'deleting'
            THEN 'denied'
        WHEN chat.encrypted_chat_key IS DISTINCT FROM wrapped_key THEN 'mismatch'
        ELSE 'same'
    END
    FROM public.chats AS chat WHERE chat.id = chat_id FOR UPDATE OF chat;
$scope$;

REVOKE ALL ON FUNCTION public.openmates_lock_personal_draft(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_lock_personal_draft(uuid, text, text) TO om_data_personal_chat_draft;
GRANT USAGE ON SCHEMA public TO om_data_personal_chat_draft;
GRANT SELECT (id) ON public.chat_recovery_account_fences,
    public.chat_recovery_chat_deletion_fences TO om_data_personal_chat_draft;
GRANT SELECT (chat_id) ON public.drafts TO om_data_personal_chat_draft;
GRANT SELECT (id, hashed_user_id, attempt_id, state), INSERT (id, hashed_user_id, attempt_id, state, created_at),
      UPDATE (state) ON public.chat_call_cleanup_candidates TO om_data_personal_chat_draft;
GRANT INSERT (
    id, hashed_user_id, hashed_team_id, encrypted_chat_key, created_at, updated_at, messages_v,
    title_v, metadata_v, last_message_timestamp, last_edited_overall_timestamp, unread_count,
    pinned, is_private, is_shared, chat_visibility, participant_user_hashes, participant_key_envelopes,
    parent_id, is_sub_chat, budget_limit, budget_spent, share_with_community, share_pii, share_highlights
) ON public.chats TO om_data_personal_chat_draft;
