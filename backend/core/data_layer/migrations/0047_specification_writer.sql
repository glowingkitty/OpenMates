SET LOCAL search_path TO pg_catalog;

DO $specification_writer$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_specification_write'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing Specification writer is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_specification_write') IS NULL THEN
        CREATE ROLE om_data_specification_write NOLOGIN NOINHERIT;
    END IF;
END;
$specification_writer$;

-- This transaction stores only the encrypted content accepted by the API.
-- Project scope, exact head revision and content digest are all rechecked.
CREATE FUNCTION public.openmates_write_specification(input json)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $write$
DECLARE
    operation text := input ->> 'operation';
    specification_key text := input ->> 'specification_id';
    revision_key text := input ->> 'revision_id';
    project_key text := input ->> 'project_id';
    revision_base text := input ->> 'base_revision_id';
    personal_scope text := input ->> 'hashed_user_id';
    team_scope text := input ->> 'hashed_team_id';
    home_project text := input ->> 'home_project_hash';
    requested_content_hash text := input ->> 'content_hash';
    wrappers_text text;
    stored_wrappers json;
    head public.user_specifications%ROWTYPE;
    revision public.user_specification_revisions%ROWTYPE;
    revision_number integer;
    timestamp_seconds integer := floor(extract(epoch FROM statement_timestamp()));
BEGIN
    IF operation IS NULL OR operation NOT IN ('create', 'revise', 'approve')
       OR ((personal_scope IS NULL) = (team_scope IS NULL)) THEN
        RAISE EXCEPTION 'invalid_request' USING ERRCODE = 'OM400';
    END IF;
    IF project_key IS NULL OR home_project IS NULL
       OR encode(public.digest(project_key, 'sha256'), 'hex') IS DISTINCT FROM home_project THEN
        RAISE EXCEPTION 'invalid_project_hash' USING ERRCODE = 'OM400';
    END IF;

    -- Same parent-then-head lock order as Project moves and the legacy writer.
    PERFORM project.id FROM public.projects AS project
    WHERE project.project_id = project_key AND project.hashed_user_id IS NOT DISTINCT FROM personal_scope
      AND project.hashed_team_id IS NOT DISTINCT FROM team_scope FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'project_not_found' USING ERRCODE = 'OM404'; END IF;
    SELECT * INTO head FROM public.user_specifications AS existing
    WHERE existing.specification_id = specification_key FOR UPDATE;
    IF head.id IS NOT NULL AND (
        head.hashed_user_id IS DISTINCT FROM personal_scope
        OR head.hashed_team_id IS DISTINCT FROM team_scope
        OR head.home_project_hash IS DISTINCT FROM home_project
    ) OR (head.id IS NULL AND operation <> 'create') THEN
        RAISE EXCEPTION 'specification_not_found' USING ERRCODE = 'OM404';
    END IF;

    IF operation = 'approve' THEN
        IF head.current_revision_id IS DISTINCT FROM revision_key THEN
            RAISE EXCEPTION 'revision_conflict' USING ERRCODE = 'OM409';
        END IF;
        SELECT * INTO revision FROM public.user_specification_revisions AS previous
        WHERE previous.specification_id = specification_key AND previous.revision_id = revision_key;
        IF NOT FOUND OR revision.content_hash IS DISTINCT FROM requested_content_hash THEN
            RAISE EXCEPTION 'revision_conflict' USING ERRCODE = 'OM409';
        END IF;
        IF revision.approval_state IS DISTINCT FROM 'approved' THEN
            UPDATE public.user_specification_revisions AS stored
            SET approval_state = 'approved', approved_by_hash = input ->> 'actor_hash', approved_at = timestamp_seconds
            WHERE stored.id = revision.id RETURNING * INTO revision;
            UPDATE public.user_specifications AS stored
            SET status = 'approved', version = stored.version + 1, updated_at = timestamp_seconds
            WHERE stored.id = head.id RETURNING * INTO head;
        END IF;
        RETURN jsonb_build_object('specification', to_jsonb(head), 'revision', to_jsonb(revision));
    END IF;

    IF operation = 'create' THEN
        wrappers_text := public.openmates_compact_account_delta_json(input -> 'key_wrappers');
    END IF;
    SELECT * INTO revision FROM public.user_specification_revisions AS previous WHERE previous.revision_id = revision_key;
    IF FOUND THEN
        IF head.id IS NULL OR revision.specification_id IS DISTINCT FROM specification_key
           OR revision.supersedes_revision_id IS DISTINCT FROM (CASE WHEN operation = 'create' THEN NULL ELSE revision_base END)
           OR revision.content_hash IS DISTINCT FROM requested_content_hash
           OR revision.project_surface_catalog_revision_id IS DISTINCT FROM (input ->> 'project_surface_catalog_revision_id')
           OR revision.encrypted_title IS DISTINCT FROM (input ->> 'encrypted_title')
           OR revision.encrypted_summary IS DISTINCT FROM (input ->> 'encrypted_summary')
           OR revision.encrypted_specification_document IS DISTINCT FROM (input ->> 'encrypted_specification_document') THEN
            RAISE EXCEPTION 'revision_identity_conflict' USING ERRCODE = 'OM409';
        END IF;
        IF operation = 'create' THEN
            stored_wrappers := CASE WHEN json_typeof(head.key_wrappers) = 'string'
                THEN (head.key_wrappers #>> '{}')::json ELSE head.key_wrappers END;
            IF public.openmates_compact_account_delta_json(stored_wrappers) IS DISTINCT FROM wrappers_text THEN
                RAISE EXCEPTION 'revision_identity_conflict' USING ERRCODE = 'OM409';
            END IF;
        END IF;
        RETURN jsonb_build_object('specification', to_jsonb(head), 'revision', to_jsonb(revision), 'replayed', true);
    END IF;
    IF operation = 'create' AND head.id IS NOT NULL THEN
        RAISE EXCEPTION 'specification_exists' USING ERRCODE = 'OM409';
    END IF;
    IF operation = 'revise' AND head.current_revision_id IS DISTINCT FROM revision_base THEN
        RAISE EXCEPTION 'revision_conflict' USING ERRCODE = 'OM409';
    END IF;

    revision_number := coalesce(head.current_revision_number, 0) + 1;
    IF head.id IS NULL THEN
        INSERT INTO public.user_specifications (
            id, specification_id, hashed_user_id, hashed_team_id, home_project_hash,
            linked_project_hashes, key_wrappers, created_at, current_revision_id, current_revision_number,
            status, encrypted_title, encrypted_summary, version, updated_at
        ) VALUES (
            gen_random_uuid(), specification_key, personal_scope, team_scope, home_project,
            json_build_array(home_project), wrappers_text::json, timestamp_seconds, revision_key, revision_number,
            'draft', input ->> 'encrypted_title', input ->> 'encrypted_summary', 1, timestamp_seconds
        ) RETURNING * INTO head;
    ELSE
        UPDATE public.user_specifications AS stored
        SET current_revision_id = revision_key, current_revision_number = revision_number,
            status = 'draft', encrypted_title = input ->> 'encrypted_title',
            encrypted_summary = input ->> 'encrypted_summary', version = stored.version + 1, updated_at = timestamp_seconds
        WHERE stored.id = head.id RETURNING * INTO head;
    END IF;
    INSERT INTO public.user_specification_revisions (
        id, revision_id, specification_id, revision_number, hashed_user_id, hashed_team_id,
        home_project_hash, supersedes_revision_id, content_hash, project_surface_catalog_revision_id,
        encrypted_title, encrypted_summary, encrypted_specification_document, approval_state,
        approved_by_hash, approved_at, created_at
    ) VALUES (
        gen_random_uuid(), revision_key, specification_key, revision_number, personal_scope, team_scope,
        home_project, CASE WHEN operation = 'create' THEN NULL ELSE revision_base END,
        requested_content_hash, input ->> 'project_surface_catalog_revision_id', input ->> 'encrypted_title',
        input ->> 'encrypted_summary', input ->> 'encrypted_specification_document', 'draft',
        NULL, NULL, timestamp_seconds
    ) RETURNING * INTO revision;
    RETURN jsonb_build_object(
        'specification', CASE WHEN operation = 'create'
            THEN to_jsonb(head) || jsonb_build_object(
                'linked_project_hashes', public.openmates_compact_account_delta_json(head.linked_project_hashes),
                'key_wrappers', wrappers_text
            )
            ELSE to_jsonb(head) END,
        'revision', to_jsonb(revision)
    );
END;
$write$;
REVOKE ALL ON FUNCTION public.openmates_write_specification(json) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_write_specification(json) TO om_data_specification_write;
GRANT USAGE ON SCHEMA public TO om_data_specification_write;
