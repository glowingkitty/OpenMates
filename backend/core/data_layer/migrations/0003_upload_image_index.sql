SET LOCAL search_path TO pg_catalog;

DO $openmates_upload_image_role$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_upload_image_index'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing upload image index role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_upload_image_index') IS NULL THEN
        CREATE ROLE om_data_upload_image_index NOLOGIN NOINHERIT;
    END IF;
END;
$openmates_upload_image_role$;

GRANT USAGE ON SCHEMA public TO om_data_upload_image_index;
GRANT SELECT (user_id, embed_id, content_type)
    ON public.upload_files TO om_data_upload_image_index;
