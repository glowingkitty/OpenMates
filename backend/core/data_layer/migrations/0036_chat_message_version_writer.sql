SET LOCAL search_path TO pg_catalog;

DO $chat_message_version$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_chat_message_version'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing chat message version writer is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_chat_message_version') IS NULL THEN
        CREATE ROLE om_data_chat_message_version NOLOGIN NOINHERIT;
    END IF;
END;
$chat_message_version$;

-- Invoker-rights sync triggers resolve app tables and functions in public.
-- Only the schema owner can create objects there for this definer call.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;

CREATE FUNCTION public.openmates_advance_message_version(
    target_chat uuid, target_message text, actor_hash text, team_hash text, proposed_version integer,
    message_time integer
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $advance$
DECLARE
    chat_owner text;
    chat_team text;
    message_owner text;
    message_role text;
    updated_version integer;
BEGIN
    IF target_chat IS NULL OR coalesce(octet_length(target_message), 0) NOT BETWEEN 1 AND 255
       OR actor_hash IS NULL OR actor_hash !~ '^[0-9a-f]{64}$'
       OR (team_hash IS NOT NULL AND team_hash !~ '^[0-9a-f]{64}$')
       OR proposed_version IS NULL OR proposed_version < 0 OR message_time IS NULL OR message_time < 0 THEN
        RAISE EXCEPTION 'Invalid message version update' USING ERRCODE = '22023';
    END IF;

    SELECT hashed_user_id, hashed_team_id INTO chat_owner, chat_team
    FROM public.chats WHERE id = target_chat FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('status', 'not_persisted'); END IF;
    IF (team_hash IS NOT NULL AND chat_team IS DISTINCT FROM team_hash)
       OR (team_hash IS NULL AND (nullif(chat_team, '') IS NOT NULL OR chat_owner IS DISTINCT FROM actor_hash))
    THEN
        RETURN jsonb_build_object('status', 'forbidden');
    END IF;

    SELECT hashed_user_id, role INTO message_owner, message_role FROM public.messages
    WHERE chat_id = target_chat::text AND client_message_id = target_message LIMIT 1;
    IF NOT FOUND THEN RETURN jsonb_build_object('status', 'not_persisted'); END IF;
    IF message_role IS DISTINCT FROM 'user' OR message_owner IS DISTINCT FROM actor_hash THEN
        RETURN jsonb_build_object('status', 'forbidden');
    END IF;

    UPDATE public.chats SET
        messages_v = greatest(coalesce(messages_v, 0), proposed_version),
        last_edited_overall_timestamp = greatest(coalesce(last_edited_overall_timestamp, 0), message_time),
        last_message_timestamp = greatest(coalesce(last_message_timestamp, 0), message_time),
        updated_at = greatest(coalesce(updated_at, 0), floor(extract(epoch FROM statement_timestamp()))::integer)
    WHERE id = target_chat RETURNING messages_v INTO updated_version;
    RETURN jsonb_build_object('status', 'updated', 'messages_v', updated_version);
END;
$advance$;
REVOKE ALL ON FUNCTION public.openmates_advance_message_version(uuid, text, text, text, integer, integer) FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO om_data_chat_message_version;
GRANT EXECUTE ON FUNCTION public.openmates_advance_message_version(uuid, text, text, text, integer, integer)
    TO om_data_chat_message_version;
