SET LOCAL search_path TO pg_catalog;

DO $openmates_workflow_authoring_reader$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_workflow_authoring_read'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing workflow authoring reader is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_workflow_authoring_read') IS NULL THEN
        CREATE ROLE om_data_workflow_authoring_read NOLOGIN NOINHERIT;
    END IF;
END;
$openmates_workflow_authoring_reader$;

GRANT USAGE ON SCHEMA public TO om_data_workflow_authoring_read;
GRANT SELECT (operation_id, hashed_user_id, request_hash, outcomes_json)
    ON public.workflow_authoring_operations TO om_data_workflow_authoring_read;
GRANT SELECT ON public.workflow_input_mutations TO om_data_workflow_authoring_read;
