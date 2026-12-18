SET LOCAL search_path TO pg_catalog;

DO $openmates_chat_sync_role$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_chat_sync_read'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing chat sync role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_chat_sync_read') IS NULL THEN
        CREATE ROLE om_data_chat_sync_read NOLOGIN NOINHERIT;
    END IF;
END;
$openmates_chat_sync_role$;

GRANT USAGE ON SCHEMA public TO om_data_chat_sync_read;
GRANT SELECT (id, hashed_user_id, hashed_team_id, chat_visibility, participant_user_hashes,
              participant_key_envelopes, encrypted_title, unread_count, created_at, updated_at,
              encrypted_chat_key, encrypted_icon, encrypted_category, encrypted_chat_summary,
              encrypted_share_cta_text, encrypted_chat_tags, encrypted_follow_up_request_suggestions,
              encrypted_suggested_followup_message, encrypted_top_recommended_apps_for_chat,
              encrypted_recommendations, encrypted_shared_short_url, encrypted_active_focus_id,
              encrypted_focus_phase_state, encrypted_wellbeing_scores, encrypted_auto_speak_response,
              last_edited_overall_timestamp, messages_v, title_v, metadata_v, pinned, is_shared,
              is_private, parent_id, is_sub_chat, budget_limit, budget_spent,
              last_message_timestamp, encrypted_slug, slug_lookup_hash, storage_state)
    ON public.chats TO om_data_chat_sync_read;
GRANT SELECT (chat_id, encrypted_content, version, hashed_user_id)
    ON public.drafts TO om_data_chat_sync_read;
GRANT SELECT (id, hashed_chat_id, hashed_user_id, key_type, hashed_project_id, hashed_plan_id,
              hashed_team_id, team_key_epoch, encrypted_chat_key, wrapper_version, expires_at, created_at)
    ON public.chat_key_wrappers TO om_data_chat_sync_read;
GRANT SELECT (id, app_id, item_key, item_type, encrypted_item_json, encrypted_app_key, created_at,
              updated_at, item_version, sequence_number, hashed_user_id, hashed_team_id)
    ON public.user_app_settings_and_memories TO om_data_chat_sync_read;
GRANT SELECT (id) ON public.chat_recovery_chat_deletion_fences TO om_data_chat_sync_read;
GRANT SELECT (scope, revision, chat_id, hashed_chat_id, kinds)
    ON public.chat_sync_changes TO om_data_chat_sync_read;
GRANT SELECT (user_scope, chat_scope, chat_id, revision)
    ON public.chat_sync_opened_chats TO om_data_chat_sync_read;
-- The extension created a missing clock row on first read; this is that one idempotent insert.
-- There is no UPDATE or DELETE: only change writers advance a clock.
GRANT SELECT (scope, revision, epoch) ON public.chat_sync_clocks TO om_data_chat_sync_read;
GRANT INSERT (scope, revision) ON public.chat_sync_clocks TO om_data_chat_sync_read;
