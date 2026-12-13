-- Access groups for the typed OpenMates workloads. Assign each service login
-- only its matching group. The deployer provisions and rotates login credentials.
BEGIN;
SET LOCAL search_path TO pg_catalog;
SELECT pg_advisory_xact_lock(hashtext('openmates.data-layer.access-roles'), 0);

DO $openmates_roles$
DECLARE
    group_name text;
BEGIN
    FOREACH group_name IN ARRAY ARRAY[
        'om_data_inspirations_read', 'om_data_inspirations_write',
        'om_data_inspirations_audit', 'om_data_inspirations_counter',
        'om_data_inspirations_pool_write', 'om_data_user_inspirations_read',
        'om_data_user_inspirations_open', 'om_data_user_inspirations_write',
        'om_data_health_read', 'om_data_health_write', 'om_data_onboarding_write',
        'om_data_analytics_read', 'om_data_analytics_write', 'om_data_analytics_rollup',
        'om_data_reminders_read', 'om_data_reminders_system', 'om_data_reminders_create',
        'om_data_reminders_owner_write', 'om_data_reminders_system_write',
        'om_data_user_existence'
    ]
    LOOP
        IF EXISTS (
            SELECT 1
            FROM pg_roles AS existing
            WHERE existing.rolname = group_name
              AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
                   OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
                   OR existing.rolbypassrls OR EXISTS (
                       SELECT 1 FROM pg_auth_members WHERE member = existing.oid
                   ))
        ) THEN
            RAISE EXCEPTION 'Existing role % is incompatible with a workload access group', group_name;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = group_name) THEN
            EXECUTE format('CREATE ROLE %I NOLOGIN NOINHERIT', group_name);
        END IF;
        EXECUTE format('GRANT USAGE ON SCHEMA public TO %I', group_name);
    END LOOP;
END;
$openmates_roles$;

GRANT SELECT ON public.daily_inspiration_defaults, public.daily_inspiration_pool TO om_data_inspirations_read;
GRANT SELECT, INSERT, DELETE ON public.daily_inspiration_defaults TO om_data_inspirations_write;
GRANT SELECT (id), DELETE ON public.daily_inspiration_defaults, public.daily_inspiration_pool TO om_data_inspirations_audit;
GRANT SELECT (id, youtube_id, interaction_count), UPDATE (interaction_count)
    ON public.daily_inspiration_pool TO om_data_inspirations_counter;
GRANT SELECT, INSERT, DELETE ON public.daily_inspiration_pool TO om_data_inspirations_pool_write;

GRANT SELECT (
    id, daily_inspiration_id, hashed_user_id, embed_id, encrypted_phrase,
    encrypted_assistant_response, encrypted_title, encrypted_category, encrypted_icon,
    encrypted_video_metadata, encrypted_wiki_metadata, encrypted_feature_metadata,
    encrypted_follow_up_suggestions, is_opened, opened_chat_id, generated_at,
    content_type, created_at, updated_at
) ON public.user_daily_inspirations TO om_data_user_inspirations_read;
GRANT SELECT (id, daily_inspiration_id, hashed_user_id, opened_chat_id),
      UPDATE (is_opened, updated_at, opened_chat_id)
    ON public.user_daily_inspirations TO om_data_user_inspirations_open;
GRANT SELECT, INSERT, DELETE ON public.user_daily_inspirations TO om_data_user_inspirations_write;
GRANT UPDATE (
    embed_id, encrypted_phrase, encrypted_assistant_response, encrypted_title,
    encrypted_category, encrypted_icon, encrypted_video_metadata, encrypted_wiki_metadata,
    encrypted_feature_metadata, encrypted_follow_up_suggestions, is_opened, opened_chat_id,
    generated_at, content_type, updated_at
) ON public.user_daily_inspirations TO om_data_user_inspirations_write;

GRANT SELECT ON public.health_events TO om_data_health_read;
GRANT SELECT (id, created_at), INSERT, DELETE ON public.health_events TO om_data_health_write;
GRANT INSERT (id, summary, language, timestamp) ON public.onboarding_usecases TO om_data_onboarding_write;
GRANT SELECT (id, app_id, timestamp) ON public.app_analytics TO om_data_analytics_read;
GRANT SELECT (id), INSERT ON public.app_analytics TO om_data_analytics_write;
GRANT SELECT (app_id, skill_id, model_used, focus_mode_id, settings_memory_type, timestamp)
    ON public.app_analytics TO om_data_analytics_rollup;
GRANT SELECT (id, date, app_id, skill_id, model_used, focus_mode_id, settings_memory_type),
      INSERT (id, date, app_id, skill_id, model_used, focus_mode_id, settings_memory_type, count),
      UPDATE (count)
    ON public.app_analytics_daily TO om_data_analytics_rollup;
GRANT SELECT (
    id, hashed_user_id, encrypted_user_id, encrypted_prompt, encrypted_chat_history,
    encrypted_new_chat_title, encrypted_notification_context, notification_preview_token_hash,
    notification_preview_expires_at, encrypted_target_chat_id, encrypted_created_in_chat_id,
    vault_key_id, trigger_at, trigger_type, timezone, target_type, repeat_config, random_config,
    status, response_type, occurrence_count, created_at
) ON public.reminders TO om_data_reminders_read, om_data_reminders_system;
GRANT INSERT (
    id, hashed_user_id, encrypted_user_id, encrypted_prompt, encrypted_chat_history,
    encrypted_new_chat_title, encrypted_notification_context, notification_preview_token_hash,
    notification_preview_expires_at, encrypted_target_chat_id, encrypted_created_in_chat_id,
    vault_key_id, trigger_at, trigger_type, timezone, target_type, repeat_config, random_config,
    status, response_type, occurrence_count, created_at
) ON public.reminders TO om_data_reminders_create;
GRANT SELECT (id, hashed_user_id, status), UPDATE (
    trigger_at, timezone, encrypted_prompt, encrypted_new_chat_title,
    target_type, response_type, repeat_config, status
) ON public.reminders TO om_data_reminders_owner_write;
GRANT SELECT (id, status, trigger_at, occurrence_count, notification_preview_expires_at),
      UPDATE (status, trigger_at, occurrence_count, notification_preview_expires_at)
    ON public.reminders TO om_data_reminders_system_write;
GRANT SELECT (id) ON public.directus_users TO om_data_user_existence;

COMMIT;
