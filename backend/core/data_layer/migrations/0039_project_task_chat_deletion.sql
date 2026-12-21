SET LOCAL search_path TO pg_catalog;

DO $project_task_chat_deletion$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_project_task_chat_deletion'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing task chat deletion role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_project_task_chat_deletion') IS NULL THEN
        CREATE ROLE om_data_project_task_chat_deletion NOLOGIN NOINHERIT;
    END IF;
END;
$project_task_chat_deletion$;

-- The task update fires the existing change log and deletion-fence triggers.
-- Like the caller in Directus, invoke those triggers with app names available.
-- Migration 0036 removes PUBLIC CREATE before a definer uses this search path.
CREATE FUNCTION public.openmates_unlink_deleted_task_chat(
    workspace_scope text, chat_lookup_hash text, deletion_event text
) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $unlink$
DECLARE
    team_scope boolean := split_part(workspace_scope, ':', 1) = 'team';
    owner_hash text := split_part(workspace_scope, ':', 2);
    matched bigint;
BEGIN
    IF workspace_scope IS NULL OR workspace_scope !~ '^(personal|team):[0-9a-f]{64}$'
       OR chat_lookup_hash IS NULL OR chat_lookup_hash !~ '^[0-9a-f]{64}$'
       OR deletion_event IS NULL OR deletion_event !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'Invalid task chat deletion scope' USING ERRCODE = '22023';
    END IF;

    -- Preserve the lock order shared by normal link updates and deletion.
    PERFORM task_id FROM public.user_tasks
    WHERE external_chat_provider = 'codex' AND external_chat_lookup_hash = chat_lookup_hash
      AND ((team_scope AND hashed_team_id = owner_hash)
        OR (NOT team_scope AND hashed_user_id = owner_hash AND hashed_team_id IS NULL))
    ORDER BY task_id FOR UPDATE;
    PERFORM pg_advisory_xact_lock(hashtextextended(workspace_scope || ':codex:' || chat_lookup_hash, 0));
    INSERT INTO public.task_external_chat_deletions (scope, provider, lookup_hash, event_id)
    VALUES (workspace_scope, 'codex', chat_lookup_hash, deletion_event)
    ON CONFLICT (scope, provider, lookup_hash) DO NOTHING;

    UPDATE public.user_tasks SET
        external_chat_provider = NULL,
        external_chat_lookup_hash = NULL,
        encrypted_external_chat_id = NULL,
        encrypted_external_chat_title = NULL,
        queue_state = 'none',
        ai_execution_state = NULL,
        status = CASE WHEN status = 'in_progress' THEN 'todo' ELSE status END,
        version = version + 1,
        updated_at = floor(extract(epoch FROM clock_timestamp()))
    WHERE external_chat_provider = 'codex' AND external_chat_lookup_hash = chat_lookup_hash
      AND ((team_scope AND hashed_team_id = owner_hash)
        OR (NOT team_scope AND hashed_user_id = owner_hash AND hashed_team_id IS NULL));
    GET DIAGNOSTICS matched = ROW_COUNT;
    RETURN matched;
END;
$unlink$;
REVOKE ALL ON FUNCTION public.openmates_unlink_deleted_task_chat(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_unlink_deleted_task_chat(text, text, text)
    TO om_data_project_task_chat_deletion;
GRANT USAGE ON SCHEMA public TO om_data_project_task_chat_deletion;
