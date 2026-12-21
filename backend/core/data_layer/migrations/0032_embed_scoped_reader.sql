SET LOCAL search_path TO pg_catalog;

DO $embed_scoped_reader$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_embed_scoped_read'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing embed scoped reader is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_embed_scoped_read') IS NULL THEN
        CREATE ROLE om_data_embed_scoped_read NOLOGIN NOINHERIT;
    END IF;
END;
$embed_scoped_reader$;

GRANT USAGE ON SCHEMA public TO om_data_embed_scoped_read;
GRANT SELECT (
    id, embed_id, hashed_embed_id, hashed_chat_id, hashed_message_id, hashed_task_id, encrypted_type,
    status, hashed_user_id, app_id, skill_id, hashed_team_id, workspace_origin, root_embed_id,
    is_private, is_shared, shared_with_users, embed_ids, encrypted_content, encrypted_text_preview,
    parent_embed_id, version_number, encrypted_diff, file_path, content_hash, encryption_mode,
    vault_key_id, created_at, updated_at
) ON public.embeds TO om_data_embed_scoped_read;
GRANT SELECT (
    id, hashed_embed_id, key_type, hashed_chat_id, hashed_project_id, hashed_team_id,
    encrypted_embed_key, hashed_user_id, created_at
) ON public.embed_keys TO om_data_embed_scoped_read;
