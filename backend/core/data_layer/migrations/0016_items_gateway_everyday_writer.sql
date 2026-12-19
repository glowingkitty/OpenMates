-- Everyday areas (TASK-5733): the items gateway writer may also write the
-- remaining application tables the backend writes in daily use (Tasks, Plans,
-- Projects, sessions, browser pool, storage, email, teams, settings, stats).
-- Billing records and server admin grants are deliberately left out; they stay
-- Directus-only writes. A table missing from an older schema is skipped so the
-- migration applies on every environment; the write parity suite lists the same
-- tables and fails when one is absent where it is expected.
SET LOCAL search_path TO pg_catalog;

DO $$
DECLARE
    name text;
BEGIN
    FOREACH name IN ARRAY ARRAY[
        'storage_region_health',
        'browser_sessions',
        'storage_deletion_tombstones',
        'daily_inspiration_pool',
        'user_chat_preferences',
        'user_tasks',
        'web_analytics_daily',
        'session_security_states',
        'connected_accounts',
        'workspace_change_sets',
        'workspace_change_entries',
        'user_task_activity',
        'server_stats_global_monthly',
        'server_stats_global_daily',
        'account_contact_emails',
        'storage_replication_jobs',
        'email_deliveries',
        'browser_pool',
        'browser_pool_claims',
        'account_chat_keys',
        'api_key_devices',
        'api_keys',
        'chat_message_archive_rollout',
        'connected_account_operation_journal',
        'encryption_keys',
        'health_events',
        'ignored_emails',
        'issues',
        'live_item_updates',
        'onboarding_usecases',
        'pair_session_deadlines',
        'project_commits',
        'project_folders',
        'project_items',
        'project_key_wrappers',
        'projects',
        'project_settings',
        'project_sources',
        'reminders',
        'team_access_requests',
        'team_invites',
        'team_key_wrappers',
        'team_memberships',
        'teams',
        'team_usage_events',
        'usage_period_rollups',
        'user_app_settings_and_memories',
        'user_passkeys',
        'user_plan_acceptance_criteria',
        'user_plan_assumptions',
        'user_plan_check_links',
        'user_plan_execution_contexts',
        'user_plan_key_wrappers',
        'user_plan_learnings',
        'user_plan_reference_patterns',
        'user_plan_revisions',
        'user_plans',
        'user_plan_verification_runs',
        'user_plan_verifications',
        'user_task_execution_contexts',
        'user_task_key_wrappers',
        'user_work_dependencies',
        'webhooks',
        'workspace_change_archives'
    ] LOOP
        IF to_regclass('public.' || quote_ident(name)) IS NOT NULL THEN
            EXECUTE format(
                'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO om_data_items_write',
                name
            );
        END IF;
    END LOOP;
END
$$;
