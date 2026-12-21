SET LOCAL search_path TO pg_catalog;

DO $project_task_sync_snapshot$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_project_task_sync_snapshot'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing Project Task snapshot role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_project_task_sync_snapshot') IS NULL THEN
        CREATE ROLE om_data_project_task_sync_snapshot NOLOGIN NOINHERIT;
    END IF;
END;
$project_task_sync_snapshot$;

-- The API authorizes the project and source before supplying a workspace
-- and blind Project ID. The snapshot can only return rows in that scope.
CREATE FUNCTION public.openmates_read_project_task_changes(
    workspace_scope text, project_hash text, client_cursor text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $snapshot$
DECLARE
    workspace_is_team boolean := split_part(workspace_scope, ':', 1) = 'team';
    owner_hash text := split_part(workspace_scope, ':', 2);
    current_epoch uuid;
    current_revision bigint;
    floor_revision bigint;
    after_revision numeric;
    needs_reset boolean;
    changed_ids text[];
    project_filter jsonb := jsonb_build_array(project_hash);
    now_seconds bigint := floor(extract(epoch FROM statement_timestamp()));
BEGIN
    IF workspace_scope IS NULL OR workspace_scope !~ '^(personal|team):[0-9a-f]{64}$'
       OR project_hash IS NULL OR project_hash !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'Invalid Project Task sync scope' USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.project_task_sync_clocks (scope, revision)
        VALUES (workspace_scope, 0) ON CONFLICT (scope) DO NOTHING;
    SELECT clock.epoch, clock.revision INTO STRICT current_epoch, current_revision
    FROM public.project_task_sync_clocks AS clock WHERE clock.scope = workspace_scope FOR UPDATE;
    DELETE FROM public.project_task_sync_changes AS changes
    WHERE changes.scope = workspace_scope AND changes.created_at < now() - interval '7 days';
    SELECT coalesce(min(changes.revision) - 1, current_revision) INTO floor_revision
    FROM public.project_task_sync_changes AS changes WHERE changes.scope = workspace_scope;

    IF client_cursor IS NOT NULL AND octet_length(client_cursor) <= 128
       AND split_part(client_cursor, ':', 1) = current_epoch::text
       AND client_cursor ~ '^[^:]+:[0-9]+$' THEN
        after_revision := split_part(client_cursor, ':', 2)::numeric;
    END IF;
    needs_reset := after_revision IS NULL OR after_revision < floor_revision OR after_revision > current_revision;
    IF NOT needs_reset THEN
        SELECT coalesce(array_agg(DISTINCT changes.task_id), ARRAY[]::text[]) INTO changed_ids
        FROM public.project_task_sync_changes AS changes
        WHERE changes.scope = workspace_scope AND changes.revision > after_revision::bigint
          AND changes.project_hashes @> project_filter;
    END IF;

    RETURN (
        WITH tasks AS MATERIALIZED (
            SELECT task.*, encode(public.digest(task.task_id, 'sha256'), 'hex') AS wrapper_task_hash
            FROM public.user_tasks AS task
            WHERE ((workspace_is_team AND task.hashed_team_id = owner_hash)
                OR (NOT workspace_is_team AND task.hashed_user_id = owner_hash AND task.hashed_team_id IS NULL))
              AND task.linked_project_hashes::jsonb @> project_filter
              AND (needs_reset OR task.task_id = ANY(changed_ids))
        )
        SELECT jsonb_build_object(
            'reset', needs_reset, 'cursor', current_epoch::text || ':' || current_revision,
            'tasks', coalesce((
                SELECT jsonb_agg((to_jsonb(task) - 'wrapper_task_hash') || jsonb_build_object(
                    'key_wrappers', coalesce((
                        SELECT jsonb_agg(to_jsonb(wrapper) ORDER BY wrapper.id)
                        FROM public.user_task_key_wrappers AS wrapper
                        WHERE wrapper.hashed_task_id = task.wrapper_task_hash
                          AND wrapper.key_type = 'project' AND wrapper.hashed_project_id = project_hash
                          AND (wrapper.expires_at IS NULL OR wrapper.expires_at > now_seconds)
                    ), '[]'::jsonb),
                    'latest_activity', (
                        SELECT to_jsonb(activity) FROM public.user_task_activity AS activity
                        WHERE activity.task_id = task.task_id AND activity.deleted_at IS NULL
                          AND ((workspace_is_team AND activity.hashed_team_id = owner_hash)
                            OR (NOT workspace_is_team AND activity.hashed_user_id = owner_hash AND activity.hashed_team_id IS NULL))
                        ORDER BY activity.created_at DESC, activity.entry_id DESC LIMIT 1
                    ),
                    'dependencies', coalesce((
                        SELECT jsonb_agg(to_jsonb(edge) || jsonb_build_object('target_status', target.status) ORDER BY edge.id)
                        FROM public.user_work_dependencies AS edge
                        LEFT JOIN public.user_tasks AS target ON edge.target_kind = 'task' AND edge.target_id = target.task_id
                          AND ((workspace_is_team AND target.hashed_team_id = owner_hash)
                            OR (NOT workspace_is_team AND target.hashed_user_id = owner_hash AND target.hashed_team_id IS NULL))
                        WHERE edge.source_kind = 'task' AND edge.source_id = task.task_id
                          AND ((workspace_is_team AND edge.hashed_team_id = owner_hash)
                            OR (NOT workspace_is_team AND edge.hashed_user_id = owner_hash AND edge.hashed_team_id IS NULL))
                    ), '[]'::jsonb)
                ) ORDER BY task.task_id)
                FROM tasks AS task
            ), '[]'::jsonb),
            'removed_task_ids', coalesce((
                SELECT jsonb_agg(changed.id ORDER BY changed.id) FROM unnest(changed_ids) AS changed(id)
                WHERE NOT EXISTS (SELECT 1 FROM tasks AS task WHERE task.task_id = changed.id)
            ), '[]'::jsonb)
        )
    );
END;
$snapshot$;
REVOKE ALL ON FUNCTION public.openmates_read_project_task_changes(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_read_project_task_changes(text, text, text)
    TO om_data_project_task_sync_snapshot;
GRANT USAGE ON SCHEMA public TO om_data_project_task_sync_snapshot;
